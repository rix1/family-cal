import type { EmailMessage } from "../lib/email.ts";
import { closeStoreForTests, getStore } from "../lib/db.ts";
import { setFlagStage } from "../lib/flags.ts";
import { createIssue } from "../lib/newsletter.ts";
import { sendIssue } from "../lib/newsletter_send.ts";
import { unsubscribeUrl } from "../lib/unsubscribe.ts";
import { linkIsValid, type LinkPurpose, linkSecretProblem, signLink } from "../lib/signed_links.ts";
import en from "../translations/en.json" with { type: "json" };
import nb from "../translations/nb.json" with { type: "json" };
import { assert, assertEquals, assertRejects } from "./asserts.ts";
import { member, populateTestStore, TEST_VIEWERS } from "./fixtures.ts";

Deno.env.set("KV_PATH", ":memory:");
Deno.env.set("BASE_URL", "https://cal.example.com");
const SECRET = "only-for-tests-0123456789-abcdefghij";
Deno.env.set("LINK_SECRET", SECRET);

const { app } = await import("../main.ts");
const route = await import("../routes/newsletter/unsubscribe.tsx");
const remindersRoute = await import("../routes/reminders/unsubscribe.tsx");
const PURPOSE: LinkPurpose = "newsletter-unsubscribe";

async function withSecret(secret: string | null, fn: () => unknown): Promise<void> {
  if (secret === null) Deno.env.delete("LINK_SECRET");
  else Deno.env.set("LINK_SECRET", secret);
  try {
    await fn();
  } finally {
    Deno.env.set("LINK_SECRET", SECRET);
  }
}

// --- The signature ---

Deno.test("a signature holds for one subject, one purpose and one secret", async () => {
  const signature = await signLink(PURPOSE, "id-kari");
  assert(/^[\w-]{43}$/.test(signature), "safe in a URL as it is");
  assertEquals(await linkIsValid(PURPOSE, "id-kari", signature), true);
  assertEquals(await linkIsValid(PURPOSE, "id-odd", signature), false);
  assertEquals(await linkIsValid("something-else" as LinkPurpose, "id-kari", signature), false);
  await withSecret("another-secret-for-tests-0123456789", async () => {
    assertEquals(await linkIsValid(PURPOSE, "id-kari", signature), false);
  });
});

Deno.test("anything that is no signature is simply not valid", async () => {
  const signature = await signLink(PURPOSE, "id-kari");
  const wrong = ["", "x", "æøå", "****", signature.slice(0, -4), `${signature}AAAA`];
  for (const attempt of wrong) {
    assertEquals(await linkIsValid(PURPOSE, "id-kari", attempt), false, attempt);
  }
});

Deno.test("a missing or short secret is refused with a reason", async () => {
  assertEquals(linkSecretProblem(), null);
  for (const [secret, reason] of [[null, "not set"], ["  ", "not set"], ["short", "shorter"]]) {
    await withSecret(secret, async () => {
      assert(linkSecretProblem()!.includes(reason!));
      await assertRejects(() => signLink(PURPOSE, "id-kari"));
    });
  }
});

// --- The page ---

function pageTest(name: string, fn: () => Promise<void>) {
  Deno.test(name, async () => {
    try {
      const store = await getStore();
      await populateTestStore(store);
      for (const { id } of TEST_VIEWERS) await signUp(id);
      await fn();
    } finally {
      await closeStoreForTests();
    }
  });
}

async function signUp(id: string): Promise<void> {
  await (await getStore()).updateViewer(id, (viewer) => ({
    ...viewer,
    newsletter: { subscribedAt: "2026-01-01", updatedAt: "2026-01-01" },
  }));
}

async function signedUp(): Promise<string[]> {
  return (await (await getStore()).listViewers()).filter((viewer) => viewer.newsletter)
    .map((viewer) => viewer.id).sort();
}

const linkFor = (id: string) => unsubscribeUrl("newsletter", member(id, "Whoever"));
const reminderLinkFor = (id: string) => unsubscribeUrl("reminders", member(id, "Whoever"));

type Outcome = { done: boolean } | { status: number; message: string };

/** What the page does, in the language it ended up in. */
async function open(
  method: "GET" | "POST",
  url: string,
  locale: "nb" | "en" = "nb",
  { handlers } = route,
) {
  const state = { locale };
  const ctx = { req: new Request(url, { method }), url: new URL(url), state } as never;
  const outcome: Outcome = await handlers[method](ctx).then(
    (result) => (result as { data: { done: boolean } }).data,
    (error) => ({ status: error.status, message: error.message }),
  );
  return { outcome, locale: state.locale };
}

pageTest("opening the link changes nothing; the button unsubscribes that member only", async () => {
  const url = await linkFor("view-dk");
  assertEquals((await open("GET", url)).outcome, { done: false });
  assertEquals(await signedUp(), ["admin", "view-all", "view-dk"]);

  assertEquals((await open("POST", url)).outcome, { done: true });
  assertEquals(await signedUp(), ["admin", "view-all"]);
  // Again, as a mail program may.
  assertEquals((await open("POST", url)).outcome, { done: true });
  const audit = await (await getStore()).listAudit();
  assertEquals(audit.map((entry) => entry.action), ["newsletter_unsubscribe"]);
});

pageTest("a link that isn't ours does nothing", async () => {
  const store = await getStore();
  const own = new URL(await linkFor("view-dk"));
  const wrong = ["", "?m=view-dk", `?m=view-all&s=${own.searchParams.get("s")}`, "?m=view-dk&s=x"];
  for (const method of ["GET", "POST"] as const) {
    for (const query of wrong) {
      const url = `https://cal.example.com/newsletter/unsubscribe${query}`;
      // Below "everyone" it reads like any other unknown page.
      await setFlagStage(store, "newsletter", "admins", "Kari");
      assertEquals((await open(method, url)).outcome, {
        status: 404,
        message: nb["error.notFound.message"],
      });
      await setFlagStage(store, "newsletter", "everyone", "Kari");
      assertEquals((await open(method, url, "en")).outcome, {
        status: 404,
        message: en["newsletter.unsubscribe.invalid"],
      });
    }
  }
  assertEquals((await signedUp()).length, 3);
});

pageTest("a link works at every launch stage, for whoever still holds one", async () => {
  await setFlagStage(await getStore(), "newsletter", "off", "Kari");
  assertEquals((await open("POST", await linkFor("view-all"))).outcome, { done: true });
  assertEquals(await signedUp(), ["admin", "view-dk"]);
  assertEquals((await open("POST", await linkFor("long-gone"))).outcome, { done: true });
});

pageTest(
  "the reminders have a link of their own, and neither link stops the other mail",
  async () => {
    const store = await getStore();
    await store.updateViewer("view-dk", (viewer) => ({ ...viewer, remindersSince: "2026-01-01" }));
    const state = async () => {
      const viewer = await store.getViewer("view-dk");
      return [Boolean(viewer?.newsletter), Boolean(viewer?.remindersSince)];
    };
    const reminderLink = await reminderLinkFor("view-dk");
    assert(new URL(reminderLink).pathname === "/reminders/unsubscribe");

    // Each signature on the other page.
    const swap = (url: string, path: string) =>
      `https://cal.example.com${path}${new URL(url).search}`;
    const invalid = { status: 404, message: nb["error.notFound.message"] };
    const wrong = [
      await open("POST", swap(reminderLink, "/newsletter/unsubscribe")),
      await open(
        "POST",
        swap(await linkFor("view-dk"), "/reminders/unsubscribe"),
        "nb",
        remindersRoute,
      ),
    ];
    assertEquals(wrong.map(({ outcome }) => outcome), [invalid, invalid]);
    assertEquals(await state(), [true, true]);

    assertEquals((await open("GET", reminderLink, "nb", remindersRoute)).outcome, { done: false });
    assertEquals(await state(), [true, true]);
    for (let press = 0; press < 2; press++) {
      assertEquals((await open("POST", reminderLink, "nb", remindersRoute)).outcome, {
        done: true,
      });
    }
    assertEquals(await state(), [true, false]);
  },
);

pageTest("the page speaks the member's language", async () => {
  await (await getStore()).updateViewer("view-dk", (viewer) => ({ ...viewer, locale: "en" }));
  assertEquals((await open("GET", await linkFor("view-dk"), "nb")).locale, "en");
  assertEquals((await open("GET", await linkFor("view-all"), "nb")).locale, "nb");
});

pageTest("a mail program can unsubscribe with the headers alone", async () => {
  const store = await getStore();
  await setFlagStage(store, "newsletter", "everyone", "Kari");
  await createIssue(store, { year: 2026, month: 6 }, "Kari");
  const sent: EmailMessage[] = [];
  await sendIssue(store, "2026-06", "Kari", {
    send: (message) => Promise.resolve(void sent.push(message)),
  });
  const mail = sent.find((message) => message.to === "everyone@example.com")!;
  assertEquals(mail.headers!["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  const url = mail.headers!["List-Unsubscribe"].match(/^<(https:[^>]+)>$/)![1];
  assert(mail.text!.includes(url), "the reader's own link is the same");
  assert(!url.includes("everyone"), "no address in the link");

  // The request RFC 8058 describes: no cookies, a fixed body.
  const { outcome } = await open("POST", url);
  assertEquals(outcome, { done: true });
  assertEquals(await signedUp(), ["admin", "view-dk"]);
});

Deno.test("the app starts without a secret", async () => {
  await withSecret(null, () => assert(app.handler()));
});
