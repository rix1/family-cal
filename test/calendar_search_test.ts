import { buildRawEvents } from "@/lib/calendar/events.ts";
import { foldName, searchEvents, searchPeople } from "@/lib/calendar/search.ts";
import { setLocale } from "@/lib/i18n.ts";
import type { ViewPerson } from "@/lib/view_data.ts";
import { assertEquals } from "./asserts.ts";

function person(name: string, overrides: Partial<ViewPerson> = {}): ViewPerson {
  return {
    id: name.toLowerCase().replace(/\W+/g, "-"),
    name,
    date: "1980-04-02",
    type: "birthday",
    affiliation: "no",
    notes: "",
    died: "",
    ...overrides,
  };
}

const names = (people: ViewPerson[]) => people.map((p) => p.name);

Deno.test("foldName treats the spellings of a Norwegian letter alike", () => {
  assertEquals(foldName("Åse"), foldName("aase"));
  assertEquals(foldName("  BJØRN  Æ "), "bjorn ae");
});

Deno.test("searchPeople finds anyone by any part of the name, best match first", () => {
  const people = [
    person("Halvor Karlsen"),
    person("Åse Lund"),
    person("Kari Holm"),
    person("Emil Holm", { notes: "Bor hos Kari" }),
    person("Odd Berg", { date: "", died: "2001-01-01" }),
  ];
  assertEquals(names(searchPeople(people, "kar")), ["Kari Holm", "Halvor Karlsen", "Emil Holm"]);
  assertEquals(names(searchPeople(people, "ase")), ["Åse Lund"]);
  assertEquals(names(searchPeople(people, "holm kari")), ["Kari Holm"]);
  assertEquals(names(searchPeople(people, "odd")), ["Odd Berg"]);
  assertEquals(searchPeople(people, "   "), []);
});

Deno.test("searchEvents gives each holiday and family event once, at its next date", () => {
  setLocale("nb");
  const events = buildRawEvents(
    [person("Astrid Berg")],
    ["2026-05-17", "2027-05-17"].map((date) => ({ date, nameKey: "holiday.constitution-day.no" })),
    [{
      id: "bryllup",
      kind: "wedding",
      title: "Bryllupsdag i mai",
      date: "1990-05-20",
      groups: ["no"],
      notes: "",
    }],
    2026,
    2027,
  );
  assertEquals(
    searchEvents(events, "mai", "2026-05-18").map((e) => `${e.date} ${e.name}`),
    ["2026-05-20 Bryllupsdag i mai", "2027-05-17 Grunnlovsdagen 17. mai"],
  );
  assertEquals(searchEvents(events, "astrid", "2026-01-01"), []);
});
