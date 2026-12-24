import {
  type EmailMessage,
  EmailRefusedError,
  type EmailSender,
  IDEMPOTENCY_WINDOW_MS,
} from "../lib/email.ts";
import { setFlagStage, type Stage } from "../lib/flags.ts";
import type { NewsletterDraft, Person, Viewer } from "../lib/model.ts";
import { generateDraftsForMonth, regenerateDraft, updateDraftContent } from "../lib/newsletter.ts";
import {
  deleteDraft,
  prepareNextIssue,
  resumeSend,
  RUN_LEASE_MS,
  sendDraft,
  sendTestDraft,
} from "../lib/newsletter_send.ts";
import type { Store } from "../lib/store.ts";
import { assert, assertEquals, assertRejects } from "./asserts.ts";
import { memoryStore } from "./fixtures.ts";

const JUNE = { year: 2026, month: 6 };
const START = new Date("2026-05-28T08:00:00Z");
const later = (ms: number) => () => new Date(START.getTime() + ms);

const GROUPS = [
  { key: "berg", label: "Berg", color: "blue" },
  { key: "dahl", label: "Dahl", color: "rose" },
];

const PEOPLE: Person[] = [
  { id: "emil", name: "Emil", born: "2018-06-04", died: null, affiliation: "berg", notes: "" },
];

function member(name: string, options: Partial<Viewer> = {}): Viewer {
  return {
    id: `id-${name}`,
    name,
    email: `${name.toLowerCase()}@example.com`,
    emailVerifiedAt: "2026-01-01",
    follow: ["berg"],
    isAdmin: false,
    feedToken: `feed-${name}`,
    newsletter: { subscribedAt: "2026-01-01", updatedAt: "2026-01-01" },
    ...options,
  };
}

/**
 * Behaves like the mail provider: one mail per idempotency key, whatever number
 * of times it is asked. `answer` decides what the caller hears.
 */
class Provider implements EmailSender {
  delivered: EmailMessage[] = [];
  requests: EmailMessage[] = [];
  #keys = new Set<string>();
  answer: (message: EmailMessage) => "ok" | "refused" | "lost request" | "lost answer" = () => "ok";
  /** Runs while a mail is on its way. */
  during: () => Promise<unknown> | void = () => {};

  async send(message: EmailMessage): Promise<void> {
    this.requests.push(message);
    const answer = this.answer(message);
    await this.during();
    if (answer === "refused") throw new EmailRefusedError("refused");
    if (answer === "lost request") throw new Error("connection reset");
    if (!message.idempotencyKey || !this.#keys.has(message.idempotencyKey)) {
      this.delivered.push(message);
      if (message.idempotencyKey) this.#keys.add(message.idempotencyKey);
    }
    if (answer === "lost answer") throw new Error("timed out");
  }

  get to(): string[] {
    return this.delivered.map((message) => message.to).sort();
  }
}

async function setup(viewers: Viewer[], stage: Stage = "everyone") {
  const store = await memoryStore(PEOPLE, GROUPS, viewers);
  await setFlagStage(store, "newsletter", "everyone", "Kari");
  const [draft] = await generateDraftsForMonth(store, JUNE, "Kari");
  await setFlagStage(store, "newsletter", stage, "Kari");
  return { store, draft, provider: new Provider() };
}

const statuses = (issue: NewsletterDraft | null) =>
  Object.fromEntries((issue?.deliveries ?? []).map((entry) => [entry.name, entry.status]));

Deno.test("two sends at the same time deliver one copy each", async () => {
  const { store, draft, provider } = await setup([member("Astrid"), member("Odd")]);
  provider.during = () => new Promise((resolve) => setTimeout(resolve, 5));
  const results = await Promise.allSettled([
    sendDraft(store, draft.id, "Kari", provider),
    sendDraft(store, draft.id, "Halvor", provider),
  ]);
  assertEquals(results.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
  assertEquals(provider.requests.length, 2);
  assertEquals(provider.to, ["astrid@example.com", "odd@example.com"]);
  const issue = await store.getNewsletterDraft(draft.id);
  assertEquals(issue?.status, "sent");
  assertEquals(issue?.recipientCount, 2);
});

Deno.test("the issue is claimed before the first mail goes out", async () => {
  const { store, draft, provider } = await setup([member("Astrid")]);
  let during: NewsletterDraft | null = null;
  provider.during = async () => {
    during = await store.getNewsletterDraft(draft.id);
    await assertRejects(() => deleteDraft(store, draft.id, "Kari"), "a running issue is kept");
    await assertRejects(() =>
      updateDraftContent(store, draft.id, { subject: "Ny", body: "Ny" }, "Kari")
    );
  };
  await sendDraft(store, draft.id, "Kari", provider);
  assertEquals((during as NewsletterDraft | null)?.status, "sending");
  assertEquals(statuses(during), { Astrid: "sending" });
});

Deno.test("only those who did not get it are tried again", async () => {
  const { store, draft, provider } = await setup(["Astrid", "Odd", "Emil"].map((n) => member(n)));
  provider.answer = (message) => message.to.startsWith("odd") ? "refused" : "ok";
  const first = await sendDraft(store, draft.id, "Kari", provider);
  assertEquals(first.status, "sending");
  assertEquals(statuses(first), { Astrid: "sent", Emil: "sent", Odd: "failed" });

  provider.answer = () => "ok";
  provider.requests = [];
  const second = await resumeSend(store, draft.id, "Kari", provider);
  assertEquals(provider.requests.map((message) => message.to), ["odd@example.com"]);
  assertEquals(second.status, "sent");
  assertEquals(second.recipientCount, 3);
  assertEquals(provider.to.length, 3);
  await assertRejects(() => resumeSend(store, draft.id, "Kari", provider));
});

Deno.test("an issue nobody got is not reported as sent", async () => {
  const { store, draft, provider } = await setup([member("Astrid"), member("Odd")]);
  provider.answer = () => "refused";
  const issue = await sendDraft(store, draft.id, "Kari", provider);
  assertEquals(issue.status, "sending");
  assertEquals(issue.recipientCount, undefined);
  const [entry] = await store.listAudit(1);
  assertEquals(entry.detail, "Sent 2026-06 (berg) to 0 of 2 recipients, not finished");
});

Deno.test("a mail without an answer is repeated with the same key, and arrives once", async () => {
  const { store, draft, provider } = await setup([member("Astrid"), member("Odd")]);
  provider.answer = (message) => message.to.startsWith("odd") ? "lost answer" : "lost request";
  const first = await sendDraft(store, draft.id, "Kari", provider, later(0));
  assertEquals(statuses(first), { Astrid: "unclear", Odd: "unclear" });
  assertEquals(provider.to, ["odd@example.com"]);

  // A refusal now does not prove that the first try was lost, so it stays unclear.
  provider.answer = () => "refused";
  const second = await resumeSend(store, draft.id, "Kari", provider, later(1000));
  assertEquals(statuses(second), { Astrid: "unclear", Odd: "unclear" });

  provider.answer = () => "ok";
  const third = await resumeSend(store, draft.id, "Kari", provider, later(2000));
  assertEquals(third.status, "sent");
  assertEquals(provider.to, ["astrid@example.com", "odd@example.com"]);
  for (const name of ["astrid", "odd"]) {
    const keys = provider.requests.filter((m) => m.to.startsWith(name)).map((m) =>
      m.idempotencyKey
    );
    assertEquals(new Set(keys).size, 1);
    assert(keys[0] && !keys[0].includes(name), "the key must not contain the address");
  }
});

Deno.test("an unclear mail is not repeated once the provider has forgotten the key", async () => {
  const { store, draft, provider } = await setup([member("Astrid")]);
  provider.answer = () => "lost answer";
  await sendDraft(store, draft.id, "Kari", provider, later(0));
  provider.answer = () => "ok";
  const issue = await resumeSend(
    store,
    draft.id,
    "Kari",
    provider,
    later(IDEMPOTENCY_WINDOW_MS + 1),
  );
  assertEquals(provider.requests.length, 1);
  assertEquals(issue.status, "sent");
  assertEquals(statuses(issue), { Astrid: "unclear" });
  assertEquals(issue.recipientCount, 0);
});

Deno.test("a refused mail gets a new key, so the provider does not repeat its refusal", async () => {
  const { store, draft, provider } = await setup([member("Astrid")]);
  provider.answer = () => "refused";
  await sendDraft(store, draft.id, "Kari", provider, later(0));
  provider.answer = () => "ok";
  // Also long after: a refused mail was certainly never delivered.
  await resumeSend(store, draft.id, "Kari", provider, later(IDEMPOTENCY_WINDOW_MS * 3));
  const [first, second] = provider.requests.map((message) => message.idempotencyKey);
  assert(first !== second);
  assertEquals(provider.to, ["astrid@example.com"]);
});

Deno.test("a run that died is picked up where it stopped", async () => {
  const { store, draft, provider } = await setup([member("Astrid"), member("Emil"), member("Odd")]);
  await sendDraft(store, draft.id, "Kari", provider, later(0));
  // As a crash would leave it: Astrid done, Emil claimed, Odd not reached.
  await store.updateNewsletterDraft(draft.id, (issue) => ({
    ...issue,
    status: "sending",
    deliveries: issue.deliveries!.map((entry) =>
      entry.name === "Astrid"
        ? entry
        : entry.name === "Emil"
        ? { ...entry, status: "sending" }
        : { name: entry.name, email: entry.email, status: "pending" }
    ),
  }));

  // Straight away it could still be running, so Emil is left alone.
  provider.requests = [];
  const early = await resumeSend(store, draft.id, "Kari", provider, later(1000));
  assertEquals(provider.requests.map((message) => message.to), ["odd@example.com"]);
  assertEquals(early.status, "sending");

  const done = await resumeSend(store, draft.id, "Kari", provider, later(RUN_LEASE_MS + 1));
  assertEquals(done.status, "sent");
  assertEquals(provider.to, ["astrid@example.com", "emil@example.com", "odd@example.com"]);
});

Deno.test("a sent issue can never become a draft again", async () => {
  const { store, draft, provider } = await setup([member("Astrid")]);
  // The model finishes writing only after somebody sent the draft.
  const slowModel = {
    async write() {
      const issue = await store.getNewsletterDraft(draft.id);
      if (issue?.status === "draft") await sendDraft(store, draft.id, "Kari", provider);
      return "En helt ny tekst.";
    },
  };
  await assertRejects(() => regenerateDraft(store, draft.id, "Halvor", slowModel));
  const issue = await store.getNewsletterDraft(draft.id);
  assertEquals(issue?.status, "sent");
  assertEquals(issue?.body, draft.body);
  await assertRejects(() => sendDraft(store, draft.id, "Kari", provider));
  assertEquals(provider.delivered.length, 1);
});

Deno.test("unsubscribing in the middle of a run takes effect", async () => {
  const { store, draft, provider } = await setup([member("Astrid"), member("Odd")]);
  provider.during = async () => {
    await store.updateViewer("id-Odd", ({ newsletter: _, ...rest }) => rest);
  };
  const issue = await sendDraft(store, draft.id, "Kari", provider);
  assertEquals(provider.to, ["astrid@example.com"]);
  assertEquals(statuses(issue), { Astrid: "sent", Odd: "skipped" });
  assertEquals(issue.status, "sent");
});

Deno.test("people who share an address get one copy", async () => {
  const { store, draft, provider } = await setup([
    member("Astrid", { email: "odd@example.com" }),
    member("Odd"),
  ]);
  await sendDraft(store, draft.id, "Kari", provider);
  assertEquals(provider.to, ["odd@example.com"]);
});

// --- Launch stages at send time ---

const FAMILY = [member("Kari", { isAdmin: true }), member("Astrid"), member("Odd")];

Deno.test("at admins, a draft made for everyone still only reaches admins", async () => {
  const { store, draft, provider } = await setup(FAMILY, "admins");
  const issue = await sendDraft(store, draft.id, "Kari", provider);
  assertEquals(provider.to, ["kari@example.com"]);
  assertEquals(statuses(issue), { Kari: "sent" });
});

Deno.test("switching back to admins in the middle of a run stops the rest", async () => {
  // Astrid comes first, then Kari (admin), then Odd.
  const { store, draft, provider } = await setup(FAMILY);
  provider.during = async () => {
    await setFlagStage(store, "newsletter", "admins", "Kari");
  };
  const issue = await sendDraft(store, draft.id, "Kari", provider);
  assertEquals(provider.to, ["astrid@example.com", "kari@example.com"]);
  assertEquals(statuses(issue), { Astrid: "sent", Kari: "sent", Odd: "pending" });

  // Continuing at the same stage still reaches nobody else.
  await resumeSend(store, draft.id, "Kari", provider);
  assertEquals(provider.delivered.length, 2);
  await setFlagStage(store, "newsletter", "everyone", "Kari");
  provider.during = () => {};
  assertEquals((await resumeSend(store, draft.id, "Kari", provider)).status, "sent");
  assertEquals(provider.to, ["astrid@example.com", "kari@example.com", "odd@example.com"]);
});

Deno.test("somebody who stops being an admin is not mailed at admins", async () => {
  const { store, draft, provider } = await setup(FAMILY, "admins");
  await store.updateViewer("id-Kari", (viewer) => ({ ...viewer, isAdmin: false }));
  await assertRejects(() => sendDraft(store, draft.id, "Kari", provider));
  assertEquals(provider.requests, []);
});

Deno.test("switched off, nothing is sent: no issue, no retry, no test mail", async () => {
  const { store, draft, provider } = await setup(FAMILY, "off");
  await assertRejects(() => sendDraft(store, draft.id, "Kari", provider));
  await assertRejects(() => sendTestDraft(store, draft.id, FAMILY[0], provider));
  assertEquals((await store.getNewsletterDraft(draft.id))?.status, "draft");

  await setFlagStage(store, "newsletter", "everyone", "Kari");
  provider.answer = () => "refused";
  await sendDraft(store, draft.id, "Kari", provider);
  await setFlagStage(store, "newsletter", "off", "Kari");
  provider.requests = [];
  await assertRejects(() => resumeSend(store, draft.id, "Kari", provider));
  assertEquals(provider.requests, []);
});

Deno.test("a test mail goes to the admin who asked and nobody else", async () => {
  const { store, draft, provider } = await setup(FAMILY, "admins");
  assertEquals(await sendTestDraft(store, draft.id, FAMILY[0], provider), "kari@example.com");
  await assertRejects(() => sendTestDraft(store, draft.id, FAMILY[1], provider));
  assertEquals(provider.to, ["kari@example.com"]);
  assertEquals((await store.getNewsletterDraft(draft.id))?.status, "draft");
});

Deno.test("the monthly job drafts for and mails only those the stage covers", async () => {
  // Followed branches decide the draft, so Astrid would need one of her own.
  const family = [
    member("Kari", { isAdmin: true }),
    member("Astrid", { follow: ["berg", "dahl"] }),
  ];
  const prepare = (store: Store, provider: Provider) =>
    prepareNextIssue(store, provider, null, START);

  const off = await memoryStore(PEOPLE, GROUPS, family);
  await setFlagStage(off, "newsletter", "off", "Kari");
  const silent = new Provider();
  assertEquals((await prepare(off, silent)).drafts, 0);
  assertEquals(await off.listNewsletterDrafts(), []);
  assertEquals(silent.requests, []);

  const store = await memoryStore(PEOPLE, GROUPS, family);
  const provider = new Provider();
  assertEquals(await prepare(store, provider), {
    month: "2026-06",
    stage: "admins", // the stage a new installation starts at
    drafts: 1,
    notified: 1,
  });
  assertEquals((await store.listNewsletterDrafts()).map((draft) => draft.segment), ["berg"]);
  assertEquals(provider.to, ["kari@example.com"]);

  // Running it again makes nothing and mails nobody.
  assertEquals((await prepare(store, provider)).notified, 0);
  assertEquals(provider.delivered.length, 1);

  await setFlagStage(store, "newsletter", "everyone", "Kari");
  assertEquals((await prepare(store, provider)).drafts, 1);
  assertEquals(provider.to, ["kari@example.com", "kari@example.com"]);
});
