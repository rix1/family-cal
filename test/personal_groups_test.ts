import { accessibleKeys } from "../lib/access.ts";
import { closeStoreForTests, getStore } from "../lib/db.ts";
import { NEW_BRANCH_PREFIX, PERSONAL_AFFILIATION, saveUnder } from "../lib/groups.ts";
import { undoChange } from "../lib/history.ts";
import { isPersonalGroup, type Viewer } from "../lib/model.ts";
import { addPerson } from "../lib/people.ts";
import { calendarViewData } from "../lib/view_data.ts";
import { assert, assertEquals, assertStringIncludes } from "./asserts.ts";
import { memoryStore, populateTestStore, TEST_GROUPS, TEST_VIEWERS } from "./fixtures.ts";

Deno.env.set("KV_PATH", ":memory:");

const peopleRoute = await import("../routes/api/people.ts");
const eventsRoute = await import("../routes/api/events.ts");
const inviteRoute = await import("../routes/invite/[token].tsx");
const profileRoute = await import("../routes/profile/family.tsx");

function ctx(
  url: string,
  init: RequestInit = {},
  params: Record<string, string> = {},
) {
  const req = new Request(url, init);
  return { req, url: new URL(req.url), params, state: { locale: "nb" } } as never;
}

function routeTest(name: string, fn: () => void | Promise<void>) {
  Deno.test(name, async () => {
    try {
      await populateTestStore(await getStore());
      await fn();
    } finally {
      await closeStoreForTests();
    }
  });
}

/** Save a person as the signed-in member `id`. */
function putPerson(id: string, person: Record<string, unknown>) {
  return peopleRoute.handler.PUT(
    ctx(
      "http://localhost/api/people",
      {
        method: "PUT",
        headers: { cookie: `family_viewer=${id}`, "content-type": "application/json" },
        body: JSON.stringify({ person }),
      },
    ),
  );
}

routeTest("first save into 'my people' creates the unlisted list", async () => {
  const store = await getStore();
  const res = await putPerson("view-dk", {
    name: "Jonas",
    born: "1990-04-01",
    affiliation: PERSONAL_AFFILIATION,
  });
  assertEquals(res.status, 200);
  const body = await res.json();

  // The response describes the created group so the client can register it.
  assert(body.group, "response should carry the new group");
  assertEquals(body.group.kind, "personal");
  assertEquals(body.person.affiliation, body.group.key);

  const group = (await store.listGroups()).find((g) => g.key === body.group.key);
  assert(group && isPersonalGroup(group));
  assertEquals(group.ownerId, "view-dk");
  assertEquals(group.listed, false);
  assertStringIncludes(group.label, "folk");

  // Their own list is always theirs to see, without following it.
  const viewer = (await store.getViewer("view-dk"))!;
  assertEquals(viewer.follow, ["dk"]);
  assert(accessibleKeys(viewer, await store.listGroups()).has(group.key));

  // Second save reuses the list (no new group in the response).
  const again = await putPerson("view-dk", {
    name: "Mia",
    born: "1991-05-02",
    affiliation: group.key,
  });
  assertEquals(again.status, 200);
  assertEquals((await again.json()).group, undefined);
  assertEquals(
    (await store.listGroups()).filter(isPersonalGroup).length,
    1,
  );
});

routeTest("a typed new branch is created once and matched case-insensitively", async () => {
  const store = await getStore();
  const res = await putPerson("view-dk", {
    name: "Onkel Hans",
    born: "1955-02-03",
    affiliation: `${NEW_BRANCH_PREFIX}Mormors side`,
  });
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(body.group.kind, undefined); // a branch, not a personal list
  const { key } = body.group;
  assert(key.startsWith("mormors-side-"));

  const branch = (await store.listGroups()).find((g) => g.key === key);
  assert(branch && !isPersonalGroup(branch));
  assert((await store.getViewer("view-dk"))!.follow.includes(key));

  // Same label typed again (different case) resolves to the existing branch.
  const again = await putPerson("view-dk", {
    name: "Tante Grete",
    born: "1958-06-07",
    affiliation: `${NEW_BRANCH_PREFIX}mormors SIDE`,
  });
  assertEquals((await again.json()).person.affiliation, key);
  assertEquals(
    (await store.listGroups()).filter((g) => g.label === "Mormors side").length,
    1,
  );

  // An existing branch label offered as "new" also reuses the branch.
  const existing = TEST_GROUPS[0];
  const reuse = await putPerson("view-dk", {
    name: "Ny slektning",
    born: "1999-09-09",
    affiliation: `${NEW_BRANCH_PREFIX}${existing.label}`,
  });
  assertEquals((await reuse.json()).person.affiliation, existing.key);
});

routeTest("branch names with æ, ø and å stay apart, and existing keys never change", async () => {
  const store = await getStore();
  // Keys made before Norwegian letters were spelled out.
  await store.setGroups([
    { key: "b", label: "Bø", color: "blue" },
    { key: "s-rlandet", label: "Sørlandet", color: "rose" },
  ]);
  const branchFor = async (label: string) => {
    const res = await putPerson("view-dk", {
      name: "Astrid",
      affiliation: `${NEW_BRANCH_PREFIX}${label}`,
    });
    return (await res.json()).person.affiliation;
  };

  assertEquals(await branchFor("bø"), "b");
  assertEquals(await branchFor("SØRLANDET"), "s-rlandet");
  const baa = await branchFor("Bå");
  // "B" would slug to the key "Bø" already has; it is a different branch.
  const b = await branchFor("B");
  assertEquals((await store.listGroups()).map((g) => `${g.key}:${g.label}`), [
    "b:Bø",
    "s-rlandet:Sørlandet",
    `${baa}:Bå`,
    `${b}:B`,
  ]);
});

routeTest("events cannot target personal lists", async () => {
  await (await putPerson("view-dk", {
    name: "Jonas",
    born: "1990-04-01",
    affiliation: PERSONAL_AFFILIATION,
  })).json();
  const store = await getStore();
  const list = (await store.listGroups()).find(isPersonalGroup)!;

  const res = await eventsRoute.handler.PUT(
    ctx(
      "http://localhost/api/events",
      {
        method: "PUT",
        headers: { cookie: "family_viewer=view-dk", "content-type": "application/json" },
        body: JSON.stringify({
          event: { kind: "other", title: "Venne-middag", date: "2015-06-15", groups: [list.key] },
        }),
      },
    ),
  );
  assertEquals(res.status, 400);
});

routeTest("unlisted lists stay invisible: invite, others' calendars, follows", async () => {
  await (await putPerson("view-dk", {
    name: "Jonas",
    born: "1990-04-01",
    affiliation: PERSONAL_AFFILIATION,
  })).json();
  const store = await getStore();
  const list = (await store.listGroups()).find(isPersonalGroup)!;

  // Joining takes no answer about whom to follow, so nobody can sneak it in.
  await store.upsertInvite({
    token: "join",
    createdAt: "2026-06-08T10:00:00Z",
    expiresAt: "2099-06-15T10:00:00Z",
    isAdmin: false,
  });
  const signup = new FormData();
  signup.set("name", "Odd Berg");
  signup.append("groups", list.key);
  signup.append("lists", list.key);
  await inviteRoute.handlers.POST(
    ctx("http://localhost/invite/join", { method: "POST", body: signup }, { token: "join" }),
  );
  const joined = (await store.listViewers()).find(({ name }) => name === "Odd Berg")!;
  assertEquals([joined.follow, joined.followLists], ["all", undefined]);
  assert(!(list.key in (await calendarViewData(store, joined)).groups));

  // Another viewer's calendar payload never names the list.
  const other = await calendarViewData(store, (await store.getViewer("view-all"))!);
  assert(!(list.key in other.groups));
  // The owner's does.
  const own = await calendarViewData(store, (await store.getViewer("view-dk"))!);
  assert(list.key in own.groups);
  assertEquals(own.groups[list.key].kind, "personal");

  // Someone else cannot follow the unlisted key from their profile.
  const form = new FormData();
  form.set("action", "groups");
  form.append("groups", list.key);
  let rejected = false;
  try {
    await profileRoute.handlers.POST(
      ctx("http://localhost/profile/family", {
        method: "POST",
        headers: { cookie: "family_viewer=view-all" },
        body: form,
      }),
    );
  } catch {
    rejected = true;
  }
  assert(rejected, "following an unlisted list should be rejected");
});

routeTest("sharing a list makes it followable; unsharing hides it again", async () => {
  await (await putPerson("view-dk", {
    name: "Jonas",
    born: "1990-04-01",
    affiliation: PERSONAL_AFFILIATION,
  })).json();
  const store = await getStore();
  const list = (await store.listGroups()).find(isPersonalGroup)!;

  // Owner flips the share toggle on their profile.
  const share = new FormData();
  share.set("action", "share-list");
  const shared = await profileRoute.handlers.POST(
    ctx("http://localhost/profile/family", {
      method: "POST",
      headers: { cookie: "family_viewer=view-dk" },
      body: share,
    }),
  );
  assertEquals(shared.status, 303);
  assertEquals(shared.headers.get("location"), "/profile/family?saved=shared");
  assert((await store.listGroups()).find((g) => g.key === list.key)!.listed);

  // Now the partner can follow it, and their calendar names it.
  const follow = new FormData();
  follow.set("action", "groups");
  follow.append("groups", "no");
  follow.append("groups", list.key);
  const followed = await profileRoute.handlers.POST(
    ctx("http://localhost/profile/family", {
      method: "POST",
      headers: { cookie: "family_viewer=view-all" },
      body: follow,
    }),
  );
  assertEquals(followed.status, 303);
  assert((await store.getViewer("view-all"))!.follow.includes(list.key));

  // Unshare puts it back to private.
  const unshare = new FormData();
  unshare.set("action", "unshare-list");
  await profileRoute.handlers.POST(
    ctx("http://localhost/profile/family", {
      method: "POST",
      headers: { cookie: "family_viewer=view-dk" },
      body: unshare,
    }),
  );
  assertEquals(
    (await store.listGroups()).find((g) => g.key === list.key)!.listed,
    false,
  );
});

Deno.test("branches created at the same time are all kept, and the same one only once", async () => {
  const store = await memoryStore([], TEST_GROUPS, TEST_VIEWERS);
  const [everyone, danish] = TEST_VIEWERS;
  const add = (viewer: Viewer, affiliation: string) =>
    saveUnder(
      store,
      viewer,
      affiliation,
      {},
      ({ key, viewer, newGroup }) =>
        addPerson(store, { name: "Ny", affiliation: key }, viewer, { newGroup }),
    );
  await Promise.all([
    add(everyone, `${NEW_BRANCH_PREFIX}Bestemors side`),
    add(danish, `${NEW_BRANCH_PREFIX}Svensk gren`),
    add(everyone, `${NEW_BRANCH_PREFIX}Svensk gren`),
    add(danish, PERSONAL_AFFILIATION),
    add(danish, PERSONAL_AFFILIATION),
  ]);

  const labels = (await store.listGroups()).map(({ label }) => label).sort();
  assertEquals(labels, [
    "Bestemors side",
    "Danish family",
    "Danishs folk",
    "Family",
    "Svensk gren",
  ]);
  // Following is a read-then-write too: neither new branch was lost.
  // Following the whole family already covers the new branches; a list of
  // branches gets the ones its member had a hand in.
  const keyOf = async (label: string) =>
    (await store.listGroups()).find((group) => group.label === label)!.key;
  const [grandmother, swedish] = [await keyOf("Bestemors side"), await keyOf("Svensk gren")];
  await Promise.all([
    add(danish, grandmother),
    add(danish, swedish),
    add(everyone, swedish),
  ]);
  assertEquals((await store.getViewer(everyone.id))?.follow, "all");
  assertEquals((await store.getViewer(danish.id))?.follow, [grandmother, "dk", swedish]);
});

/** Change a person as the signed-in member `id`. */
function patchPerson(id: string, body: Record<string, unknown>, query = "") {
  return peopleRoute.handler.PATCH(
    ctx(`http://localhost/api/people${query}`, {
      method: "PATCH",
      headers: { cookie: `family_viewer=${id}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

routeTest("a save that is refused leaves no branch, list or follow behind", async () => {
  const store = await getStore();
  const everything = async () => ({
    groups: await store.listGroups(),
    viewers: await store.listViewers(),
    audit: await store.listAudit(),
    people: await store.listPeople(),
  });
  const before = await everything();
  const newBranch = `${NEW_BRANCH_PREFIX}Mormors side`;
  for (const affiliation of [newBranch, PERSONAL_AFFILIATION, "no"]) {
    const added = await putPerson("view-dk", { name: "Åse", born: "1990-02-31", affiliation });
    assertEquals(added.status, 400);
    const changed = await patchPerson("view-dk", {
      id: "mette",
      person: { name: "", affiliation },
    });
    assertEquals(changed.status, 400);
  }
  const missing = await patchPerson("view-dk", { id: "x", person: { affiliation: newBranch } });
  assertEquals(missing.status, 400);
  const event = await eventsRoute.handler.PUT(
    ctx("http://localhost/api/events", {
      method: "PUT",
      headers: { cookie: "family_viewer=view-dk", "content-type": "application/json" },
      body: JSON.stringify({ event: { kind: "other", title: "", groups: ["no"] } }),
    }),
  );
  assertEquals(event.status, 400);
  assertEquals(await everything(), before);

  // The same save without the mistake makes the branch, and follows it.
  const { group } = await (await putPerson("view-dk", {
    name: "Åse",
    affiliation: newBranch,
  })).json();
  assertEquals(group.label, "Mormors side");
  assertEquals((await store.getViewer("view-dk"))!.follow, ["dk", group.key]);
});

routeTest("only whoever added someone can take them out of the family's sight", async () => {
  const store = await getStore();
  const list = (ownerId: string, listed = false) => ({
    key: `list-${ownerId}`,
    label: `Lista til ${ownerId}`,
    color: "slate",
    kind: "personal" as const,
    ownerId,
    listed,
  });
  await store.setGroups([...TEST_GROUPS, list("view-all"), list("admin")]);
  const { person: ase } = await (await putPerson("view-all", {
    name: "Åse",
    affiliation: "no",
  })).json();
  const move = (viewer: string, id: string, affiliation: string, query = "") =>
    patchPerson(viewer, { id, person: { affiliation } }, query);
  const affiliationOf = async (id: string) => (await store.getPerson(id))?.affiliation;

  // Someone else, someone without a list yet, and an admin in either place.
  await store.updateViewer("view-dk", (viewer) => ({ ...viewer, follow: "all" }));
  for (
    const refused of [
      await move("view-dk", ase.id, PERSONAL_AFFILIATION),
      await move("admin", ase.id, "list-admin"),
      await move("admin", ase.id, "list-admin", "?any-branch"),
      // Nobody knows who added those from before there was a history.
      await move("view-all", "solveig", "list-view-all"),
    ]
  ) {
    assertEquals(refused.status, 400);
    assertStringIncludes(await refused.text(), "Bare den som la til");
  }
  assertEquals(await affiliationOf(ase.id), "no");
  assertEquals(await affiliationOf("solveig"), "no");
  assertEquals((await store.listGroups()).length, 4);

  // The page offers it to the one who may.
  const offered = async (id: string) =>
    (await calendarViewData(store, (await store.getViewer(id))!)).people
      .filter((person) => person.addedByMe).map(({ name }) => name);
  assertEquals(await offered("view-all"), ["Åse"]);
  assertEquals(await offered("admin"), []);

  // Another branch is no different from before, and doesn't change who added her.
  assertEquals((await move("view-dk", ase.id, "dk")).status, 200);
  const moved = await move("view-all", ase.id, "list-view-all");
  assertEquals(moved.status, 200);
  assertEquals(await affiliationOf(ase.id), "list-view-all");

  // Undoing it, and moving from a list to a branch, are open as ever.
  const viewer = (await store.getViewer("view-all"))!;
  const { change } = await moved.json();
  await undoChange(store, { kind: "person", id: ase.id, number: change }, viewer);
  assertEquals(await affiliationOf(ase.id), "dk");
  assertEquals((await move("view-all", ase.id, "list-view-all")).status, 200);
  assertEquals((await move("view-all", ase.id, "no")).status, 200);
});
