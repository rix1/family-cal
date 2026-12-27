import {
  accessibleGroups,
  accessibleKeys,
  othersPrivateKeys,
  visibleGroups,
} from "../lib/access.ts";
import { closeStoreForTests, getStore } from "../lib/db.ts";
import { addEvent } from "../lib/family_events.ts";
import { buildFeed, feedOptionsForViewer } from "../lib/feed.ts";
import type { GroupInfo, Person, Viewer } from "../lib/model.ts";
import { addPerson, deletePerson, updatePerson } from "../lib/people.ts";
import { calendarViewData } from "../lib/view_data.ts";
import { assert, assertEquals, assertRejects } from "./asserts.ts";
import { addMember, member, memoryStore } from "./fixtures.ts";

Deno.env.set("KV_PATH", ":memory:");

const auditRoute = await import("../routes/admin/audit/index.tsx");
const adminPeopleRoute = await import("../routes/admin/people/index.tsx");
const inviteRoute = await import("../routes/invite/[token].tsx");
const peopleRoute = await import("../routes/api/people.ts");
const changesRoute = await import("../routes/api/changes.ts");
const eventsRoute = await import("../routes/api/events.ts");
const profileRoute = await import("../routes/profile/index.tsx");
const familyRoute = await import("../routes/profile/family.tsx");

const BRANCHES: GroupInfo[] = [
  { key: "no", label: "Norsk gren", color: "blue" },
  { key: "dk", label: "Dansk gren", color: "rose" },
];
const KARIS: GroupInfo = {
  key: "list-kari",
  label: "Karis folk",
  color: "teal",
  kind: "personal",
  ownerId: "kari",
  listed: false,
};
const GROUPS = [...BRANCHES, KARIS];
const SHARED = [...BRANCHES, { ...KARIS, listed: true }];

const KARI = member("kari", "Kari", { follow: ["no"] });
const ODD = member("odd", "Odd", { follow: ["no", "list-kari"] });
const ASTRID = member("astrid", "Astrid", { isAdmin: true });

const PEOPLE: Person[] = [
  { id: "emil", name: "Emil", born: "2015-05-13", died: null, affiliation: "no", notes: "" },
  { id: "ase", name: "Åse", born: "1980-03-02", died: null, affiliation: "dk", notes: "" },
  {
    id: "halvor",
    name: "Halvor",
    born: "1990-06-15",
    died: null,
    affiliation: "list-kari",
    notes: "",
  },
];

function keys(viewer: Viewer, groups: GroupInfo[]): string[] {
  return accessibleGroups(viewer, groups).map((group) => group.key);
}

Deno.test("accessibleGroups: branches you follow, your own list, and lists shared with you", () => {
  // Your own list is yours without following it.
  assertEquals(keys(KARI, GROUPS), ["no", "list-kari"]);
  // Someone else's only while it is shared, even if you once followed it.
  assertEquals(keys(ODD, GROUPS), ["no"]);
  assertEquals(keys(ODD, SHARED), ["no", "list-kari"]);
  // The whole family is every branch, never someone's list; admins are no exception.
  assertEquals(keys(ASTRID, SHARED), ["no", "dk"]);
  assertEquals(keys(ASTRID, [...GROUPS, { key: "se", label: "Ny", color: "gold" }]), [
    "no",
    "dk",
    "se",
  ]);
  assertEquals(keys(member("x", "X", { follow: [] }), GROUPS), []);

  const visible = (groups: GroupInfo[], viewer?: Viewer) =>
    visibleGroups(groups, viewer).map((group) => group.key);
  assertEquals(visible(GROUPS), ["no", "dk"]);
  assertEquals(visible(GROUPS, ODD), ["no", "dk"]);
  assertEquals(visible(GROUPS, KARI), ["no", "dk", "list-kari"]);
  assertEquals(visible(SHARED), ["no", "dk", "list-kari"]);

  assertEquals([...othersPrivateKeys(ASTRID, GROUPS)], ["list-kari"]);
  assertEquals([...othersPrivateKeys(KARI, GROUPS)], []);
  assertEquals([...othersPrivateKeys({ ...ODD, isAdmin: true }, SHARED)], []);
});

Deno.test("the calendar and the subscription show accessible groups only", async () => {
  const store = await memoryStore(PEOPLE, GROUPS, [KARI, ODD, ASTRID], [], [{
    id: "w",
    kind: "wedding",
    title: "Bryllupsdag",
    date: "2018-08-04",
    groups: ["dk"],
    notes: "",
  }]);
  const seen = async (viewer: Viewer) => {
    const { people, events, groups } = await calendarViewData(store, viewer);
    const feed = await buildFeed(store, feedOptionsForViewer(viewer, await store.listGroups()));
    for (const person of PEOPLE) {
      const included = people.some((candidate) => candidate.id === person.id);
      assertEquals(feed.includes(person.name), included, `${person.name} in both or neither`);
    }
    assertEquals(feed.includes("Bryllupsdag"), events.length > 0);
    return [people.map((person) => person.id).sort(), Object.keys(groups).sort()];
  };
  assertEquals(await seen(KARI), [["emil", "halvor"], ["dk", "list-kari", "no"]]);
  assertEquals(await seen(ODD), [["emil"], ["dk", "no"]]);
  assertEquals(await seen(ASTRID), [["ase", "emil"], ["dk", "no"]]);

  // Shared: whoever follows it sees it, everyone else only that it exists.
  await store.setGroups(SHARED);
  assertEquals(await seen(ODD), [["emil", "halvor"], ["dk", "list-kari", "no"]]);
  assertEquals(await seen(ASTRID), [["ase", "emil"], ["dk", "list-kari", "no"]]);
});

Deno.test("people are only changed by those with access to their group", async () => {
  const store = await memoryStore(PEOPLE, GROUPS, [KARI, ODD]);
  await assertRejects(() => addPerson(store, { name: "Ny", affiliation: "list-kari" }, ODD));
  await assertRejects(() => updatePerson(store, "halvor", { name: "X" }, ODD));
  await assertRejects(() => updatePerson(store, "emil", { affiliation: "list-kari" }, ODD));
  await assertRejects(() => updatePerson(store, "ase", { name: "X" }, ODD));
  assertEquals(await store.listPeople(), [...PEOPLE].sort((a, b) => a.id.localeCompare(b.id)));

  // The owner can, and fields left out stay as they were.
  const { record: changed } = await updatePerson(store, "halvor", { notes: "nabo" }, KARI);
  assertEquals(changed, { ...PEOPLE[2], notes: "nabo" });
  assertEquals(
    (await updatePerson(store, "halvor", { affiliation: "no" }, KARI)).record.affiliation,
    "no",
  );
});

Deno.test("in the admin area an admin edits every branch, but no private list", async () => {
  const store = await memoryStore(PEOPLE, GROUPS, [KARI, ASTRID]);
  const admin = { ...ASTRID, follow: [] };
  const scope = { anyBranch: true };
  await assertRejects(() => updatePerson(store, "emil", { notes: "x" }, admin));
  await updatePerson(store, "emil", { notes: "x" }, admin, scope);
  await assertRejects(() => updatePerson(store, "halvor", { notes: "x" }, admin, scope));
  await assertRejects(() => deletePerson(store, "halvor", admin, scope));
  await assertRejects(() =>
    updatePerson(store, "emil", { affiliation: "list-kari" }, admin, scope)
  );
  // Asking for it makes nobody an admin.
  await assertRejects(() => updatePerson(store, "ase", { notes: "x" }, ODD, scope));
  assertEquals((await store.getPerson("halvor"))?.notes, PEOPLE[2].notes);
});

Deno.test("events go to branches their author follows; admins may use any branch", async () => {
  const store = await memoryStore(PEOPLE, SHARED, [ODD]);
  const event = (group: string) => ({
    kind: "other",
    title: "Fest",
    date: "2020-01-02",
    groups: [group],
  });
  await addEvent(store, event("no"), ODD);
  await assertRejects(() => addEvent(store, event("dk"), ODD));
  await assertRejects(() => addEvent(store, event("dk"), ODD, { anyBranch: true }));
  const admin = { ...ODD, isAdmin: true };
  await addEvent(store, event("dk"), admin, { anyBranch: true });
  await assertRejects(() => addEvent(store, event("list-kari"), admin, { anyBranch: true }));
});

function ctx(path: string, init: RequestInit = {}, params: Record<string, string> = {}) {
  const req = new Request(`http://localhost${path}`, init);
  return { req, url: new URL(req.url), params, state: { locale: "nb" } } as never;
}

Deno.test("routes: signed out is refused, and private lists stay out of every page", async () => {
  try {
    const store = await getStore();
    await store.setGroups(GROUPS);
    for (const person of PEOPLE) await store.upsertPerson(person);
    for (const viewer of [KARI, ODD, ASTRID]) await addMember(store, viewer);
    const save = (method: string, body: unknown, cookie = "") => ({
      method,
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify(body),
    });

    for (const cookie of ["", "family_viewer=nobody", "family_admin=astrid"]) {
      for (
        const response of [
          await peopleRoute.handler.PUT(ctx("/api/people", save("PUT", {}, cookie))),
          await peopleRoute.handler.PATCH(ctx("/api/people", save("PATCH", {}, cookie))),
          await peopleRoute.handler.DELETE(ctx("/api/people", save("DELETE", {}, cookie))),
          await changesRoute.handler.POST(ctx("/api/changes", save("POST", {}, cookie))),
          await eventsRoute.handler.PATCH(ctx("/api/events", save("PATCH", {}, cookie))),
          await eventsRoute.handler.DELETE(ctx("/api/events", save("DELETE", {}, cookie))),
          await eventsRoute.handler.PUT(ctx("/api/events", save("PUT", {}, cookie))),
        ]
      ) {
        assertEquals(response.status, 401);
        assert((await response.json()).error);
      }
    }

    const denied = await peopleRoute.handler.PATCH(
      ctx(
        "/api/people",
        save("PATCH", { id: "halvor", person: { name: "X" } }, "family_viewer=odd"),
      ),
    );
    assertEquals(denied.status, 400);
    assertEquals((await store.getPerson("halvor"))?.name, "Halvor");

    // Filing someone under a branch you don't follow starts following it.
    const added = await peopleRoute.handler.PUT(
      ctx(
        "/api/people",
        save("PUT", { person: { name: "Ny", affiliation: "dk" } }, "family_viewer=odd"),
      ),
    );
    assertEquals((await added.json()).group.key, "dk");
    assert(accessibleKeys((await store.getViewer("odd"))!, GROUPS).has("dk"));

    await store.appendAudit({
      at: "2026-01-01T00:00:00Z",
      actor: "Kari",
      action: "create",
      targetId: "halvor",
      detail: "Halvor",
      groups: ["list-kari"],
    });
    await store.upsertInvite({
      token: "join",
      createdAt: "2026-06-08T10:00:00Z",
      expiresAt: "2099-06-15T10:00:00Z",
      isAdmin: false,
    });
    const admin = { headers: { cookie: "family_viewer=astrid" } };
    const pages = [
      await auditRoute.handlers.GET(ctx("/admin/audit/", admin)),
      await adminPeopleRoute.handlers.GET(ctx("/admin/people/", admin)),
      await profileRoute.handlers.GET(ctx("/profile/", admin)),
      await familyRoute.handlers.GET(ctx("/profile/family", admin)),
      await inviteRoute.handlers.GET(ctx("/invite/join", {}, { token: "join" })),
    ];
    for (const page of pages) {
      assert(!(page instanceof Response));
      const data = JSON.stringify(page.data);
      assert(!data.includes("Halvor") && !data.includes("Karis folk"), data);
    }
  } finally {
    await closeStoreForTests();
  }
});
