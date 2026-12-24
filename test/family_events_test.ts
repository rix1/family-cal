import { osloToday } from "@/lib/dates.ts";
import { addEvent, normalizeEvent } from "@/lib/family_events.ts";
import { occasionEvents } from "@/lib/events.ts";
import { ValidationError } from "@/lib/people.ts";
import type { FamilyEvent, Person } from "@/lib/model.ts";
import { calendarViewData } from "@/lib/view_data.ts";
import { assert, assertEquals, assertRejects } from "./asserts.ts";
import { member, memoryStore } from "./fixtures.ts";

const people: Person[] = [
  { id: "solveig", name: "Solveig", born: "1992-05-13", died: null, affiliation: "no", notes: "" },
  { id: "halvor", name: "Halvor", born: "1990-06-15", died: null, affiliation: "no", notes: "" },
];

const knownGroups = new Set(["no", "dk"]);

Deno.test("normalizeEvent validates and assigns an id", () => {
  const event = normalizeEvent(
    {
      kind: "wedding",
      title: "Bryllupsdag",
      date: "2018-08-04",
      groups: ["no", "dk"],
      notes: "@solveig og @halvor giftet seg på Hamar!",
    },
    knownGroups,
  );
  assertEquals(event.kind, "wedding");
  assertEquals(event.groups, ["no", "dk"]);
  assert(event.id.startsWith("wedding-bryllupsdag-"));

  const valid = { kind: "wedding", title: "x", date: "2018-08-04", groups: ["no"] };
  const problemWith = (input: Record<string, unknown>) => {
    try {
      normalizeEvent({ ...valid, ...input }, knownGroups);
    } catch (error) {
      if (error instanceof ValidationError) return error.key;
      throw error;
    }
  };
  assertEquals(problemWith({}), undefined);
  assertEquals(problemWith({ kind: "party" }), "validation.eventKind");
  assertEquals(problemWith({ title: "" }), "validation.titleRequired");
  assertEquals(problemWith({ groups: [] }), "validation.branchRequired");
  assertEquals(problemWith({ groups: ["nope"] }), "validation.branchUnknown");
  assertEquals(problemWith({ date: "" }), "validation.date.required");
  assertEquals(problemWith({ date: "06-27" }), "validation.date.yearMissing");
  assertEquals(problemWith({ date: "2018-8-4" }), "validation.date.incomplete");
  assertEquals(problemWith({ date: "2018-02-30" }), "validation.date.unreal");
  // A wedding can be planned, but not a lifetime ahead.
  assertEquals(problemWith({ date: `${osloToday().year + 1}-06-01` }), undefined);
  assertEquals(
    problemWith({ date: `${osloToday().year + 80}-06-01` }),
    "validation.date.yearRange",
  );
});

Deno.test("occasionEvents emits yearly recurring entries", () => {
  const event: FamilyEvent = {
    id: "w1",
    kind: "wedding",
    title: "Solveig & Halvor",
    date: "2018-08-04",
    groups: ["no"],
    notes: "Lofoten",
  };
  const [cal] = occasionEvents([event]);
  assertEquals(cal.summary, "💍 Solveig & Halvor (bryllup)");
  assertEquals(cal.start, { year: 2018, month: 8, day: 4 });
  assertEquals(cal.recurring, true);
  assertEquals(cal.description, "Lofoten");
  assertEquals(cal.categories, ["Bryllup"]);

  // "Other" says nothing the title doesn't.
  const [other] = occasionEvents([{ ...event, kind: "other", title: "Slektstreff" }]);
  assertEquals(other.summary, "🎉 Slektstreff");
});

Deno.test("calendarViewData subsets events by the viewer's groups", async () => {
  const wedding: FamilyEvent = {
    id: "w1",
    kind: "wedding",
    title: "Bryllupsdag",
    date: "2018-08-04",
    groups: ["no"],
    notes: "",
  };
  const store = await memoryStore(
    people,
    [{ key: "no", label: "Norge", color: "blue" }, { key: "dk", label: "Danmark", color: "rose" }],
    [],
    [],
    [wedding],
  );
  const noView = await calendarViewData(store, member("n", "Kari", { follow: ["no"] }));
  assertEquals(noView.events.length, 1);
  assertEquals(noView.events[0].title, "Bryllupsdag");

  const dkView = await calendarViewData(store, member("d", "Odd", { follow: ["dk"] }));
  assertEquals(dkView.events.length, 0);

  const allView = await calendarViewData(store, member("a", "Astrid"));
  assertEquals(allView.events.length, 1);
});

Deno.test("addEvent validates, stores and audits a new event", async () => {
  const store = await memoryStore(
    [],
    [{ key: "no", label: "Norge", color: "blue" }],
    [],
    [],
    [],
  );
  const { record: event } = await addEvent(
    store,
    {
      // Not part of the input type, and ignored when a client sends it anyway.
      ...{ id: "my-own-id" },
      kind: "wedding",
      title: "Bryllup",
      date: "1998-06-04",
      groups: ["no"],
      notes: "@solveig",
    },
    member("e", "Editor"),
  );
  assert(event.id.startsWith("wedding-bryllup-"));
  assertEquals((await store.listEvents()).length, 1);
  assert(
    (await store.listAudit()).some((a) => a.action === "create_event" && a.actor === "Editor"),
  );

  await assertRejects(() =>
    addEvent(
      store,
      { kind: "wedding", title: "x", date: "nope", groups: ["no"] },
      member("e", "Editor"),
    )
  );
});
