import { closeStoreForTests, getStore } from "../lib/db.ts";
import { buildFeed, feedOptionsForViewer } from "../lib/feed.ts";
import { setOwnPerson } from "../lib/members.ts";
import type { GroupInfo, Person } from "../lib/model.ts";
import { addPerson, applyPeople, type PersonInput, updatePerson } from "../lib/people.ts";
import { partnerWrites } from "../lib/relations.ts";
import type { Store } from "../lib/store.ts";
import { ValidationError } from "../lib/validation.ts";
import { assert, assertEquals } from "./asserts.ts";
import { addMember, member, memoryStore } from "./fixtures.ts";

Deno.env.set("KV_PATH", ":memory:");

const adminPeopleRoute = await import("../routes/admin/people/index.tsx");
const calendarRoute = await import("../routes/calendar/index.tsx");
const meRoute = await import("../routes/api/me.ts");
const peopleRoute = await import("../routes/api/people.ts");
const printRoute = await import("../routes/calendar/print.tsx");
const recallRoute = await import("../routes/recall/index.tsx");

const GROUPS: GroupInfo[] = [
  { key: "no", label: "Norsk gren", color: "blue" },
  {
    key: "list-kari",
    label: "Karis folk",
    color: "teal",
    kind: "personal",
    ownerId: "kari",
    listed: false,
  },
];

/** Kari sees her own list as well; Odd sees the branch only. */
const KARI = member("kari", "Kari");
const ODD = member("odd", "Odd");
const ADMIN = member("admin", "Admin", { isAdmin: true });

function person(id: string, extra: Partial<Person> = {}): Person {
  const name = id[0].toUpperCase() + id.slice(1);
  return { id, name, born: "1980-01-02", died: null, affiliation: "no", notes: "", ...extra };
}

function family(...people: Person[]): Promise<Store> {
  return memoryStore(people, GROUPS, [KARI, ODD, ADMIN]);
}

const relations = async (store: Store, id: string) => {
  const { parents, partners } = (await store.getPerson(id))!;
  return { parents: parents ?? [], partners: partners ?? [] };
};

/** The translation key a refused save points to. */
async function refusal(store: Store, id: string, input: PersonInput, viewer = ODD) {
  try {
    await updatePerson(store, id, input, viewer);
  } catch (error) {
    if (error instanceof ValidationError) return error.key ?? "generic";
    throw error;
  }
  return null;
}

Deno.test("partners: choosing, changing and removing always covers both", async () => {
  const store = await family(person("astrid"), person("odd"), person("emil"));
  await updatePerson(store, "astrid", { partners: ["odd"] }, ODD);
  assertEquals((await relations(store, "odd")).partners, ["astrid"]);

  assertEquals(await refusal(store, "emil", { partners: ["odd"] }), "validation.relation.taken");
  assertEquals((await relations(store, "odd")).partners, ["astrid"], "a refusal changes nobody");

  await updatePerson(store, "astrid", { partners: ["emil"] }, ODD);
  assertEquals((await relations(store, "odd")).partners, []);
  assertEquals((await relations(store, "emil")).partners, ["astrid"]);

  await updatePerson(store, "emil", { partners: [] }, ODD);
  for (const id of ["astrid", "odd", "emil"]) {
    assertEquals((await relations(store, id)).partners, []);
    assert(!("partners" in (await store.getPerson(id))!), "nothing stored when there is none");
  }
  // Both halves are in the log.
  const targets = (await store.listAudit()).map((entry) => entry.targetId);
  assertEquals(targets.slice(0, 2).sort(), ["astrid", "emil"]);
});

Deno.test("parents: two at most, never oneself or a descendant", async () => {
  const store = await family(
    person("astrid"),
    person("odd"),
    person("kari", { parents: ["astrid"] }),
    person("emil", { parents: ["kari"] }),
  );
  await updatePerson(store, "kari", { parents: ["astrid", "odd"] }, ODD);
  assertEquals((await relations(store, "kari")).parents, ["astrid", "odd"]);
  assertEquals(
    await refusal(store, "kari", { parents: ["astrid", "odd", "emil"] }),
    "validation.relation.tooMany",
  );
  assertEquals(await refusal(store, "kari", { parents: ["kari"] }), "validation.relation.self");
  assertEquals(await refusal(store, "kari", { partners: ["kari"] }), "validation.relation.self");
  assertEquals(await refusal(store, "kari", { parents: ["emil"] }), "validation.relation.loop");
  assertEquals(await refusal(store, "astrid", { parents: ["emil"] }), "validation.relation.loop");
  assertEquals(
    await refusal(store, "kari", { parents: ["nobody"] }),
    "validation.relation.unknown",
  );
  assertEquals(
    await refusal(store, "kari", { parents: "astrid" as never }),
    "validation.relation.unknown",
  );
  assertEquals((await relations(store, "kari")).parents, ["astrid", "odd"]);
});

Deno.test("two saves at once can't make a loop or half a partnership", async () => {
  for (let round = 0; round < 5; round++) {
    const store = await family(person("astrid"), person("odd"), person("emil"));
    await Promise.allSettled([
      updatePerson(store, "astrid", { parents: ["odd"] }, ODD),
      updatePerson(store, "odd", { parents: ["emil"] }, ODD),
      updatePerson(store, "emil", { parents: ["astrid"] }, ODD),
    ]);
    const stored = await store.listPeople();
    assertEquals(stored.filter((one) => one.parents).length, 2, "the last one is refused");

    await Promise.allSettled([
      updatePerson(store, "astrid", { partners: ["emil"] }, ODD),
      updatePerson(store, "odd", { partners: ["emil"] }, ODD),
      updatePerson(store, "emil", { notes: "ny" }, ODD),
    ]);
    const [partner] = (await relations(store, "emil")).partners;
    assertEquals((await relations(store, "emil")).partners.length, 1);
    assertEquals((await relations(store, partner)).partners, ["emil"]);
    assertEquals((await store.getPerson("emil"))?.notes, "ny");
  }
});

Deno.test("a relative who is missing is added in the same save, in the same branch", async () => {
  const store = await family(person("astrid"));
  const emil = await addPerson(store, {
    name: "Emil",
    affiliation: "no",
    parents: ["astrid", { name: " Halvor " }],
    partners: [{ name: "Åse" }],
  }, ODD);
  const people = new Map((await store.listPeople()).map((one) => [one.name, one]));
  assertEquals(emil.parents, ["astrid", people.get("Halvor")!.id]);
  assertEquals(people.get("Åse")?.partners, [emil.id]);
  assertEquals(people.get("Halvor")?.affiliation, "no");

  // Refused as a whole: nobody is left behind.
  assertEquals(
    await refusal(store, "astrid", { partners: [{ name: " " }] }),
    "validation.nameRequired",
  );
  assertEquals((await store.listPeople()).length, 4);
});

Deno.test("fields left out keep the relations, and so does the admin table", async () => {
  const store = await family(
    person("astrid", { partners: ["odd"] }),
    person("odd", { partners: ["astrid"] }),
    person("emil", { parents: ["astrid", "odd"] }),
  );
  await updatePerson(store, "emil", { name: "Emil B" }, ODD);
  assertEquals((await relations(store, "emil")).parents, ["astrid", "odd"]);
  await applyPeople(
    store,
    (await store.listPeople()).map(({ parents: _, partners: __, ...row }) => row),
    ADMIN,
  );
  assertEquals((await relations(store, "emil")).parents, ["astrid", "odd"]);
  assertEquals((await relations(store, "odd")).partners, ["astrid"]);
});

/** Halvor is on Kari's own list, and related to three people in the branch. */
const HIDDEN = () => [
  person("astrid", { partners: ["halvor"] }),
  person("emil", { parents: ["halvor", "astrid"] }),
  person("liv", { partners: ["halvor"] }),
  person("tor"),
  person("halvor", { affiliation: "list-kari", partners: ["astrid", "liv"], parents: ["tor"] }),
];

Deno.test("relations to someone the editor can't see survive every kind of save", async () => {
  const store = await family(...HIDDEN());
  // Untouched, sent back as Odd sees them, emptied, and replaced.
  await updatePerson(store, "emil", { notes: "a" }, ODD);
  assertEquals((await relations(store, "emil")).parents, ["halvor", "astrid"]);
  await updatePerson(store, "emil", { parents: ["astrid"] }, ODD);
  assertEquals((await relations(store, "emil")).parents, ["halvor", "astrid"]);
  await updatePerson(store, "emil", { parents: [] }, ODD);
  assertEquals((await relations(store, "emil")).parents, ["halvor"]);
  const seen = await updatePerson(store, "emil", { parents: ["liv", "tor"] }, ODD);
  assertEquals(seen.parents, ["liv", "tor"], "room for two, whatever else is there");
  assertEquals((await relations(store, "emil")).parents, ["halvor", "liv", "tor"]);

  await updatePerson(store, "astrid", { partners: ["tor"] }, ODD);
  assertEquals((await relations(store, "astrid")).partners, ["halvor", "tor"]);
  assertEquals((await relations(store, "halvor")).partners, ["astrid", "liv"]);

  // Liv has a partner Odd can't see, so to him she is free to choose.
  await updatePerson(store, "tor", { partners: ["liv"] }, ODD);
  assertEquals((await relations(store, "liv")).partners, ["halvor", "tor"]);

  // Guessing the id reveals nothing: the same answer as for someone who doesn't exist.
  for (const id of ["emil", "tor"]) {
    assertEquals(
      await refusal(store, id, { parents: ["halvor"] }),
      await refusal(store, id, { parents: ["nobody"] }),
    );
  }
  // Tor is above Halvor, who is above Emil. Odd is refused without the reason.
  assertEquals(await refusal(store, "tor", { parents: ["emil"] }), "validation.relation.loop");
  await updatePerson(store, "emil", { parents: [] }, ODD);
  assertEquals(await refusal(store, "tor", { parents: ["emil"] }), "generic");

  // Kari sees them all, and can take one away.
  await updatePerson(store, "astrid", { partners: [] }, KARI);
  assertEquals((await relations(store, "halvor")).partners, ["liv"]);
});

Deno.test("someone deleted leaves no trace, and has their family back if restored", async () => {
  const store = await family(person("astrid", { partners: ["odd"] }), person("emil"));
  const odd = person("odd", { partners: ["astrid"] });
  const seen = await updatePerson(store, "astrid", { notes: "a" }, ODD);
  assert(!("partners" in seen));
  await store.upsertPerson(odd);
  assertEquals((await relations(store, "astrid")).partners, ["odd"]);
});

Deno.test("partnerWrites: bringing back an older copy brings the other half along", async () => {
  const store = await family(
    person("astrid", { partners: ["emil"] }),
    person("emil", { partners: ["astrid"] }),
    person("odd"),
  );
  await store.updatePeople((people) => {
    const current = people.get("astrid")!;
    const older = person("astrid", { partners: ["odd"] });
    return [older, ...partnerWrites(people, current, older)];
  });
  assertEquals((await relations(store, "emil")).partners, []);
  assertEquals((await relations(store, "odd")).partners, ["astrid"]);
});

function ctx(path: string, viewer: string, method = "GET", body?: unknown) {
  const req = new Request(`http://localhost${path}`, {
    method,
    headers: { cookie: `family_viewer=${viewer}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { req, url: new URL(req.url), params: {}, state: { locale: "nb" } } as never;
}

Deno.test("pages, answers, feed and print never hint at a relative out of reach", async () => {
  try {
    const store = await getStore();
    await store.setGroups(GROUPS);
    for (const one of HIDDEN()) await store.upsertPerson(one);
    for (const viewer of [KARI, ODD, ADMIN]) await addMember(store, viewer);
    await setOwnPerson(store, KARI, "halvor");

    const data = (page: unknown) => {
      assert(!(page instanceof Response));
      return JSON.stringify((page as { data: unknown }).data);
    };
    const everything = async (viewer: string) => [
      data(await calendarRoute.handlers.GET(ctx("/calendar/", viewer))),
      data(await printRoute.handlers.GET(ctx("/calendar/print?remembrances=1", viewer))),
      data(await recallRoute.handlers.GET(ctx("/recall/", viewer))),
      await (await peopleRoute.handler.PATCH(
        ctx("/api/people", viewer, "PATCH", { id: "emil", person: { notes: viewer } }),
      )).text(),
      await (await peopleRoute.handler.PUT(
        ctx("/api/people", viewer, "PUT", {
          person: { name: "Ny", affiliation: "no", parents: ["astrid"] },
        }),
      )).text(),
      await buildFeed(
        store,
        feedOptionsForViewer((await store.getViewer(viewer))!, await store.listGroups()),
      ),
    ];
    for (const text of await everything("odd")) {
      assert(text.includes("Astrid") && !/halvor/i.test(text), text);
    }
    const admin = data(await adminPeopleRoute.handlers.GET(ctx("/admin/people/", "admin")));
    assert(admin.includes("Astrid") && !/halvor/i.test(admin), admin);
    const table = await peopleRoute.handler.POST(
      ctx("/api/people", "admin", "POST", { people: [person("astrid"), person("emil")] }),
    );
    assertEquals(table.status, 200);
    assert(!/halvor/i.test(await table.text()));

    // The same relations are there for someone who can see him.
    const [calendar] = await everything("kari");
    assert(calendar.includes('"parents":["halvor","astrid"]'), calendar);
  } finally {
    await closeStoreForTests();
  }
});

Deno.test("«Dette er meg» links to someone you can see, and only while you can", async () => {
  try {
    const store = await getStore();
    await store.setGroups(GROUPS);
    for (const one of HIDDEN()) await store.upsertPerson(one);
    for (const viewer of [KARI, ODD]) await addMember(store, viewer);
    const choose = async (viewer: string, personId: unknown) =>
      (await meRoute.handler.POST(ctx("/api/me", viewer, "POST", { personId }))).status;
    const me = async (viewer: string) => {
      const page = await calendarRoute.handlers.GET(ctx("/calendar/", viewer));
      assert(!(page instanceof Response));
      return page.data.me;
    };
    assertEquals(await me("odd"), null);
    assertEquals(await choose("nobody", "emil"), 401);
    assertEquals(await choose("odd", "halvor"), 400);
    assertEquals(await choose("odd", 7), 400);
    assertEquals(await choose("odd", "emil"), 200);
    assertEquals(await me("odd"), "emil");
    await store.updateViewer("odd", (current) => ({ ...current, follow: [] }));
    assertEquals(await me("odd"), null);
    assertEquals(await choose("odd", null), 200);
    assert(!("personId" in (await store.getViewer("odd"))!));
  } finally {
    await closeStoreForTests();
  }
});
