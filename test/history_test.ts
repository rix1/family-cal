import { readableEntry } from "../lib/audit.ts";
import { closeStoreForTests, getStore } from "../lib/db.ts";
import { addEvent, deleteEvent, updateEvent } from "../lib/family_events.ts";
import { deletedPeople, erasePerson, recentChanges, undoChange } from "../lib/history.ts";
import { translate } from "../lib/i18n.ts";
import type { GroupInfo, Person, Viewer } from "../lib/model.ts";
import { addPerson, deletePerson, updatePerson, ValidationError } from "../lib/people.ts";
import { savePeople } from "../lib/records.ts";
import type { Store } from "../lib/store.ts";
import { assert, assertEquals, assertRejects } from "./asserts.ts";
import { addMember, member, memoryStore } from "./fixtures.ts";

Deno.env.set("KV_PATH", ":memory:");
const changesRoute = await import("../routes/api/changes.ts");
const changesPage = await import("../routes/calendar/changes.tsx");
const adminPeoplePage = await import("../routes/admin/people/index.tsx");
const peopleRoute = await import("../routes/api/people.ts");
const eventsRoute = await import("../routes/api/events.ts");

const GROUPS: GroupInfo[] = [
  { key: "no", label: "Norsk slekt", color: "blue" },
  { key: "dk", label: "Dansk slekt", color: "rose" },
  { key: "list-kari", label: "Karis folk", color: "slate", kind: "personal", ownerId: "kari" },
];
const EMIL: Person = {
  id: "emil",
  name: "Emil",
  born: "2018-06-04",
  died: null,
  affiliation: "no",
  notes: "",
};
const HALVOR: Person = {
  ...EMIL,
  id: "halvor",
  name: "Halvor",
  affiliation: "list-kari",
  notes: "skylder meg en middag",
};
const KARI = member("kari", "Kari");
const ODD = member("odd", "Odd");
const ASTRID = member("astrid", "Astrid", { isAdmin: true });

const setup = () => memoryStore([EMIL, HALVOR], GROUPS, [KARI, ODD, ASTRID]);
const person = (id: string, number: number) => ({ kind: "person" as const, id, number });

async function refusal(action: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await action();
  } catch (error) {
    if (error instanceof ValidationError) return error.key;
    throw error;
  }
  throw new Error("expected a ValidationError");
}

/** What a viewer reads in the history, newest first. */
async function story(store: Store, viewer: Viewer): Promise<string[]> {
  return (await recentChanges(store, viewer)).map((change) =>
    `${change.actor} ${change.type} ${change.name}` +
    (change.fields.length ? `: ${change.fields.map(({ field }) => field).join(", ")}` : "")
  );
}

Deno.test("every change keeps what was there before, and who made it", async () => {
  const store = await setup();
  const { change } = await updatePerson(store, "emil", { notes: "liker tog" }, ODD);
  assertEquals(change, 1);
  // Saving the same again is no change.
  assertEquals((await updatePerson(store, "emil", { notes: "liker tog" }, KARI)).change, null);
  await deletePerson(store, "emil", KARI);

  const [updated, deleted] = await store.listChanges({ kind: "person", id: "emil" });
  assertEquals([updated.actorId, updated.actor, updated.number], ["odd", "Odd", 1]);
  assertEquals(updated.before, EMIL);
  assertEquals(updated.after, { ...EMIL, notes: "liker tog" });
  assertEquals([deleted.before, deleted.after], [updated.after, null]);

  assertEquals(await store.getPerson("emil"), null);
  assertEquals((await store.listPeople()).map(({ id }) => id), ["halvor"]);
  assertEquals(await story(store, ODD), ["Kari deleted Emil", "Odd updated Emil: notes"]);
});

Deno.test("fields the history has never heard of are kept and restored", async () => {
  const store = await setup();
  const rich = { ...EMIL, phone: "555 01 234", nickname: "Emmi" };
  await store.upsertPerson(rich);
  const { change } = await deletePerson(store, "emil", ODD);
  await undoChange(store, person("emil", change), ODD);
  assertEquals(await store.getPerson("emil"), rich);

  await store.updatePeople(() => new Map([["emil", { ...rich, phone: "" }]]), {
    actorId: "odd",
    actor: "Odd",
  });
  const [latest] = await recentChanges(store, ODD);
  assertEquals(latest.fields, [{ field: "phone", before: "555 01 234", after: "" }]);
});

Deno.test("undo takes back an edit, a deletion or an addition, and can be undone itself", async () => {
  const store = await setup();
  const edit = await updatePerson(store, "emil", { name: "Feil" }, ODD);
  const undone = await undoChange(store, person("emil", edit.change!), KARI);
  assertEquals(await store.getPerson("emil"), EMIL);
  const [, undo] = await store.listChanges({ kind: "person", id: "emil" });
  assertEquals([undo.actor, undo.undoes, undo.number, undone.change], ["Kari", 1, 2, 2]);
  await undoChange(store, person("emil", undone.change), ODD);
  assertEquals((await store.getPerson("emil"))?.name, "Feil");

  const added = await addPerson(store, { name: "Åse", affiliation: "no" }, ODD);
  const removal = await undoChange(store, person(added.record.id, added.change!), ODD);
  assertEquals(removal.record, null);
  assertEquals(await store.getPerson(added.record.id), null);
  await undoChange(store, person(added.record.id, removal.change), ODD);
  assertEquals(await store.getPerson(added.record.id), added.record);

  const [latest, before] = await recentChanges(store, ODD);
  assertEquals([latest.type, latest.isUndo, latest.canUndo], ["restored", true, true]);
  assertEquals([before.type, before.isUndo, before.canUndo], ["deleted", true, false]);
});

Deno.test("undo says so when something newer has been saved", async () => {
  const store = await setup();
  const { change } = await updatePerson(store, "emil", { name: "Emil B" }, ODD);
  await updatePerson(store, "emil", { notes: "ny" }, KARI);
  assertEquals(
    await refusal(() => undoChange(store, person("emil", change!), ODD)),
    "changes.error.newer",
  );
  assertEquals(await store.getPerson("emil"), { ...EMIL, name: "Emil B", notes: "ny" });

  // Two presses at once: one of them wins, the other changes nothing.
  const results = await Promise.allSettled(
    [1, 2].map(() => undoChange(store, person("emil", 2), ODD)),
  );
  assertEquals(results.map(({ status }) => status).sort(), ["fulfilled", "rejected"]);
  assertEquals((await store.listChanges({ kind: "person", id: "emil" })).length, 3);
});

Deno.test("undo says so when the branch it goes back to is on its way out", async () => {
  const store = await setup();
  await deletePerson(store, "emil", KARI);
  const wedding = {
    kind: "wedding",
    title: "Bryllup",
    date: "2001-06-02",
    groups: [EMIL.affiliation],
  };
  const { record: event } = await addEvent(store, wedding, KARI);
  await deleteEvent(store, event.id, KARI);
  await store.setGroups(
    GROUPS.map((group) =>
      group.key === EMIL.affiliation ? { ...group, closing: { into: "dk" } } : group
    ),
  );
  const undoes = [person("emil", 1), { kind: "event" as const, id: event.id, number: 2 }];
  for (const change of undoes) {
    assertEquals(await refusal(() => undoChange(store, change, KARI)), "changes.error.branch");
  }
});

Deno.test("two people editing different things both keep their work", async () => {
  const store = await setup();
  await Promise.all([
    updatePerson(store, "emil", { notes: "liker tog" }, ODD),
    updatePerson(store, "emil", { born: "2018-06-05" }, KARI),
  ]);
  assertEquals(await store.getPerson("emil"), { ...EMIL, notes: "liker tog", born: "2018-06-05" });
  assertEquals(
    (await store.listChanges({ kind: "person", id: "emil" })).map(({ number }) => number),
    [1, 2],
  );
});

/** Kari puts someone in her list as if she had added them, which these tests leave out. */
async function moveToList(store: Store, id: string): Promise<number> {
  const [{ number }] = await savePeople(
    store,
    KARI,
    (people) => new Map([[id, { ...people.get(id)!, affiliation: "list-kari" }]]),
  );
  return number;
}

Deno.test("moving someone out of a private list takes nothing from the list along", async () => {
  const store = await setup();
  await updatePerson(store, "halvor", { notes: "skylder meg to middager" }, KARI);
  assertEquals(await story(store, ODD), []);
  await updatePerson(store, "halvor", { affiliation: "no", notes: "" }, KARI);
  await updatePerson(store, "halvor", { notes: "onkel" }, ODD);

  assertEquals(await story(store, ODD), ["Odd updated Halvor: notes"]);
  assertEquals(await story(store, ASTRID), ["Odd updated Halvor: notes"]);
  assert(!JSON.stringify(await recentChanges(store, ODD)).includes("middag"));
  assertEquals((await story(store, KARI)).length, 3);

  // Nor can anyone else take the move back.
  await undoChange(store, person("halvor", 3), ODD);
  await undoChange(store, person("halvor", 4), KARI);
  await undoChange(store, person("halvor", 5), KARI);
  const change = await moveToList(store, "halvor");
  assertEquals(await story(store, ODD), [], "gone from the branch, so its history is too");
  assertEquals(
    await refusal(() => undoChange(store, person("halvor", change), ODD)),
    "changes.error.notFound",
  );
  assertEquals((await store.getPerson("halvor"))?.affiliation, "list-kari");
});

Deno.test("a deletion in a private list is its owner's to see and undo", async () => {
  const store = await setup();
  const { change } = await deletePerson(store, "halvor", KARI);
  assertEquals(await story(store, ASTRID), []);
  assertEquals(await deletedPeople(store, ASTRID), []);
  assertEquals(
    await refusal(() => undoChange(store, person("halvor", change), ASTRID, { anyBranch: true })),
    "changes.error.notFound",
  );
  await undoChange(store, person("halvor", change), KARI);
  assertEquals(await store.getPerson("halvor"), HALVOR);
});

Deno.test("members edit and delete events in branches they follow", async () => {
  const store = await setup();
  const danish = member("mette", "Mette", { follow: ["dk"] });
  const { record } = await addEvent(store, {
    kind: "wedding",
    title: "Bryllupsdag",
    date: "2018-08-04",
    groups: ["no", "dk"],
  }, ODD);

  const { record: renamed } = await updateEvent(store, record.id, { title: "Sølvbryllup" }, danish);
  assertEquals(renamed, { ...record, title: "Sølvbryllup" }, "the other branch stays");
  assertEquals(
    await refusal(() => updateEvent(store, record.id, { groups: ["no"] }, danish)),
    "validation.eventOwnBranch",
  );
  await updateEvent(store, record.id, { groups: ["no"] }, ODD);
  for (
    const action of [
      () => updateEvent(store, record.id, { title: "X" }, danish),
      () => deleteEvent(store, record.id, danish),
      () => deleteEvent(store, "nope", ODD),
    ]
  ) assertEquals(await refusal(action), "validation.eventNotFound");

  const { change } = await deleteEvent(store, record.id, ODD);
  assertEquals(await store.listEvents(), []);
  await undoChange(store, { kind: "event", id: record.id, number: change }, KARI);
  assertEquals((await store.getEvent(record.id))?.title, "Sølvbryllup");
  assertEquals((await store.listAudit()).map(({ action }) => action), [
    "create_event",
    "delete_event",
    "update_event",
    "update_event",
    "create_event",
  ]);
});

Deno.test("an event stays in the branches the editor doesn't follow", async () => {
  const store = await setup();
  const danish = member("mette", "Mette", { follow: ["dk"] });
  const { record } = await addEvent(store, {
    kind: "wedding",
    title: "Bryllupsdag",
    date: "2018-08-04",
    groups: ["no", "dk"],
  }, ODD);
  // A branch she doesn't follow stays, whatever she sends.
  const moved = await updateEvent(store, record.id, { groups: ["dk"], notes: "a" }, danish);
  assertEquals(moved.record.groups, ["dk", "no"]);
  // Nor does an undo take it out of one: only what else was changed is taken back.
  await updateEvent(store, record.id, { groups: ["dk"], notes: "b" }, ODD);
  const both = await updateEvent(store, record.id, { groups: ["dk", "no"], notes: "c" }, ODD);
  const back = { kind: "event" as const, id: record.id, number: both.change! };
  await undoChange(store, back, danish);
  assertEquals((await store.getEvent(record.id))?.notes, "b");
  assertEquals((await store.getEvent(record.id))?.groups, ["dk", "no"]);
  await updateEvent(store, record.id, { groups: ["dk"], notes: "" }, ODD);
  const only = await updateEvent(store, record.id, { groups: ["dk", "no"] }, ODD);
  assertEquals((await recentChanges(store, danish))[0].canUndo, false);
  assertEquals((await recentChanges(store, ODD))[0].canUndo, true);
  await assertRejects(() => undoChange(store, { ...back, number: only.change! }, danish));
});

Deno.test("erasing someone leaves no trace of them, and takes two steps", async () => {
  const store = await setup();
  await updatePerson(store, "emil", { notes: "liker tog" }, ODD);
  await assertRejects(() => erasePerson(store, "emil", ASTRID));
  const { change } = await deletePerson(store, "emil", ODD);
  assertEquals((await deletedPeople(store, ASTRID)).map(({ name }) => name), ["Emil"]);
  await assertRejects(() => erasePerson(store, "emil", ODD));

  await erasePerson(store, "emil", ASTRID);
  assertEquals(await deletedPeople(store, ASTRID), []);
  assertEquals(await store.listChanges(), []);
  const audit = await store.listAudit();
  assertEquals(audit.map(({ action }) => action), ["erase_person"]);
  assert(!JSON.stringify(audit).toLowerCase().includes("emil"));
  assertEquals(
    await refusal(() => undoChange(store, person("emil", change), ODD)),
    "changes.error.notFound",
  );
});

Deno.test("someone being erased is erased, or brought back with everything", async () => {
  const photo = `data:image/jpeg;base64,${btoa("\xff\xd8\xff\xe0\xff\xd9")}`;
  /** Emil, with a photo and a daughter, deleted. */
  const deleted = async () => {
    const store = await setup();
    const { record } = await updatePerson(store, "emil", { photo }, ODD);
    const nora = await addPerson(
      store,
      { name: "Nora", affiliation: "no", parents: ["emil"] },
      ODD,
    );
    const { change } = await deletePerson(store, "emil", ODD);
    return { store, change, photo: record.photo!, nora: nora.record.id };
  };
  const whole = async ({ store, photo, nora }: Awaited<ReturnType<typeof deleted>>) => {
    assert(await store.getPerson("emil"));
    assert(await store.getPhoto("emil", photo));
    assertEquals((await store.getPerson(nora))?.parents, ["emil"]);
  };
  const gone = async ({ store, photo, nora }: Awaited<ReturnType<typeof deleted>>) => {
    assertEquals(await store.getPerson("emil"), null);
    assertEquals(await store.getPhoto("emil", photo), null);
    assertEquals((await store.getPerson(nora))?.parents, undefined);
    assertEquals(await store.listChanges({ kind: "person", id: "emil" }), []);
  };
  const undo = (store: Store, change: number) => undoChange(store, person("emil", change), ODD);

  // It stops at any step: nobody can bring them back, and doing it again finishes it.
  for (
    const step of [
      ...["deletePhotosOf", "deleteAuditAbout", "listViewers", "rewritePeople"],
      ...["eraseDeleted"],
    ] as const
  ) {
    const one = await deleted();
    const { store, change } = one;
    // deno-lint-ignore no-explicit-any
    const patched = store as any;
    patched[step] = () => Promise.reject(new Error("power cut"));
    await assertRejects(() => erasePerson(store, "emil", ASTRID), "power cut");
    delete patched[step];
    assertEquals(await refusal(() => undo(store, change)), "changes.error.notFound", step);
    const listed = await deletedPeople(store, ASTRID);
    assertEquals(listed.map(({ id, erasing }) => [id, erasing]), [["emil", true]]);
    assertEquals(
      (await recentChanges(store, ODD, { of: { kind: "person", id: "emil" } }))[0].canUndo,
      false,
    );
    await erasePerson(store, "emil", ASTRID);
    await gone(one);
  }

  // Someone brings them back at any moment meanwhile: before, during or right after.
  let [back, erased] = [0, 0];
  for (let offset = -20; offset < 40; offset++) {
    const one = await deleted();
    const { store, change } = one;
    const wait = async (steps: number) => {
      for (let i = 0; i < steps; i++) await store.getInvite("none");
    };
    const [erasing, undoing] = await Promise.allSettled([
      wait(-offset).then(() => erasePerson(store, "emil", ASTRID)),
      wait(offset).then(() => undo(store, change)),
    ]);
    assert(erasing.status !== undoing.status, `both ${erasing.status} at ${offset}`);
    if (undoing.status === "fulfilled") {
      back++;
      await whole(one);
    } else {
      erased++;
      assertEquals((undoing.reason as ValidationError).key, "changes.error.notFound");
      await gone(one);
    }
    store.close();
  }
  assert(back > 0 && erased > 0, "both happened");

  // They were looking at the history before it began, and press when all is done.
  const slow = await deleted();
  const update = slow.store.updatePeople.bind(slow.store);
  slow.store.updatePeople = async (...args) => {
    slow.store.updatePeople = update;
    await erasePerson(slow.store, "emil", ASTRID);
    return await update(...args);
  };
  assertEquals(
    await refusal(() => undo(slow.store, slow.change)),
    "changes.error.notFound",
  );
  await gone(slow);

  // And the other way round: brought back just before it begins.
  const quick = await deleted();
  const begin = quick.store.beginErasing.bind(quick.store);
  quick.store.beginErasing = async (...args) => {
    await undo(quick.store, quick.change);
    return await begin(...args);
  };
  await assertRejects(() => erasePerson(quick.store, "emil", ASTRID));
  await whole(quick);
});

Deno.test("routes: a save answers with what undoes it", async () => {
  try {
    const store = await getStore();
    await store.setGroups(GROUPS);
    await store.upsertPerson(EMIL);
    await store.upsertPerson(HALVOR);
    for (const viewer of [KARI, ODD]) await addMember(store, viewer);
    const request = (method: string, body: unknown) => {
      const req = new Request("http://localhost/api", {
        method,
        headers: { cookie: "family_viewer=odd", "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { req, url: new URL(req.url), params: {}, state: { locale: "nb" } } as never;
    };
    const undo = (body: unknown) => changesRoute.handler.POST(request("POST", body));

    const deleted = await peopleRoute.handler.DELETE(request("DELETE", { id: "emil" }));
    const { change } = await deleted.json();
    assertEquals(await store.getPerson("emil"), null);
    const restored = await (await undo({ kind: "person", id: "emil", change })).json();
    const { people, ...undone } = restored;
    assertEquals(undone, {
      kind: "person",
      id: "emil",
      record: EMIL,
      change: change + 1,
      missed: [],
    });
    assertEquals(people.map(({ name }: Person) => name), ["Emil"], "and not Halvor");

    const again = await undo({ kind: "person", id: "emil", change });
    assertEquals(again.status, 400);
    assertEquals(
      (await again.json()).error,
      "Noe er endret etter dette, så det kan ikke angres nå.",
    );
    for (const body of [{}, null, { kind: "viewer", id: "odd", change: 1 }]) {
      assertEquals((await undo(body)).status, 400);
    }
    const denied = await peopleRoute.handler.DELETE(request("DELETE", { id: "halvor" }));
    assertEquals(denied.status, 400);
    assertEquals((await store.getPerson("halvor"))?.name, "Halvor");

    // Adding a branch to an event follows it; branches already there are left alone.
    await store.updateViewer("odd", (viewer) => ({ ...viewer, follow: ["no"] }));
    const event = { kind: "other", title: "Fest", date: "2020-01-02", groups: ["no"] };
    const { event: { id } } = await (await eventsRoute.handler.PUT(request("PUT", { event })))
      .json();
    await eventsRoute.handler.PATCH(request("PATCH", { id, event: { title: "Stor fest" } }));
    assertEquals((await store.getViewer("odd"))?.follow, ["no"]);
    await eventsRoute.handler.PATCH(request("PATCH", { id, event: { groups: ["no", "dk"] } }));
    assertEquals((await store.getViewer("odd"))?.follow, ["dk", "no"]);
    assertEquals((await store.getEvent(id))?.groups, ["no", "dk"]);
    assertEquals((await eventsRoute.handler.DELETE(request("DELETE", { id }))).status, 200);
    assertEquals(await store.listEvents(), []);
  } finally {
    await closeStoreForTests();
  }
});

// --- Relatives ---

const relative = (id: string, extra: Partial<Person> = {}): Person => ({
  ...EMIL,
  id,
  name: id[0].toUpperCase() + id.slice(1),
  ...extra,
});
const relatives = (...people: Person[]) => memoryStore(people, GROUPS, [KARI, ODD, ASTRID]);
const everyone = async (store: Store) =>
  (await store.listPeople()).toSorted((a, b) => a.id < b.id ? -1 : 1);

Deno.test("one undo takes back a whole save: both partners and those added with it", async () => {
  const store = await relatives(
    relative("liv", { partners: ["tor"] }),
    relative("tor", { partners: ["liv"] }),
    relative("emil"),
  );
  const before = await everyone(store);
  const { change } = await updatePerson(store, "liv", {
    notes: "ny jobb",
    partners: ["emil"],
    parents: [{ name: "Åse" }],
  }, ODD);
  const after = await everyone(store);
  assertEquals(after.length, 4);

  const [save, ...rest] = await recentChanges(store, KARI);
  assertEquals(rest, [], "one save is one line");
  assertEquals(save.name, "Liv");
  assertEquals(save.fields.map(({ field }) => field).sort(), ["notes", "parents", "partners"]);
  assertEquals(save.also.map(({ name, type }) => [name, type]), [["Åse", "created"]]);
  // It is found from everyone it touched, and undone from there too.
  for (const id of ["tor", "emil", save.also[0].id]) {
    assertEquals(await recentChanges(store, KARI, { of: { kind: "person", id } }), [save]);
  }
  const undone = await undoChange(store, person("tor", 1), KARI);
  assertEquals([undone.id, undone.change, undone.missed], ["liv", change! + 1, []]);
  assertEquals(await everyone(store), before);

  await undoChange(store, person("liv", undone.change), ODD);
  assertEquals(await everyone(store), after);
  assertEquals((await recentChanges(store, KARI))[0].also[0].type, "restored");
});

Deno.test("undo leaves what is newer about a relative, and says whom", async () => {
  const store = await relatives(
    relative("liv", { partners: ["tor"] }),
    relative("tor", { partners: ["liv"] }),
    relative("emil"),
  );
  const { change } = await updatePerson(store, "liv", {
    notes: "ny jobb",
    partners: [],
    parents: [{ name: "Åse" }],
  }, ODD);
  const [åse] = (await store.getPerson("liv"))!.parents!;
  await updatePerson(store, "tor", { partners: ["emil"] }, KARI);
  await updatePerson(store, åse, { notes: "bestemor" }, KARI);

  const undone = await undoChange(store, person("liv", change!), ODD);
  assertEquals(undone.missed.sort(), [åse, "tor"].sort());
  assertEquals(await store.getPerson("liv"), relative("liv"));
  assertEquals((await store.getPerson("tor"))?.partners, ["emil"]);
  assertEquals((await store.getPerson(åse))?.notes, "bestemor");

  // When there is nothing left to take back, it is refused.
  await updatePerson(store, "emil", { partners: [] }, ODD);
  const only = await updatePerson(store, "tor", { partners: ["liv"] }, ODD);
  const removed = await updatePerson(store, "tor", { partners: [] }, ODD);
  assertEquals(only.change! + 1, removed.change);
  await updatePerson(store, "liv", { partners: ["emil"] }, ODD);
  assertEquals(
    await refusal(() => undoChange(store, person("tor", removed.change!), ODD)),
    "changes.error.newer",
  );
  assertEquals((await store.getPerson("liv"))?.partners, ["emil"]);
});

Deno.test("undo never makes someone their own ancestor", async () => {
  const store = await relatives(relative("liv", { parents: ["tor"] }), relative("tor"));
  const { change } = await updatePerson(store, "liv", { parents: [], notes: "a" }, ODD);
  await updatePerson(store, "tor", { parents: ["liv"] }, ODD);
  const { missed } = await undoChange(store, person("liv", change!), ODD);
  assertEquals(missed, ["tor"]);
  assertEquals(await store.getPerson("liv"), relative("liv"));
});

Deno.test("someone added is not removed by an undo once others have named them", async () => {
  const store = await relatives(relative("liv"), relative("tor"));
  const added = await addPerson(store, { name: "Åse", affiliation: "no" }, ODD);
  await updatePerson(store, "liv", { parents: [added.record.id] }, KARI);
  const [, first] = await recentChanges(store, ODD);
  assertEquals([first.name, first.canUndo], ["Åse", false]);
  assertEquals(
    await refusal(() => undoChange(store, person(added.record.id, added.change!), ODD)),
    "changes.error.newer",
  );
});

Deno.test("deleting and restoring brings the family back, but not over a newer partner", async () => {
  const store = await relatives(
    relative("liv", { parents: ["åse"], partners: ["tor"] }),
    relative("tor", { partners: ["liv"] }),
    relative("åse"),
    relative("emil", { parents: ["liv"] }),
  );
  const before = await everyone(store);
  const first = await deletePerson(store, "liv", ODD);
  assertEquals((await store.getPerson("tor"))?.partners, ["liv"], "left as it was");
  await undoChange(store, person("liv", first.change), ODD);
  assertEquals(await everyone(store), before);

  const second = await deletePerson(store, "liv", ODD);
  const { record: kari } = await addPerson(
    store,
    { name: "Kari", affiliation: "no", partners: ["tor"] },
    ODD,
  );
  const { missed } = await undoChange(store, person("liv", second.change), ODD);
  assertEquals(missed, ["tor"]);
  assertEquals(await store.getPerson("liv"), relative("liv", { parents: ["åse"] }));
  assertEquals((await store.getPerson("tor"))?.partners, [kari.id], "no half link is left");
});

Deno.test("a relation out of reach is not in the history, and stays through an undo", async () => {
  const store = await relatives(
    relative("liv"),
    relative("emil"),
    relative("halvor", { affiliation: "list-kari" }),
  );
  const { change } = await updatePerson(store, "liv", { notes: "ny jobb" }, ODD);
  await updatePerson(store, "liv", { partners: ["halvor"] }, KARI);
  await updatePerson(store, "emil", { parents: ["halvor"] }, KARI);

  assertEquals(await story(store, ODD), ["Odd updated Liv: notes"]);
  assertEquals(await story(store, ASTRID), ["Odd updated Liv: notes"]);
  assertEquals((await story(store, KARI)).length, 3);
  const [seen] = await recentChanges(store, ODD);
  assert(seen.canUndo, "no sign that there is something newer");
  assertEquals(
    await refusal(() => undoChange(store, person("liv", 2), ODD)),
    await refusal(() => undoChange(store, person("liv", 99), ODD)),
  );

  const undone = await undoChange(store, person("liv", change!), ODD);
  assert(!JSON.stringify(undone).toLowerCase().includes("halvor"));
  assertEquals(await store.getPerson("liv"), relative("liv", { partners: ["halvor"] }));
  assertEquals((await store.getPerson("halvor"))?.partners, ["liv"]);

  // The same when the person was deleted meanwhile.
  const gone = await deletePerson(store, "liv", ODD);
  const back = await undoChange(store, person("liv", gone.change), ODD);
  assert(!JSON.stringify(back).toLowerCase().includes("halvor"));
  assertEquals((await store.getPerson("liv"))?.partners, ["halvor"]);

  // The audit log is as quiet about it, on both sides.
  const audit = await store.listAudit();
  assertEquals(audit.filter(({ actor }) => actor === "Kari").length, 3);
  assert(!JSON.stringify(audit.filter(({ actor }) => actor === "Odd")).includes("list-kari"));
  const readable = audit.map((entry) => readableEntry(entry, new Set(["list-kari"])));
  assert(!JSON.stringify(readable).toLowerCase().includes("halvor"));
  assertEquals(
    readable.filter(({ actor }) => actor === "Kari").map(({ detail }) => detail),
    Array(3).fill("In their own list"),
  );
});

Deno.test("a relation from before someone left a private list stays out of the history", async () => {
  const store = await relatives(
    relative("liv"),
    relative("halvor", { affiliation: "list-kari" }),
  );
  await updatePerson(store, "liv", { partners: ["halvor"] }, KARI);
  await updatePerson(store, "liv", { partners: [] }, KARI);
  await updatePerson(store, "halvor", { affiliation: "no" }, KARI);
  assertEquals(await story(store, ODD), []);

  await updatePerson(store, "liv", { partners: ["halvor"] }, KARI);
  assertEquals(await story(store, ODD), ["Kari updated Liv: partners"]);
  // Moving and unlinking in one save tells nothing either.
  await moveToList(store, "halvor");
  assertEquals(await story(store, ODD), []);
  await updatePerson(store, "halvor", { affiliation: "no", partners: [] }, KARI);
  assertEquals(await story(store, ODD), ["Kari updated Liv: partners"], "only the one from before");
});

Deno.test("erasing someone removes them from relatives, members and photos too", async () => {
  const store = await relatives(relative("liv"), relative("tor"));
  const { record: { id } } = await addPerson(store, {
    name: "Åse",
    affiliation: "no",
    photo: `data:image/jpeg;base64,${btoa("\xff\xd8\xff\xe0\xff\xd9")}`,
    partners: ["liv"],
  }, ODD);
  const { photo } = (await store.getPerson(id))!;
  await updatePerson(store, "tor", { parents: [id], notes: "a" }, ODD);
  await store.updateViewer("odd", (viewer) => ({ ...viewer, personId: id }));
  await deletePerson(store, id, ODD);
  await updatePerson(store, "liv", { notes: "b" }, ODD);

  await erasePerson(store, id, ASTRID);
  assertEquals(await store.getPhoto(id, photo!), null);
  const left = [
    await store.listPeople(),
    await store.listChanges(),
    await store.listViewers(),
    await store.listAudit(),
  ];
  assert(!JSON.stringify(left).includes(id), JSON.stringify(left));
  assert(!JSON.stringify(left).includes("Åse"));
  assertEquals(await story(store, ODD), ["Odd updated Liv: notes", "Odd updated Tor: notes"]);
  // What is left can still be undone.
  await undoChange(store, person("tor", 1), ODD);
  assertEquals(await store.getPerson("tor"), relative("tor"));
});

Deno.test("an undo brings back an earlier photo", async () => {
  const store = await setup();
  const photo = `data:image/jpeg;base64,${btoa("\xff\xd8\xff\xe0\xff\xd9")}`;
  const first = await updatePerson(store, "emil", { photo }, ODD);
  const { change } = await updatePerson(store, "emil", { photo: null }, ODD);
  const { record } = await undoChange(store, person("emil", change!), ODD);
  assertEquals((record as Person).photo, first.record.photo);
  assert(await store.getPhoto("emil", first.record.photo!));
});

Deno.test("a change of many people at once is one save", async () => {
  const many = Array.from({ length: 200 }, (_, i) => relative(`p${i}`, { notes: "x".repeat(300) }));
  const store = await relatives(...many);
  const changes = await store.updatePeople(
    (people) => new Map([...people].map(([id, one]) => [id, { ...one, affiliation: "dk" }])),
    { actorId: "astrid", actor: "Astrid" },
  );
  assertEquals(changes.length, 200);
  assertEquals((await store.listPeople()).every((one) => one.affiliation === "dk"), true);
});

Deno.test("pages: recent changes for members, deleted people for admins", async () => {
  const page = async (
    handler: (ctx: never) => unknown,
    path: string,
    cookie: string,
    form?: Record<string, string>,
  ) => {
    const headers = { cookie: `family_viewer=${cookie}` };
    const body = form && new URLSearchParams(form);
    const req = new Request(`http://localhost${path}`, {
      headers,
      ...(body && { method: "POST", body }),
    });
    return await handler(
      { req, url: new URL(req.url), params: {}, state: { locale: "nb" } } as never,
    );
  };
  const location = (response: unknown) => (response as Response).headers.get("location");
  // deno-lint-ignore no-explicit-any
  const data = (result: unknown) => (result as { data: any }).data;
  try {
    const store = await getStore();
    await store.setGroups(GROUPS);
    await store.upsertPerson(EMIL);
    await store.upsertPerson(HALVOR);
    for (const viewer of [KARI, ODD, ASTRID]) await addMember(store, viewer);
    await updatePerson(store, "halvor", { notes: "x" }, KARI);
    await updatePerson(store, "emil", { notes: "liker tog" }, KARI);
    await deletePerson(store, "emil", KARI);

    const { GET, POST } = changesPage.handlers;
    assertEquals(
      location(await page(GET, "/calendar/changes?person=emil", "nobody")),
      "/login?next=%2Fcalendar%2Fchanges%3Fperson%3Demil",
    );
    const seen = data(await page(GET, "/calendar/changes", "odd"));
    assertEquals(seen.changes.length, 2);
    assert(!JSON.stringify(seen).includes("Halvor"));
    assertEquals(data(await page(GET, "/calendar/changes?person=halvor", "odd")).changes, []);
    assertEquals(
      data(await page(GET, "/calendar/changes?person=halvor", "kari")).changes.length,
      1,
    );

    const undo = { kind: "person", id: "emil", change: "2" };
    const path = "/calendar/changes?person=emil";
    assertEquals(
      location(await page(POST, path, "odd", undo)),
      "/calendar/changes?person=emil&undo=done",
    );
    assertEquals((await store.getPerson("emil"))?.notes, "liker tog");
    // Pressing twice is not a mistake; someone else trying it is too late.
    assert(location(await page(POST, path, "odd", undo))?.endsWith("undo=done"));
    assertEquals((await store.listChanges({ kind: "person", id: "emil" })).length, 3);
    assert(location(await page(POST, path, "kari", undo))?.endsWith("undo=newer"));
    assert(
      location(await page(POST, path, "odd", { kind: "person", id: "halvor", change: "1" }))
        ?.endsWith("undo=notFound"),
    );

    const branches = await store.listGroups();
    await deletePerson(store, "emil", KARI);
    await store.setGroups(
      branches.map((group) =>
        group.key === EMIL.affiliation ? { ...group, closing: { into: null } } : group
      ),
    );
    const refused = location(await page(POST, path, "odd", { ...undo, change: "4" }))!;
    assert(refused.endsWith("undo=branch"));
    assertEquals(
      data(await page(GET, refused, "odd")).result,
      "Dette kan ikke angres nå. Grenen det hørte til, er borte eller blir slått sammen med en annen.",
    );
    await store.setGroups(branches);
    await undoChange(store, person("emil", 4), KARI);

    // What an undo had to leave is named, and only to those who see them.
    const tor = await addPerson(store, { name: "Tor", affiliation: "no" }, KARI);
    const liv = await addPerson(store, {
      name: "Liv",
      affiliation: "no",
      partners: [tor.record.id],
    }, KARI);
    const cut = await updatePerson(store, liv.record.id, { partners: [], notes: "a" }, KARI);
    await updatePerson(store, tor.record.id, { partners: ["emil"] }, KARI);
    const partly = location(
      await page(POST, "/calendar/changes", "odd", {
        kind: "person",
        id: liv.record.id,
        change: String(cut.change),
      }),
    )!;
    assertEquals(partly, `/calendar/changes?undo=done&kept=${tor.record.id}`);
    const { result } = data(await page(GET, partly, "odd"));
    assertEquals(result, "Angret, men ikke det som gjelder Tor. Der har noen endret noe etterpå.");
    const hidden = data(await page(GET, "/calendar/changes?undo=done&kept=halvor", "odd"));
    assertEquals(hidden.result, "Angret.");

    const admin = adminPeoplePage.handlers;
    await deletePerson(store, "emil", ODD);
    const [gone] = data(await page(admin.GET, "/admin/people/", "astrid")).deleted;
    assertEquals([gone.name, gone.deletedBy], ["Emil", "Odd"]);
    const restore = { action: "restore", id: "emil", change: String(gone.change) };
    await assertRejects(() => page(admin.POST, "/admin/people/", "odd", restore));
    await page(admin.POST, "/admin/people/", "astrid", restore);
    assert(await store.getPerson("emil"));
    await deletePerson(store, "emil", ODD);
    await page(admin.POST, "/admin/people/", "astrid", { action: "erase", id: "emil" });
    assertEquals(await store.listChanges({ kind: "person", id: "emil" }), []);
  } finally {
    await closeStoreForTests();
  }
});

Deno.test("every way a change can be described has words in both languages", () => {
  const keys = [
    ...["created", "updated", "deleted"].map((type) => `changes.did.${type}`),
    ...["restored", "updated", "deleted"].map((type) => `changes.undo.${type}`),
    ...["created", "restored", "deleted"].map((type) => `changes.also.${type}`),
    ...["name", "born", "died", "affiliation", "notes", "phone", "photo", "parents", "partners"]
      .map((field) => `changes.field.${field}`),
    ...["kind", "title", "date", "groups"].map((field) => `changes.field.${field}`),
  ];
  for (const key of keys) {
    for (const locale of ["nb", "en"] as const) assert(translate(locale, key) !== key, key);
  }
});

Deno.test("an undo doesn't mention someone from the same save who is gone since", async () => {
  const store = await setup();
  const added = await addPerson(store, {
    name: "Åse",
    affiliation: "no",
    partners: [{ name: "Tor" }],
  }, ODD);
  const [tor] = added.record.partners!;
  await deletePerson(store, tor, KARI);
  const undone = await undoChange(store, person(added.record.id, added.change!), ODD);
  assertEquals([undone.record, undone.missed], [null, []]);
  assertEquals((await store.listPeople()).map(({ id }) => id).sort(), ["emil", "halvor"]);
});

Deno.test("an undo is only offered when it would change something", async () => {
  const store = await relatives(
    relative("astrid", { partners: ["odd"] }),
    relative("odd", { partners: ["astrid"] }),
    relative("emil"),
  );
  await updatePerson(store, "astrid", { partners: [] }, KARI);
  const offered = async () =>
    (await recentChanges(store, KARI, { of: { kind: "person", id: "astrid" } }))[0].canUndo;
  assert(await offered());
  // Odd has found another, so there is no longer anything to bring back.
  await updatePerson(store, "emil", { partners: ["odd"] }, KARI);
  assertEquals(await offered(), false);
  assertEquals(
    await refusal(() => undoChange(store, person("astrid", 1), KARI)),
    "changes.error.newer",
  );
});
