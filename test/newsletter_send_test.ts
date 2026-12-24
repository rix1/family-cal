import { RUN_LEASE_MS } from "../lib/delivery.ts";
import { IDEMPOTENCY_WINDOW_MS } from "../lib/email.ts";
import { setFlagStage, type Stage } from "../lib/flags.ts";
import type { NewsletterIssue, Person, Viewer } from "../lib/model.ts";
import { createIssue, rewriteIssue, updateIssue } from "../lib/newsletter.ts";
import {
  deleteIssue,
  prepareNextIssue,
  resumeSend,
  sendIssue,
  sendTestIssue,
} from "../lib/newsletter_send.ts";
import type { Store } from "../lib/store.ts";
import { assert, assertEquals, assertRejects } from "./asserts.ts";
import { memoryStore } from "./fixtures.ts";
import { Provider } from "./provider.ts";

Deno.env.set("BASE_URL", "https://cal.example.com");
Deno.env.set("LINK_SECRET", "only-for-tests-0123456789-abcdefghij");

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

async function setup(viewers: Viewer[], stage: Stage = "everyone") {
  const store = await memoryStore(PEOPLE, GROUPS, viewers);
  await setFlagStage(store, "newsletter", "everyone", "Kari");
  const { issue: draft } = await createIssue(store, JUNE, "Kari");
  await setFlagStage(store, "newsletter", stage, "Kari");
  return { store, draft, provider: new Provider() };
}

const statuses = (issue: NewsletterIssue | null) =>
  Object.fromEntries((issue?.deliveries ?? []).map((entry) => [entry.name, entry.status]));

Deno.test("two sends at the same time deliver one copy each", async () => {
  const { store, draft, provider } = await setup([member("Astrid"), member("Odd")]);
  provider.during = () => new Promise((resolve) => setTimeout(resolve, 5));
  const results = await Promise.allSettled([
    sendIssue(store, draft.id, "Kari", provider),
    sendIssue(store, draft.id, "Halvor", provider),
  ]);
  assertEquals(results.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
  assertEquals(provider.requests.length, 2);
  assertEquals(provider.to, ["astrid@example.com", "odd@example.com"]);
  const issue = await store.getNewsletterIssue(draft.id);
  assertEquals(issue?.status, "sent");
  assertEquals(issue?.recipientCount, 2);
});

Deno.test("the issue is claimed before the first mail goes out", async () => {
  const { store, draft, provider } = await setup([member("Astrid")]);
  let during: NewsletterIssue | null = null;
  provider.during = async () => {
    during = await store.getNewsletterIssue(draft.id);
    await assertRejects(() => deleteIssue(store, draft.id, "Kari"), "a running issue is kept");
    await assertRejects(() => updateIssue(store, draft.id, { subject: "Ny", intro: "Ny" }, "Kari"));
  };
  await sendIssue(store, draft.id, "Kari", provider);
  assertEquals((during as NewsletterIssue | null)?.status, "sending");
  assertEquals(statuses(during), { Astrid: "sending" });
});

Deno.test("only those who did not get it are tried again", async () => {
  const { store, draft, provider } = await setup(["Astrid", "Odd", "Emil"].map((n) => member(n)));
  provider.answer = (message) => message.to.startsWith("odd") ? "refused" : "ok";
  const first = await sendIssue(store, draft.id, "Kari", provider);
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
  const issue = await sendIssue(store, draft.id, "Kari", provider);
  assertEquals(issue.status, "sending");
  assertEquals(issue.recipientCount, undefined);
  const [entry] = await store.listAudit(1);
  assertEquals(entry.detail, "Sent 2026-06 to 0 of 2 recipients, not finished");
});

Deno.test("a mail without an answer is repeated with the same key, and arrives once", async () => {
  const { store, draft, provider } = await setup([member("Astrid"), member("Odd")]);
  provider.answer = (message) => message.to.startsWith("odd") ? "lost answer" : "lost request";
  const first = await sendIssue(store, draft.id, "Kari", provider, later(0));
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
  await sendIssue(store, draft.id, "Kari", provider, later(0));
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
  await sendIssue(store, draft.id, "Kari", provider, later(0));
  provider.answer = () => "ok";
  // Also long after: a refused mail was certainly never delivered.
  await resumeSend(store, draft.id, "Kari", provider, later(IDEMPOTENCY_WINDOW_MS * 3));
  const [first, second] = provider.requests.map((message) => message.idempotencyKey);
  assert(first !== second);
  assertEquals(provider.to, ["astrid@example.com"]);
});

Deno.test("a run that died is picked up where it stopped", async () => {
  const { store, draft, provider } = await setup([member("Astrid"), member("Emil"), member("Odd")]);
  await sendIssue(store, draft.id, "Kari", provider, later(0));
  // As a crash would leave it: Astrid done, Emil claimed, Odd not reached.
  await store.updateNewsletterIssue(draft.id, (issue) => ({
    ...issue,
    status: "sending",
    deliveries: issue.deliveries!.map((entry) =>
      entry.name === "Astrid"
        ? entry
        : entry.name === "Emil"
        ? { ...entry, status: "sending" }
        : { viewerId: entry.viewerId, name: entry.name, email: entry.email, status: "pending" }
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
      const issue = await store.getNewsletterIssue(draft.id);
      if (issue?.status === "draft") await sendIssue(store, draft.id, "Kari", provider);
      return "En helt ny tekst.";
    },
  };
  await assertRejects(() => rewriteIssue(store, draft.id, "Halvor", slowModel));
  const issue = await store.getNewsletterIssue(draft.id);
  assertEquals(issue?.status, "sent");
  assertEquals(issue?.intro, draft.intro);
  await assertRejects(() => sendIssue(store, draft.id, "Kari", provider));
  assertEquals(provider.delivered.length, 1);
});

Deno.test("unsubscribing in the middle of a run takes effect", async () => {
  const { store, draft, provider } = await setup([member("Astrid"), member("Odd")]);
  provider.during = async () => {
    await store.updateViewer("id-Odd", ({ newsletter: _, ...rest }) => rest);
  };
  const issue = await sendIssue(store, draft.id, "Kari", provider);
  assertEquals(provider.to, ["astrid@example.com"]);
  assertEquals(statuses(issue), { Astrid: "sent", Odd: "skipped" });
  assertEquals(issue.status, "sent");
});

// --- The finished mails ---

Deno.test("a retry sends exactly the same, whatever changed meanwhile", async () => {
  const { store, draft, provider } = await setup([member("Astrid"), member("Odd")]);
  provider.answer = () => "lost answer";
  await sendIssue(store, draft.id, "Kari", provider, later(0));

  await store.upsertPerson({ ...PEOPLE[0], name: "Emil Berg" });
  await store.upsertPerson({ ...PEOPLE[0], id: "ny", name: "Ny Person" });
  await store.updateViewer("id-Odd", (viewer) => ({ ...viewer, name: "Odd Berg", locale: "en" }));
  const secret = Deno.env.get("LINK_SECRET")!;
  Deno.env.set("LINK_SECRET", "another-secret-for-tests-0123456789");
  try {
    provider.answer = () => "ok";
    await resumeSend(store, draft.id, "Kari", provider, later(1000));
  } finally {
    Deno.env.set("LINK_SECRET", secret);
  }
  assertEquals(provider.requests.length, 4);
  assertEquals(provider.requests.slice(2), provider.requests.slice(0, 2));
  assertEquals(provider.to, ["astrid@example.com", "odd@example.com"]);
});

Deno.test("all mails are finished before the first one leaves, and gone when it is done", async () => {
  const { store, draft, provider } = await setup([member("Astrid"), member("Odd")]);
  provider.during = async () => {
    for (const id of ["id-Astrid", "id-Odd"]) {
      assert(await store.getNewsletterMail(draft.id, id), `${id} has no finished mail`);
    }
  };
  provider.answer = (message) => message.to.startsWith("odd") ? "refused" : "ok";
  await sendIssue(store, draft.id, "Kari", provider);
  assert(await store.getNewsletterMail(draft.id, "id-Odd"), "still needed for another try");
  provider.answer = () => "ok";
  await resumeSend(store, draft.id, "Kari", provider);
  for (const id of ["id-Astrid", "id-Odd"]) {
    assertEquals(await store.getNewsletterMail(draft.id, id), null);
  }
});

/** Emil's branch is Astrid's no longer, or never was: she follows only dahl from here on. */
const loseAccess = (store: Store) =>
  store.updateViewer("id-Astrid", (viewer) => ({ ...viewer, follow: ["dahl"] }));

Deno.test("a mail is made again when its reader lost access before it went out", async () => {
  const { store, draft, provider } = await setup([
    member("Astrid", { follow: ["berg", "dahl"] }),
  ]);
  await store.upsertPerson({ ...PEOPLE[0], id: "halvor", name: "Halvor", affiliation: "dahl" });
  provider.answer = () => "refused";
  await sendIssue(store, draft.id, "Kari", provider);
  assert(provider.requests[0].text!.includes("Emil"));

  await loseAccess(store);
  provider.answer = () => "ok";
  const issue = await resumeSend(store, draft.id, "Kari", provider);
  assertEquals(issue.status, "sent");
  assert(provider.delivered[0].text!.includes("Halvor"));
  assert(!provider.delivered[0].text!.includes("Emil"));
});

Deno.test("nothing goes out when all a reader had is out of reach", async () => {
  const { store, draft, provider } = await setup([member("Astrid")]);
  provider.answer = () => "refused";
  await sendIssue(store, draft.id, "Kari", provider);
  await loseAccess(store);
  provider.answer = () => "ok";
  const issue = await resumeSend(store, draft.id, "Kari", provider);
  assertEquals(statuses(issue), { Astrid: "skipped" });
  assertEquals(provider.delivered, []);
});

Deno.test("a mail in doubt is not repeated once its reader has lost access", async () => {
  const { store, draft, provider } = await setup([member("Astrid")]);
  provider.answer = () => "lost request";
  await sendIssue(store, draft.id, "Kari", provider, later(0));
  await loseAccess(store);
  provider.answer = () => "ok";
  const issue = await resumeSend(store, draft.id, "Kari", provider, later(1000));
  assertEquals(provider.requests.length, 1);
  assertEquals(statuses(issue), { Astrid: "unclear" });
});

Deno.test("a mail waiting for an address that changed goes to the new one", async () => {
  const { store, draft, provider } = await setup([member("Astrid")]);
  provider.answer = () => "refused";
  await sendIssue(store, draft.id, "Kari", provider);
  await store.updateViewer("id-Astrid", (viewer) => ({ ...viewer, email: "ny@example.com" }));
  provider.answer = () => "ok";
  await resumeSend(store, draft.id, "Kari", provider);
  assertEquals(provider.to, ["ny@example.com"]);
});

Deno.test("a text that makes too large a mail is refused while it can still be edited", async () => {
  const { store, draft, provider } = await setup([member("Astrid")]);
  const edit = (intro: string) => updateIssue(store, draft.id, { subject: "Juni", intro }, "Kari");
  await edit("[a](/b) ".repeat(740));
  await assertRejects(() => sendIssue(store, draft.id, "Kari", provider));
  assertEquals((await store.getNewsletterIssue(draft.id))?.status, "draft");
  assertEquals(provider.requests, []);

  await edit("Hei på deg! ".repeat(499));
  assertEquals((await sendIssue(store, draft.id, "Kari", provider)).status, "sent");
});

Deno.test("without a secret for its links nothing is sent, and the issue stays a draft", async () => {
  const { store, draft, provider } = await setup([member("Astrid", { isAdmin: true })]);
  for (const name of ["LINK_SECRET", "BASE_URL"]) {
    const value = Deno.env.get(name)!;
    Deno.env.delete(name);
    try {
      const refused = [
        () => sendIssue(store, draft.id, "Kari", provider),
        () => sendTestIssue(store, draft.id, member("Astrid", { isAdmin: true }), provider),
      ];
      for (const send of refused) {
        const error = await send().then(() => null, (error) => error);
        assert(error?.message.includes(`${name} is not set`), `must name ${name}`);
      }
    } finally {
      Deno.env.set(name, value);
    }
  }
  assertEquals(provider.requests, []);
  assertEquals((await store.getNewsletterIssue(draft.id))?.status, "draft");
});

// --- Launch stages at send time ---

const FAMILY = [member("Kari", { isAdmin: true }), member("Astrid"), member("Odd")];

Deno.test("at admins, a draft made for everyone still only reaches admins", async () => {
  const { store, draft, provider } = await setup(FAMILY, "admins");
  const issue = await sendIssue(store, draft.id, "Kari", provider);
  assertEquals(provider.to, ["kari@example.com"]);
  assertEquals(statuses(issue), { Kari: "sent" });
});

Deno.test("switching back to admins in the middle of a run stops the rest", async () => {
  // Astrid comes first, then Kari (admin), then Odd.
  const { store, draft, provider } = await setup(FAMILY);
  provider.during = async () => {
    await setFlagStage(store, "newsletter", "admins", "Kari");
  };
  const issue = await sendIssue(store, draft.id, "Kari", provider);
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
  await assertRejects(() => sendIssue(store, draft.id, "Kari", provider));
  assertEquals(provider.requests, []);
});

Deno.test("switched off, nothing is sent: no issue, no retry, no test mail", async () => {
  const { store, draft, provider } = await setup(FAMILY, "off");
  await assertRejects(() => sendIssue(store, draft.id, "Kari", provider));
  await assertRejects(() => sendTestIssue(store, draft.id, FAMILY[0], provider));
  assertEquals((await store.getNewsletterIssue(draft.id))?.status, "draft");

  await setFlagStage(store, "newsletter", "everyone", "Kari");
  provider.answer = () => "refused";
  await sendIssue(store, draft.id, "Kari", provider);
  await setFlagStage(store, "newsletter", "off", "Kari");
  provider.requests = [];
  await assertRejects(() => resumeSend(store, draft.id, "Kari", provider));
  assertEquals(provider.requests, []);
});

Deno.test("a test mail goes to the admin who asked and nobody else", async () => {
  const { store, draft, provider } = await setup(FAMILY, "admins");
  assertEquals(await sendTestIssue(store, draft.id, FAMILY[0], provider), "kari@example.com");
  await assertRejects(() => sendTestIssue(store, draft.id, FAMILY[1], provider));
  assertEquals(provider.to, ["kari@example.com"]);
  assertEquals((await store.getNewsletterIssue(draft.id))?.status, "draft");
});

Deno.test("the monthly job makes one issue, only when somebody would get it", async () => {
  const prepare = (store: Store, provider: Provider) =>
    prepareNextIssue(store, provider, null, START);
  const nothing = (stage: Stage) => ({
    month: "2026-06",
    stage,
    created: false,
    notified: 0,
  });

  const off = await memoryStore(PEOPLE, GROUPS, FAMILY);
  await setFlagStage(off, "newsletter", "off", "Kari");
  const provider = new Provider();
  assertEquals(await prepare(off, provider), nothing("off"));
  assertEquals(await off.listNewsletterIssues(), []);

  // At the stage a new installation starts at, a member who signed up doesn't count.
  const members = await memoryStore(PEOPLE, GROUPS, FAMILY.slice(1));
  assertEquals(await prepare(members, provider), nothing("admins"));
  assertEquals(provider.requests, []);

  const store = await memoryStore(PEOPLE, GROUPS, FAMILY);
  assertEquals(await prepare(store, provider), {
    month: "2026-06",
    stage: "admins",
    created: true,
    notified: 1,
  });
  assertEquals(provider.to, ["kari@example.com"]);
  assert(provider.delivered[0].text!.includes("https://cal.example.com/admin/newsletters/2026-06"));

  // Running it again makes nothing and mails nobody.
  assertEquals(await prepare(store, provider), nothing("admins"));
  assertEquals((await store.listNewsletterIssues()).length, 1);
  assertEquals(provider.delivered.length, 1);
});

Deno.test("trouble with storing one outcome doesn't keep the rest from their mail", async () => {
  const names = ["Astrid", "Emil", "Odd"];
  // Each reader has two writes: the claim before the mail and the outcome after it.
  for (const failing of [1, 2]) {
    const { store, draft, provider } = await setup(names.map((name) => member(name)));
    const update = store.updateNewsletterIssue.bind(store);
    let writes = -1; // the first one claims the issue
    store.updateNewsletterIssue = (id, change) =>
      ++writes === failing
        ? Promise.reject(new TypeError("database is locked"))
        : update(id, change);
    const first = await sendIssue(store, draft.id, "Kari", provider, later(0));
    assertEquals(first.status, "sending", "still open, since one is unaccounted for");
    assertEquals(statuses(first), {
      Astrid: failing === 1 ? "pending" : "sending",
      Emil: "sent",
      Odd: "sent",
    });
    const second = await resumeSend(
      store,
      draft.id,
      "Kari",
      provider,
      later(RUN_LEASE_MS + 1000),
    );
    assertEquals(second.status, "sent");
    assertEquals(provider.to, names.map((name) => `${name.toLowerCase()}@example.com`));
  }
});
