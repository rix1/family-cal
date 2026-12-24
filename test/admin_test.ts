/** What admins do with members and branches, through the pages as the server sends them. */

import { closeStoreForTests, getStore } from "../lib/db.ts";
import { findSignInLink, requestLogin } from "../lib/login.ts";
import { removeAccess, restoreAccess, setAdminRole, setFollow } from "../lib/members.ts";
import type { GroupInfo } from "../lib/model.ts";
import type { Store } from "../lib/store.ts";
import { sessionViewer } from "../lib/viewer_auth.ts";
import { assert, assertEquals, assertRejects, assertStringIncludes } from "./asserts.ts";
import {
  addMember,
  member,
  memoryStore,
  populateTestStore,
  TEST_GROUPS,
  withCookie,
} from "./fixtures.ts";
import { locationOf, visit } from "./visit.ts";

Deno.env.set("KV_PATH", ":memory:");
// Mail is written to the console.
Deno.env.delete("RESEND_API_KEY");

const routes = {
  overview: await import("../routes/admin/index.tsx"),
  audit: await import("../routes/admin/audit/index.tsx"),
  events: await import("../routes/admin/events/index.tsx"),
  people: await import("../routes/admin/people/index.tsx"),
  branches: await import("../routes/admin/groups/index.tsx"),
  newBranch: await import("../routes/admin/groups/new.tsx"),
  branch: await import("../routes/admin/groups/edit.tsx"),
  members: await import("../routes/admin/viewers/index.tsx"),
  newMember: await import("../routes/admin/viewers/new.tsx"),
  member: await import("../routes/admin/viewers/[id].tsx"),
};
const cookie = "family_viewer=admin";

function adminTest(name: string, fn: () => Promise<void>) {
  Deno.test(name, async () => {
    try {
      await populateTestStore(await getStore());
      await fn();
    } finally {
      await closeStoreForTests();
    }
  });
}

/** Press a button on one member's page. */
function act(id: string, action: string, fields: [string, string][] = []) {
  return visit(routes.member, `/admin/viewers/${id}`, {
    cookie,
    form: [["action", action], ...fields],
  });
}

const signedIn = async (id: string) =>
  (await sessionViewer(withCookie(`family_viewer=${id}`), await getStore()))?.id ?? null;

// --- Members ---

adminTest("a changed address has to be confirmed, and cuts off links to the old one", async () => {
  const store = await getStore();
  const sent: string[] = [];
  await requestLogin(store, "dk@example.com", {
    baseUrl: "http://localhost",
    sender: { send: (mail) => Promise.resolve(void sent.push(mail.text)) },
  });
  const token = sent[0].match(/\/auth\/login\/(\S+)/)![1];
  assert(await findSignInLink(store, token));

  const same = await act("view-dk", "save", [["name", "Åse"], ["email", " DK@example.com "]]);
  assertEquals(locationOf(same), "/admin/viewers/view-dk?done=saved");
  assert((await store.getViewer("view-dk"))?.emailVerifiedAt, "the same address stays confirmed");

  const changed = await act("view-dk", "save", [["name", "Åse"], ["email", "ase@example.com"]]);
  assertEquals(locationOf(changed), "/admin/viewers/view-dk?done=mailed");
  const after = (await store.getViewer("view-dk"))!;
  assertEquals(
    [after.name, after.email, after.emailVerifiedAt],
    ["Åse", "ase@example.com", undefined],
  );
  assertEquals([after.follow, after.feedToken], [["dk"], "feed-view-dk"]);
  assertEquals(await signedIn("view-dk"), "view-dk");
  const verify = (await store.listSignInLinks()).filter((link) => link.kind === "verify");
  assertEquals(verify.map((link) => link.email), ["ase@example.com"]);
  assertEquals(await findSignInLink(store, token), null);

  assertEquals(
    (await store.listAudit()).slice(0, 3).map((entry) => [entry.actor, entry.action, entry.detail]),
    [
      ["Family admin", "verify_request", "Confirmation link sent to ase@example.com"],
      ["Family admin", "update_viewer", "Changed the email address of Åse"],
      ["Family admin", "update_viewer", "Changed the name of Åse"],
    ],
  );

  // Without an address there is nothing to confirm.
  const none = await act("view-dk", "save", [["name", "Åse"], ["email", ""]]);
  assertEquals(locationOf(none), "/admin/viewers/view-dk?done=saved");
  assert(!("email" in (await store.getViewer("view-dk"))!));
});

adminTest("mistakes are shown by the field, with what was typed", async () => {
  const memberPages = [
    { module: routes.member, path: "/admin/viewers/view-dk" },
    { module: routes.newMember, path: "/admin/viewers/new" },
  ];
  for (const { module, path } of memberPages) {
    const post = async (name: string, email: string) => {
      const form: [string, string][] = [["action", "save"], ["name", name], ["email", email]];
      const response = await visit(module, path, { cookie, form });
      assertEquals(response.status, 400);
      return await response.text();
    };
    const badEmail = await post("Kari", "kari@@example");
    assertStringIncludes(badEmail, 'value="kari@@example"');
    assertStringIncludes(badEmail, 'value="Kari"');
    assertStringIncludes(badEmail, 'id="field-email-error"');
    const noName = await post(" ", "kari@example.com");
    assertStringIncludes(noName, 'id="field-name-error"');
    assertStringIncludes(noName, 'value="kari@example.com"');
  }
  const store = await getStore();
  assertEquals((await store.listViewers()).length, 3);

  const branchPages = [
    { module: routes.newBranch, path: "/admin/groups/new" },
    { module: routes.branch, path: "/admin/groups/edit?branch=dk" },
  ];
  for (const { module, path } of branchPages) {
    const taken = await visit(module, path, {
      cookie,
      form: [
        ["action", "save"],
        ["label", "family"],
        ["description", "Fra Hamar"],
        ["color", "teal"],
      ],
    });
    assertEquals(taken.status, 400);
    const html = await taken.text();
    assertStringIncludes(html, 'id="field-label-error"');
    assertStringIncludes(html, "There is already a branch called");
    assertStringIncludes(html, 'value="Fra Hamar"');
    const chosen = [...html.matchAll(/<input[^>]*type="radio"[^>]*>/g)]
      .map(([radio]) => radio).filter((radio) => /\schecked/.test(radio));
    assertEquals(chosen.length, 1);
    assertStringIncludes(chosen[0], 'value="teal"');
  }
  assertEquals(await store.listGroups(), TEST_GROUPS);
});

adminTest("each action does what it says, with the admin on record", async () => {
  const store = await getStore();
  const link = await act("view-dk", "link");
  assertStringIncludes(await link.text(), "/view/");

  await act("view-dk", "calendar");
  const { feedToken } = (await store.getViewer("view-dk"))!;
  assert(feedToken !== "feed-view-dk");
  assertEquals(await signedIn("view-dk"), "view-dk");

  await act("view-dk", "sign-out");
  assertEquals(await signedIn("view-dk"), null);

  await act("view-dk", "remove");
  assert((await store.getViewer("view-dk"))?.expiredAt);
  const without = await act("view-dk", "link");
  assertEquals(without.status, 400);
  assertStringIncludes(await without.text(), "Give it back first");

  assertEquals(locationOf(await act("view-dk", "restore")), "/admin/viewers/view-dk?done=restored");
  const back = (await store.getViewer("view-dk"))!;
  assertEquals([back.expiredAt, back.feedToken, back.follow], [undefined, feedToken, ["dk"]]);
  assertEquals(await signedIn("view-dk"), null, "earlier devices stay signed out");

  await act("view-dk", "admin");
  assertEquals((await store.getViewer("view-dk"))?.isAdmin, true);
  await act("view-dk", "member");
  assertEquals((await store.getViewer("view-dk"))?.isAdmin, false);

  const audit = (await store.listAudit()).reverse();
  assertEquals([...new Set(audit.map((entry) => entry.actor))], ["Family admin"]);
  assertEquals(audit.map((entry) => entry.action), [
    "personal_link",
    "feed_replace",
    "logout_everywhere",
    "expire_viewer",
    "restore_viewer",
    "viewer_role",
    "viewer_role",
  ]);
});

adminTest("an admin can't take away their own role or access", async () => {
  const store = await getStore();
  const before = await store.getViewer("admin");
  for (const action of ["member", "remove", "sign-out"]) {
    const answer = await act("admin", action);
    assertEquals(answer.status, 400);
    assertStringIncludes(await answer.text(), 'role="alert"');
  }
  assertEquals(await store.getViewer("admin"), before);
});

Deno.test("there is always an administrator, also when several act at once", async () => {
  const admins = ["astrid", "odd", "kari"].map((id) => member(id, id, { isAdmin: true }));
  const [astrid, odd, kari] = admins;
  const rounds = [
    (store: Store) => [
      setAdminRole(store, "odd", false, astrid),
      setAdminRole(store, "kari", false, odd),
      setAdminRole(store, "astrid", false, kari),
    ],
    (store: Store) => [
      removeAccess(store, "odd", astrid),
      setAdminRole(store, "astrid", false, odd),
      removeAccess(store, "astrid", kari),
      removeAccess(store, "kari", odd),
    ],
  ];
  for (const act of rounds) {
    for (let i = 0; i < 10; i++) {
      const store = await memoryStore([], [], admins);
      await Promise.allSettled(act(store));
      const left = (await store.listViewers()).filter((one) => one.isAdmin && !one.expiredAt);
      assert(left.length >= 1);
      store.close();
    }
  }

  // Someone who has just lost the role can't act on it.
  const store = await memoryStore([], [], [astrid, odd]);
  await setAdminRole(store, "odd", false, astrid);
  await assertRejects(() => setAdminRole(store, "astrid", false, odd));
  await assertRejects(() => restoreAccess(store, "astrid", odd));
  store.close();
});

// --- What stays private ---

adminTest("private lists show up nowhere in the admin area, not even by name", async () => {
  const store = await getStore();
  const list = (id: string, label: string, listed: boolean): GroupInfo => ({
    key: `list-${id}`,
    label,
    color: "personal",
    kind: "personal",
    ownerId: id,
    listed,
  });
  await addMember(store, member("kari", "Kari", { follow: ["dk"] }));
  await addMember(store, member("odd", "Odd"));
  await store.setGroups([
    ...TEST_GROUPS,
    list("kari", "Hemmelig liste", false),
    list("odd", "Turvenner", true),
  ]);
  const base = { born: null, died: null, notes: "" };
  await store.upsertPerson({ ...base, id: "x", name: "Hemmelig venn", affiliation: "list-kari" });
  for (const groups of [["list-kari"], ["dk", "list-kari"]]) {
    await store.appendAudit({
      at: new Date().toISOString(),
      actor: "Kari",
      action: "update",
      targetId: "x",
      detail: "Hemmelig venn",
      groups,
    });
  }
  await setFollow(store, (await store.getViewer("kari"))!, ["dk", "list-kari", "list-odd"]);
  assertEquals((await store.listAudit())[0].detail, "Following: Danish family, 2 personal lists");

  const pages = [
    { module: routes.overview, path: "/admin/" },
    { module: routes.audit, path: "/admin/audit/" },
    { module: routes.events, path: "/admin/events/" },
    { module: routes.people, path: "/admin/people/" },
    { module: routes.branches, path: "/admin/groups/" },
    { module: routes.members, path: "/admin/viewers/" },
    { module: routes.newMember, path: "/admin/viewers/new" },
    { module: routes.member, path: "/admin/viewers/kari" },
  ];
  for (const { module, path } of pages) {
    const response = await visit(module, path, { cookie });
    assertEquals(response.status, 200, path);
    const html = await response.text();
    assert(!/hemmelig|list-kari/i.test(html), path);
    const text = html.replace(/<(script|style)[\s\S]*?<\/\1>|<[^>]*>/g, " ");
    assertEquals(text.match(/\b(viewers?|groups?)\b/gi), null, path);
  }
  const branches = await (await visit(routes.branches, "/admin/groups/", { cookie })).text();
  assertStringIncludes(branches, "Turvenner");
  const direct = await visit(routes.branch, "/admin/groups/edit?branch=list-kari", { cookie });
  assertEquals(direct.status, 404);

  // Neither is how many there are.
  const overview = await (await visit(routes.overview, "/admin/", { cookie })).text();
  assert(/branches<\/p><p[^>]*>2</.test(overview));
});

adminTest("an admin gives a new member the whole family and a shared list", async () => {
  const store = await getStore();
  await store.setGroups([...TEST_GROUPS, {
    key: "list-odd",
    label: "Turvenner",
    color: "slate",
    kind: "personal",
    ownerId: "odd",
    listed: true,
  }]);
  const added = await visit(routes.newMember, "/admin/viewers/new", {
    cookie,
    // The branches are sent along from under the choice.
    form: [["name", "Solveig"], ["family", "all"], ["groups", "dk"], ["lists", "list-odd"]],
  });
  assertEquals(added.status, 303);
  const { id, follow, followLists } = (await store.listViewers())
    .find(({ name }) => name === "Solveig")!;
  assertEquals([follow, followLists], ["all", ["list-odd"]]);
  const page = await (await visit(routes.member, `/admin/viewers/${id}`, { cookie })).text();
  assertStringIncludes(page, "Follows: The whole family, Turvenner");
  const all = await (await visit(routes.members, "/admin/viewers/", { cookie })).text();
  assertStringIncludes(all, "the whole family, Turvenner");
});

// --- Branches ---

adminTest("a branch is merged and deleted from its own page", async () => {
  const store = await getStore();
  const post = (key: string, form: [string, string][]) =>
    visit(routes.branch, `/admin/groups/edit?branch=${key}`, { cookie, form });

  const refused = await post("dk", [["action", "delete"]]);
  assertEquals(refused.status, 400);
  assertStringIncludes(await refused.text(), "Merge it into another");
  assertEquals((await post("dk", [["action", "merge"], ["into", ""]])).status, 400);

  // Interrupted halfway: the page offers to finish it.
  await store.updateGroups((groups) =>
    groups.map((group) => group.key === "dk" ? { ...group, closing: { into: "no" } } : group)
  );
  const interrupted = await visit(routes.branch, "/admin/groups/edit?branch=dk", { cookie });
  assertStringIncludes(await interrupted.text(), "Finish merging");
  const merged = await post("dk", [["action", "merge"], ["into", "no"]]);
  assertEquals(locationOf(merged), "/admin/groups/?done=merged");
  assertEquals((await store.listGroups()).map((group) => group.key), ["no"]);
  assertEquals((await store.getViewer("view-dk"))?.follow, ["no"]);

  const last = await visit(routes.branch, "/admin/groups/edit?branch=no", { cookie });
  assertStringIncludes(await last.text(), "This is the only branch");
});
