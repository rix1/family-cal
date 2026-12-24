import {
  type BranchInput,
  createBranch,
  deleteBranch,
  mergeBranch,
  updateBranch,
} from "../lib/branches.ts";
import { addEvent, deleteEvent } from "../lib/family_events.ts";
import { NEW_BRANCH_PREFIX, saveUnder } from "../lib/groups.ts";
import { deletedPeople, erasePerson, recentChanges, undoChange } from "../lib/history.ts";
import { createMember, joinThroughInvite, setFollow } from "../lib/members.ts";
import type { FamilyEvent, GroupInfo, Person } from "../lib/model.ts";
import { addPerson, deletePerson, updatePerson } from "../lib/people.ts";
import type { Store } from "../lib/store.ts";
import { assert, assertEquals, assertRejects, assertStringIncludes } from "./asserts.ts";
import { member, memoryStore } from "./fixtures.ts";

const BRANCHES: GroupInfo[] = [
  { key: "berg", label: "Berg", color: "blue", description: "Fra Hamar" },
  { key: "Dahl", label: "Dahl", color: "rose" },
  { key: "lie", label: "Lie", color: "teal" },
];
const LIST: GroupInfo = {
  key: "list-1",
  label: "Karis folk",
  color: "personal",
  kind: "personal",
  ownerId: "kari",
};
const ASE = member("ase", "Åse", { isAdmin: true });
const ODD = member("odd", "Odd", { isAdmin: true });
const KARI = member("kari", "Kari", { follow: ["berg", "list-1"] });
const EMIL = member("emil", "Emil", { follow: ["berg", "lie"] });

function person(id: string, affiliation: string, fields: Partial<Person> = {}): Person {
  return { id, name: id, born: null, died: null, affiliation, notes: "", ...fields };
}

function event(id: string, groups: string[]): FamilyEvent {
  return { id, kind: "wedding", title: id, date: "2018-08-04", groups, notes: "" };
}

/** Partners in different branches, and a person and an event that were deleted. */
async function setup(): Promise<Store> {
  const store = await memoryStore(
    [
      person("astrid", "berg", { partners: ["halvor"], phone: "+4791234567" }),
      person("halvor", "Dahl", { partners: ["astrid"] }),
      person("nabo", "list-1"),
      person("tor", "berg"),
    ],
    [...BRANCHES, LIST],
    [ASE, ODD, KARI, EMIL],
    [],
    [
      event("one", ["berg"]),
      event("both", ["berg", "Dahl"]),
      event("other", ["lie"]),
      event("gone", ["berg"]),
    ],
  );
  await updatePerson(store, "astrid", { notes: "a" }, ASE);
  await deletePerson(store, "tor", ASE);
  await deleteEvent(store, "gone", ASE);
  return store;
}

const input = (label: string, fields: Partial<BranchInput> = {}): BranchInput => ({
  label,
  description: "",
  color: "",
  ...fields,
});
const keysOf = async (store: Store) => (await store.listGroups()).map((group) => group.key);

/** Every group that a person or an event is in, now or in an earlier version. */
async function filedUnder(store: Store): Promise<Set<string>> {
  const records = [
    ...await store.listPeople(),
    ...await store.listEvents(),
    ...(await store.listChanges()).flatMap(({ before, after }) => [before, after]),
  ];
  return new Set(
    records.flatMap((record) =>
      !record ? [] : "affiliation" in record ? [record.affiliation] : record.groups
    ),
  );
}

async function refusal(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("Expected it to be refused");
}

/** The merge of "berg" into "Dahl", done and complete. */
async function assertMerged(store: Store) {
  assertEquals(await keysOf(store), ["Dahl", "lie", "list-1"]);
  assert((await store.listGroups()).every((group) => !group.closing));
  assertEquals([...await filedUnder(store)].sort(), ["Dahl", "lie", "list-1"]);
  assertEquals(await store.getPerson("astrid"), {
    ...person("astrid", "Dahl"),
    notes: "a",
    phone: "+4791234567",
    partners: ["halvor"],
  });
  assertEquals((await store.getPerson("nabo"))?.affiliation, "list-1");
  assertEquals((await store.getEvent("one"))?.groups, ["Dahl"]);
  assertEquals((await store.getEvent("both"))?.groups, ["Dahl"]);
  assertEquals((await store.getEvent("other"))?.groups, ["lie"]);
  assertEquals((await store.getViewer("kari"))?.follow, ["Dahl", "list-1"]);
  assertEquals((await store.getViewer("emil"))?.follow, ["Dahl", "lie"]);
  assertEquals((await store.getViewer("ase"))?.follow, "all");
}

Deno.test("admins working on different branches keep each other's changes", async () => {
  const store = await setup();
  await Promise.all([
    updateBranch(store, "berg", input("Berg og Bakke", { color: "green" }), ASE),
    updateBranch(store, "Dahl", input("Dahl", { description: "Fra Bergen" }), ODD),
    createBranch(store, input("Ny gren"), ASE),
    saveUnder(
      store,
      KARI,
      `${NEW_BRANCH_PREFIX}Enda en`,
      {},
      ({ key, viewer, newGroup }) =>
        addPerson(store, { name: "Ny", affiliation: key }, viewer, { newGroup }),
    ),
  ]);
  const groups = new Map((await store.listGroups()).map((group) => [group.key, group]));
  assertEquals(
    [...groups.values()].map(({ label }) => label).sort(),
    ["Berg og Bakke", "Dahl", "Enda en", "Karis folk", "Lie", "Ny gren"],
  );
  const berg = groups.get("berg")!;
  assertEquals([berg.label, berg.description, berg.color], ["Berg og Bakke", undefined, "green"]);
  const dahl = groups.get("Dahl")!;
  assertEquals([dahl.label, dahl.description, dahl.color], ["Dahl", "Fra Bergen", "rose"]);
  const audit = await store.listAudit();
  assert(audit.some((entry) => entry.detail === 'Renamed branch "Berg" to "Berg og Bakke"'));
});

Deno.test("a branch needs a name of its own", async () => {
  const store = await setup();
  const audit = await store.listAudit();
  await assertRejects(() => createBranch(store, input("  "), ASE));
  assertStringIncludes(await refusal(() => createBranch(store, input("BERG"), ASE)), '"Berg"');
  await assertRejects(() => updateBranch(store, "Dahl", input("berg"), ASE));
  await assertRejects(() => updateBranch(store, "gone", input("Ny"), ASE));
  // A personal list isn't a branch, whoever asks.
  await assertRejects(() => updateBranch(store, "list-1", input("Ny"), ASE));
  await assertRejects(() => deleteBranch(store, "list-1", ASE));
  await assertRejects(() => mergeBranch(store, "berg", "list-1", ASE));
  await assertRejects(() => mergeBranch(store, "berg", "berg", ASE));
  assertEquals(await store.listGroups(), [...BRANCHES, LIST]);
  assertEquals(await store.listAudit(), audit);
});

Deno.test("a merge moves people, events and followers, and is one audit entry", async () => {
  const store = await setup();
  const before = (await store.listAudit()).length;
  const changes = (await store.listChanges()).length;
  await mergeBranch(store, "berg", "Dahl", ASE);
  await assertMerged(store);
  const audit = await store.listAudit();
  assertEquals(audit.length, before + 1);
  assertEquals([audit[0].actor, audit[0].action], ["Åse", "merge_group"]);
  assertEquals(audit[0].detail, 'Merged branch "Berg" into "Dahl" (1 person, 2 events)');
  assertEquals((await store.listChanges()).length, changes);
});

Deno.test("what was deleted before a merge can still be brought back, or erased", async () => {
  const store = await setup();
  await mergeBranch(store, "berg", "Dahl", ASE);
  // Someone who follows the other branch by name sees the history too.
  const dahl = member("dahl", "Dahl", { follow: ["Dahl"] });
  const seen = await recentChanges(store, dahl);
  assertEquals(seen.map(({ id, canUndo }) => [id, canUndo]), [
    ["gone", true],
    ["tor", true],
    ["astrid", true],
  ]);
  for (const { kind, id, change } of seen) {
    await undoChange(store, { kind, id, number: change }, dahl);
  }
  assertEquals((await store.getPerson("tor"))?.affiliation, "Dahl");
  assertEquals((await store.getEvent("gone"))?.groups, ["Dahl"]);
  assertEquals((await store.getPerson("astrid"))?.notes, "");

  await deletePerson(store, "tor", ASE);
  assertEquals((await deletedPeople(store, ASE)).map(({ id }) => id), ["tor"]);
  await erasePerson(store, "tor", ASE);
  assertEquals(await store.listChanges({ kind: "person", id: "tor" }), []);
});

for (const step of ["rewritePeople", "rewriteEvents", "updateViewer", "updateGroups"] as const) {
  Deno.test(`a merge that stops at any ${step} is finished by doing it again`, async () => {
    for (let calls = 0;; calls++) {
      const store = await setup();
      const original = store[step].bind(store) as (...args: unknown[]) => Promise<unknown>;
      let left = calls;
      // deno-lint-ignore no-explicit-any
      const patched = store as any;
      patched[step] = (...args: unknown[]) => {
        if (left-- <= 0) throw new Error("the power went out");
        return original(...args);
      };
      const stopped = await mergeBranch(store, "berg", "Dahl", ASE).then(() => false, () => true);
      delete patched[step];
      if (stopped) {
        // Nobody is in a branch that isn't there, and the branch waits to be finished.
        const keys = await keysOf(store);
        assert(keys.includes("berg"));
        assert([...await filedUnder(store)].every((key) => keys.includes(key)));
        await mergeBranch(store, "berg", "Dahl", ODD);
      }
      await assertMerged(store);
      store.close();
      if (!stopped) break;
    }
  });
}

Deno.test("nobody is lost when people are added to a branch that is being merged", async () => {
  const store = await setup();
  let refused = 0;
  const tried = (save: Promise<unknown>) =>
    save.catch((error) => {
      assertEquals(error.key, "validation.branchUnknown");
      refused++;
    });
  const saving = Array.from({ length: 12 }, async (_, i) => {
    await new Promise((resolve) => setTimeout(resolve, 2 * i));
    const title = `Ny ${i}`;
    await Promise.all([
      tried(addPerson(store, { name: title, affiliation: "berg" }, ASE)),
      tried(
        addEvent(store, { kind: "other", title, date: "2020-01-01", groups: ["berg"] }, ASE),
      ),
    ]);
  });
  await Promise.all([mergeBranch(store, "berg", "Dahl", ASE), ...saving]);
  assert(!(await filedUnder(store)).has("berg"));
  const added = [...await store.listPeople(), ...await store.listEvents()]
    .filter(({ id }) => id.includes("ny-")).length;
  assertEquals(added + refused, 24, "saved and moved along, or refused; never lost");

  // Undoing something from before, with the page still open, can't bring the branch back either.
  await assertRejects(() =>
    store.updatePeople(
      (people) => new Map([["astrid", { ...people.get("astrid")!, affiliation: "berg" }]]),
      { actorId: "ase", actor: "Åse" },
    )
  );
});

Deno.test("two admins merging at the same moment can't lose a branch", async () => {
  const store = await setup();
  const results = await Promise.allSettled([
    mergeBranch(store, "berg", "Dahl", ASE),
    mergeBranch(store, "Dahl", "berg", ODD),
  ]);
  assertEquals(results.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
  const keys = await keysOf(store);
  assertEquals(keys.length, 3);
  assert([...await filedUnder(store)].every((key) => keys.includes(key)));

  // The same merge twice is one merge.
  const again = await setup();
  await Promise.allSettled([
    mergeBranch(again, "berg", "Dahl", ASE),
    mergeBranch(again, "berg", "Dahl", ODD),
  ]);
  await assertMerged(again);
});

Deno.test("only a branch that never held anything is deleted, and never the last one", async () => {
  const store = await setup();
  assertStringIncludes(await refusal(() => deleteBranch(store, "berg", ASE)), "1 person");
  assertStringIncludes(await refusal(() => deleteBranch(store, "lie", ASE)), "1 event");
  const extra = await createBranch(store, input("Ekstra"), ASE);
  const { record } = await addPerson(store, { name: "Ny", affiliation: extra.key }, ASE);
  await deletePerson(store, record.id, ASE);
  assertStringIncludes(await refusal(() => deleteBranch(store, extra.key, ASE)), "brought back");
  // Refused, and open as before.
  assertEquals(await store.listGroups(), [...BRANCHES, LIST, extra]);
  await addPerson(store, { name: "Ny", affiliation: "lie" }, ASE);

  const empty = await memoryStore([], [BRANCHES[0], BRANCHES[2], LIST], [ASE, EMIL, KARI]);
  const results = await Promise.allSettled([
    deleteBranch(empty, "berg", ASE),
    deleteBranch(empty, "lie", ASE),
  ]);
  assertEquals(results.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
  const [last, list] = await empty.listGroups();
  assertEquals(list, LIST);
  assertEquals(last.closing, undefined);
  assertEquals((await empty.getViewer("emil"))?.follow, [last.key]);
  assertStringIncludes(await refusal(() => deleteBranch(empty, last.key, ASE)), "only branch");
  assertEquals((await empty.listAudit())[0].action, "delete_group");
});

/** Runs `run` just before or just after the next call of a store method. */
function during(
  store: Store,
  method: "listViewers" | "rewritePeople",
  when: "before" | "after",
  run: () => Promise<unknown>,
) {
  const original = store[method].bind(store) as (...args: unknown[]) => Promise<unknown>;
  // deno-lint-ignore no-explicit-any
  const patched = store as any;
  patched[method] = async (...args: unknown[]) => {
    delete patched[method];
    if (when === "before") await run();
    const result = await original(...args);
    if (when === "after") await run();
    return result;
  };
}

Deno.test("nobody is left following a branch that is gone", async () => {
  const follows = async (store: Store, id: string) => (await store.getViewer(id))?.follow;
  const invite = {
    token: "invite",
    createdAt: "2026-01-01T00:00:00.000Z",
    expiresAt: "2099-01-01T00:00:00.000Z",
    isAdmin: false,
  };

  // They choose it after the merge has been through the members.
  const late = await setup();
  await late.upsertInvite(invite);
  const joined: string[] = [];
  during(late, "listViewers", "after", async () => {
    await setFollow(late, KARI, ["berg", "list-1"]);
    joined.push((await createMember(late, { name: "Solveig", follow: ["berg"] }, "Åse")).id);
    joined.push((await joinThroughInvite(late, "invite", { name: "Tor", follow: ["berg"] }))!.id);
    // Refused to file anyone there, and doesn't leave them following it either.
    await saveUnder(late, EMIL, "berg", {}, () => Promise.resolve());
  });
  await mergeBranch(late, "berg", "Dahl", ASE);
  assertEquals(joined.length, 2);
  for (const id of joined) assertEquals(await follows(late, id), ["Dahl"]);
  assertEquals(await follows(late, "kari"), ["Dahl", "list-1"]);
  assertEquals(await follows(late, "emil"), ["Dahl", "lie"]);

  // And at any other moment during it.
  for (let offset = 0; offset < 40; offset++) {
    const store = await setup();
    await store.upsertInvite(invite);
    const moment = async () => {
      for (let i = 0; i < offset; i++) await store.getInvite("invite");
    };
    const saves: (() => Promise<unknown>)[] = [
      () => setFollow(store, KARI, ["berg"]),
      () => createMember(store, { name: "Tor", follow: ["berg"] }, "Åse"),
      () => joinThroughInvite(store, "invite", { name: "Tor", follow: ["berg"] }),
      () => saveUnder(store, EMIL, "berg", {}, () => Promise.resolve()),
    ];
    const saving = saves.map((save) => moment().then(save).catch(() => {}));
    await Promise.all([mergeBranch(store, "berg", "Dahl", ASE), ...saving]);
    for (const { name, follow } of await store.listViewers()) {
      assert(follow === "all" || !follow.includes("berg"), `${name} follows a branch that is gone`);
    }
    store.close();
  }
});

Deno.test("a merge started twice leaves a new branch with the same name alone", async () => {
  const store = await setup();
  let created!: GroupInfo;
  during(store, "rewritePeople", "before", async () => {
    await mergeBranch(store, "berg", "Dahl", ODD);
    created = await createBranch(store, input("Berg"), ODD);
    await addPerson(store, { name: "Ny", affiliation: created.key }, ODD);
  });
  await mergeBranch(store, "berg", "Dahl", ASE);
  assert((await keysOf(store)).includes(created.key));
  const added = (await store.listPeople()).find(({ name }) => name === "Ny");
  assertEquals(added?.affiliation, created.key);
});
