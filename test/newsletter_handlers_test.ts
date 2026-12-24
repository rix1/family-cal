import { closeStoreForTests, getStore } from "../lib/db.ts";
import { pad2 } from "../lib/dates.ts";
import { addMonths, monthKey, osloToday } from "../lib/newsletter.ts";
import { assert, assertEquals, assertRejects, assertStringIncludes } from "./asserts.ts";
import { populateTestStore } from "./fixtures.ts";

Deno.env.set("KV_PATH", ":memory:");
Deno.env.set("BASE_URL", "https://cal.example.com");
Deno.env.set("LINK_SECRET", "only-for-tests-0123456789-abcdefghij");

const profileRoute = await import("../routes/profile/index.tsx");
const adminNewslettersRoute = await import("../routes/admin/newsletters/index.tsx");
const draftRoute = await import("../routes/admin/newsletters/[id].tsx");

function ctx(
  url: string,
  init: RequestInit = {},
  params: Record<string, string> = {},
) {
  const req = new Request(url, init);
  return { req, url: new URL(req.url), params } as never;
}

function routeTest(name: string, fn: () => void | Promise<void>) {
  Deno.test(name, async () => {
    try {
      const store = await getStore();
      await populateTestStore(store);
      // Open to all here; stages are tested in newsletter_gate_test.ts.
      await store.updateStages(() => ({ newsletter: "everyone" }));
      await fn();
    } finally {
      await closeStoreForTests();
    }
  });
}

function form(entries: Record<string, string | string[]>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) {
    for (const item of Array.isArray(value) ? value : [value]) data.append(key, item);
  }
  return data;
}

const VIEWER = { cookie: "family_viewer=view-all" };
const ADMIN = { cookie: "family_viewer=admin" };

routeTest("the profile page requires a viewer session", async () => {
  await assertRejects(() => profileRoute.handlers.GET(ctx("http://localhost/profile/")));
  await assertRejects(() =>
    profileRoute.handlers.POST(
      ctx("http://localhost/profile/", { method: "POST", body: form({ action: "subscribe" }) }),
    )
  );
});

routeTest("a viewer edits the groups they follow", async () => {
  const store = await getStore();
  const res = await profileRoute.handlers.POST(
    ctx("http://localhost/profile/", {
      method: "POST",
      headers: VIEWER,
      body: form({ action: "groups", groups: ["dk"] }),
    }),
  );
  assert(res instanceof Response);
  assertEquals(res.headers.get("location"), "/profile/?saved=groups");
  assertEquals((await store.getViewer("view-all"))?.follow, ["dk"]);

  // Unknown groups are rejected.
  await assertRejects(() =>
    profileRoute.handlers.POST(
      ctx("http://localhost/profile/", {
        method: "POST",
        headers: VIEWER,
        body: form({ action: "groups", groups: ["bogus"] }),
      }),
    )
  );
});

routeTest("a viewer subscribes to and unsubscribes from the monthly email", async () => {
  const store = await getStore();
  const subscribed = await profileRoute.handlers.POST(
    ctx("http://localhost/profile/", {
      method: "POST",
      headers: VIEWER,
      body: form({ action: "subscribe" }),
    }),
  );
  assert(subscribed instanceof Response);
  assertEquals(subscribed.status, 303);
  assertEquals(subscribed.headers.get("location"), "/profile/?saved=subscribed");
  let viewer = await store.getViewer("view-all");
  assert(viewer?.newsletter);

  const page = await profileRoute.handlers.GET(
    ctx("http://localhost/profile/?saved=subscribed", { headers: VIEWER }),
  );
  assert(!(page instanceof Response));
  assertEquals(page.data.subscribed, true);

  const unsubscribed = await profileRoute.handlers.POST(
    ctx("http://localhost/profile/", {
      method: "POST",
      headers: VIEWER,
      body: form({ action: "unsubscribe" }),
    }),
  );
  assert(unsubscribed instanceof Response);
  assertEquals(unsubscribed.headers.get("location"), "/profile/?saved=unsubscribed");
  viewer = await store.getViewer("view-all");
  assertEquals(viewer?.newsletter, undefined);

  const actions = (await store.listAudit()).map((entry) => entry.action);
  assert(actions.includes("newsletter_subscribe"));
  assert(actions.includes("newsletter_unsubscribe"));
});

/** Subscribe the viewer, whose address is known to reach them. */
async function subscribeViewer() {
  await (await getStore()).updateViewer("view-all", (viewer) => ({
    ...viewer,
    emailVerifiedAt: "2026-01-01T00:00:00.000Z",
  }));
  await profileRoute.handlers.POST(
    ctx("http://localhost/profile/", {
      method: "POST",
      headers: VIEWER,
      body: form({ action: "subscribe" }),
    }),
  );
}

routeTest("admin newsletters require an admin capability", async () => {
  await assertRejects(() =>
    adminNewslettersRoute.handlers.GET(ctx("http://localhost/admin/newsletters/"))
  );
  await assertRejects(() =>
    adminNewslettersRoute.handlers.GET(
      ctx("http://localhost/admin/newsletters/", {
        headers: { cookie: "family_admin=view-all" },
      }),
    )
  );
  const page = await adminNewslettersRoute.handlers.GET(
    ctx("http://localhost/admin/newsletters/", { headers: ADMIN }),
  );
  assert(!(page instanceof Response));
  assertEquals(page.data.issues, []);
});

routeTest("unknown newsletter actions are rejected", async () => {
  await assertRejects(() =>
    adminNewslettersRoute.handlers.POST(
      ctx("http://localhost/admin/newsletters/", {
        method: "POST",
        headers: ADMIN,
        body: form({ action: "bogus" }),
      }),
    )
  );
});

const LIST = "http://localhost/admin/newsletters/";

function post(url: string, entries: Record<string, string>, id?: string, headers = ADMIN) {
  const context = ctx(url, { method: "POST", headers, body: form(entries) }, id ? { id } : {});
  return id ? draftRoute.handlers.POST(context) : adminNewslettersRoute.handlers.POST(context);
}

/** Next month, with a birthday in it that everyone in the "no" branch sees. */
async function nextMonth(): Promise<string> {
  const today = osloToday();
  const target = addMonths({ year: today.year, month: today.month }, 1);
  await (await getStore()).upsertPerson({
    id: "nl-target",
    name: "Nyhetsbrevperson",
    born: `${target.year - 30}-${pad2(target.month)}-15`,
    died: null,
    affiliation: "no",
    notes: "",
  });
  await subscribeViewer();
  return monthKey(target);
}

async function openIssue(id: string) {
  const result = await draftRoute.handlers.GET(ctx(`${LIST}${id}`, { headers: ADMIN }, { id }));
  assert(!(result instanceof Response) && "issue" in result.data);
  return result.data;
}

async function openList() {
  const result = await adminNewslettersRoute.handlers.GET(ctx(LIST, { headers: ADMIN }));
  assert(!(result instanceof Response));
  return result.data;
}

routeTest("making, editing, previewing and sending an issue work end-to-end", async () => {
  const store = await getStore();
  const id = await nextMonth();
  const url = `${LIST}${id}`;

  await assertRejects(() => post(LIST, { action: "generate", month: "2099-01" }));
  const location = async () => {
    const res = await post(LIST, { action: "generate", month: id });
    assert(res instanceof Response);
    return res.headers.get("location");
  };
  assertEquals(await location(), `/admin/newsletters/${id}?created=1`);
  assertEquals(await location(), `/admin/newsletters/${id}?exists=1`);
  const list = await openList();
  assertEquals(list.issues.map((issue) => issue.month), [id]);
  assertEquals(list.subscribers.map((s) => s.email), ["everyone@example.com"]);

  await assertRejects(() =>
    draftRoute.handlers.GET(ctx(`${LIST}nope`, { headers: ADMIN }, { id: "nope" }))
  );
  const page = await openIssue(id);
  assertEquals(page.readers.map((reader) => reader.name), ["Everyone"]);
  assertEquals(page.problem, null);
  assertStringIncludes(page.emailHtml, "Hei Family,"); // the admin's own copy
  assertStringIncludes(page.emailHtml, "Nyhetsbrevperson");

  await post(url, { action: "save", subject: "Egen tittel", intro: "Hei!" }, id);
  assertEquals((await store.getNewsletterIssue(id))?.subject, "Egen tittel");

  // The preview action renders unsaved form values without persisting them.
  const previewed = await post(url, {
    action: "preview",
    subject: "x",
    title: "Utkast-tittel",
    intro: "Bare en test",
  }, id);
  assert(previewed instanceof Response);
  const previewHtml = await previewed.text();
  assertStringIncludes(previewHtml, "Utkast-tittel");
  assertStringIncludes(previewHtml, "Bare en test");
  assertEquals((await store.getNewsletterIssue(id))?.intro, "Hei!");

  await post(url, { action: "send" }, id);
  const sent = await store.getNewsletterIssue(id);
  assertEquals([sent?.status, sent?.recipientCount, sent?.sentBy], ["sent", 1, "Family admin"]);
  await assertRejects(() => post(url, { action: "save", subject: "x", intro: "y" }, id));
  // The record stays, from either page.
  await assertRejects(() => post(url, { action: "delete" }, id));
  await assertRejects(() => post(LIST, { action: "delete", id }));
  assertEquals((await store.getNewsletterIssue(id))?.status, "sent");
});

routeTest("the list says when this month has readers but no newsletter", async () => {
  const today = osloToday();
  assertEquals((await openList()).missing, false);
  await (await getStore()).upsertPerson({
    id: "nl-current",
    name: "Bursdagsbarn",
    born: `1990-${pad2(today.month)}-${pad2(Math.min(today.day, 28))}`,
    died: null,
    affiliation: "no",
    notes: "",
  });
  await subscribeViewer();
  const { missing, currentMonth } = await openList();
  assertEquals(missing, true);
  await post(LIST, { action: "generate", month: currentMonth });
  assertEquals((await openList()).missing, false);
});

routeTest("a draft can be deleted from the list, by an admin", async () => {
  const store = await getStore();
  const id = await nextMonth();
  await post(LIST, { action: "generate", month: id });
  await assertRejects(() => post(LIST, { action: "delete", id }, undefined, VIEWER));
  const deleted = await post(LIST, { action: "delete", id });
  assert(deleted instanceof Response);
  assertEquals(deleted.headers.get("location"), "/admin/newsletters/?deleted=1");
  assertEquals(await store.getNewsletterIssue(id), null);
  await assertRejects(() => post(LIST, { action: "delete", id }));
});

routeTest("an admin sees how much is on a reader's list, never what", async () => {
  const store = await getStore();
  const id = await nextMonth();
  await post(LIST, { action: "generate", month: id });
  // The test family has dates of its own in some months.
  const [{ dates: before }] = (await openIssue(id)).readers;
  await store.setGroups([
    ...await store.listGroups(),
    { key: "list-x", label: "Mine folk", color: "slate", kind: "personal", ownerId: "view-all" },
  ]);
  await store.upsertPerson({
    id: "venn",
    name: "Hemmelig Venn",
    born: `1990-${id.slice(5)}-20`,
    died: null,
    affiliation: "list-x",
    notes: "",
  });
  await post(`${LIST}${id}`, {
    action: "save",
    subject: "Hei",
    intro: "Hemmelig Venn og Nyhetsbrevperson",
  }, id);

  const seen = async () => {
    const page = await openIssue(id);
    const { intro: _, ...issue } = page.issue; // what the admin typed themselves
    const { emailHtml, ...rest } = page;
    // The preview repeats the typed text once; the list below it must not name them.
    assertEquals(emailHtml.split("Hemmelig Venn").length - 1, 1);
    const everything = JSON.stringify([{ ...rest, issue }, await openList()]);
    assert(!everything.includes("Hemmelig Venn") && !everything.includes("list-x"));
    return page;
  };
  assertEquals((await seen()).readers.map((reader) => reader.dates), [before + 1]);

  // Nor while the finished mails are stored.
  await store.updateNewsletterIssue(id, (issue) => ({
    ...issue,
    status: "sending",
    deliveries: [{
      viewerId: "view-all",
      name: "Everyone",
      email: "everyone@example.com",
      status: "failed",
    }],
  }));
  const message = {
    to: "",
    subject: "",
    text: "Hemmelig Venn",
    html: "Hemmelig Venn",
    headers: {},
  };
  await store.createNewsletterMail(id, "view-all", { groups: ["list-x"], message });
  assertEquals((await seen()).inProgress, false);
});

/** Nothing in the app makes these any more, so they go straight into the database. */
async function withOldDrafts(drafts: { id: string }[], fn: () => Promise<void>) {
  const path = await Deno.makeTempFile({ suffix: ".sqlite3" });
  await closeStoreForTests();
  Deno.env.set("KV_PATH", path);
  try {
    await populateTestStore(await getStore());
    const kv = await Deno.openKv(path);
    for (const draft of drafts) await kv.set(["newsletter_drafts", draft.id], draft);
    kv.close();
    await fn();
  } finally {
    await closeStoreForTests();
    Deno.env.set("KV_PATH", ":memory:");
    for (const file of [path, `${path}-shm`, `${path}-wal`]) {
      await Deno.remove(file).catch(() => {});
    }
  }
}

Deno.test("drafts from before there was one a month can be read, and nothing else", async () => {
  const old = {
    month: "2026-05",
    segment: "dk+no",
    subject: "Gammelt utkast",
    body: "Emil fyller 1 år",
    prompt: "",
    groups: ["dk", "no"],
    createdAt: "2026-04-28T00:00:00Z",
    updatedAt: "2026-04-28T00:00:00Z",
  };
  const drafts = [
    { ...old, id: "2026-05_dk+no", status: "draft" },
    { ...old, id: "old-sent", status: "sent", recipientCount: 2 },
  ];
  await withOldDrafts(drafts, async () => {
    assertEquals((await openList()).issues.map(({ id, status, old }) => [id, status, old]), [
      ["2026-05_dk+no", "draft", true],
      ["old-sent", "sent", true],
    ]);

    const encoded = "2026-05_dk%2Bno";
    const opened = await draftRoute.handlers.GET(
      ctx(`${LIST}${encoded}`, { headers: ADMIN }, { id: encoded }),
    );
    assert(!(opened instanceof Response) && "old" in opened.data);
    assertEquals(opened.data.old.subject, "Gammelt utkast");
    for (const action of ["save", "preview", "regenerate", "send", "resume", "send-test"]) {
      await assertRejects(() =>
        post(`${LIST}${encoded}`, { action, subject: "x", intro: "y" }, encoded)
      );
    }
    await assertRejects(() => post(LIST, { action: "delete", id: "old-sent" }));
    await post(`${LIST}${encoded}`, { action: "delete" }, encoded);
    assertEquals((await openList()).issues.map((issue) => issue.id), ["old-sent"]);
  });
});

routeTest("an admin can remove a subscriber from the newsletter", async () => {
  const store = await getStore();
  await subscribeViewer();
  const before = await adminNewslettersRoute.handlers.GET(
    ctx("http://localhost/admin/newsletters/", { headers: ADMIN }),
  );
  assert(!(before instanceof Response));
  assertEquals(before.data.subscribers.map((s) => s.email), ["everyone@example.com"]);
  const { id } = before.data.subscribers[0];

  await assertRejects(() =>
    adminNewslettersRoute.handlers.POST(
      ctx("http://localhost/admin/newsletters/", {
        method: "POST",
        body: form({ action: "unsubscribe", viewer: id }),
      }),
    )
  );
  const removed = await adminNewslettersRoute.handlers.POST(
    ctx("http://localhost/admin/newsletters/", {
      method: "POST",
      headers: ADMIN,
      body: form({ action: "unsubscribe", viewer: id }),
    }),
  );
  assert(removed instanceof Response);
  assertEquals(removed.headers.get("location"), "/admin/newsletters/?unsubscribed=1");
  assertEquals((await store.getViewer(id))?.newsletter, undefined);

  await assertRejects(() =>
    adminNewslettersRoute.handlers.POST(
      ctx("http://localhost/admin/newsletters/", {
        method: "POST",
        headers: ADMIN,
        body: form({ action: "unsubscribe", viewer: "nobody" }),
      }),
    )
  );
});
