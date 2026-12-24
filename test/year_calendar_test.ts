import { printableYears, yearCalendar } from "@/lib/calendar/year.ts";
import { setLocale } from "@/lib/i18n.ts";
import type { ViewEvent, ViewPerson } from "@/lib/view_data.ts";
import { assertEquals } from "./asserts.ts";

function person(name: string, date: string, died = ""): ViewPerson {
  return { id: name, name, date, died, type: "birthday", affiliation: "no", notes: "" };
}

function occasion(title: string, date: string): ViewEvent {
  return { id: title, kind: "wedding", title, date, groups: ["no"], notes: "" };
}

/** Every line of the year as it reads on paper, after its date. */
function lines(
  data: { people?: ViewPerson[]; events?: ViewEvent[] },
  year: number,
  remembrances = false,
): string[] {
  return yearCalendar({ people: [], events: [], ...data }, year, remembrances)
    .flat()
    .map((entry) => `${entry.date} ${entry.name}${entry.detail}`);
}

Deno.test("year calendar: twelve months, each with its own days in order", () => {
  const people = [person("Astrid", "1941-12-31"), person("Odd", "1950-01-20")];
  const months = yearCalendar(
    { people: [...people, person("Emil", "2017-01-03")], events: [] },
    2027,
  );
  assertEquals(months.map((entries) => entries.length), [2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
  assertEquals(months[0].map((entry) => entry.name), ["Emil", "Odd"]);
});

Deno.test("year calendar: the age they turn, and none when the birth year is unknown", () => {
  const people = [
    person("Astrid", "1941-03-02"),
    person("Kari", "06-20"),
    person("Emil", "2027-08-01"),
    person("Halvor", ""),
  ];
  assertEquals(lines({ people }, 2027), [
    "2027-03-02 Astrid fyller 86 år",
    "2027-06-20 Kari",
    "2027-08-01 Emil",
  ]);
});

Deno.test("year calendar: 29 February is on the 28th in ordinary years", () => {
  const data = {
    people: [person("Kari", "2000-02-29")],
    events: [occasion("Bryllupsdag", "2004-02-29")],
  };
  assertEquals(lines(data, 2027), [
    "2027-02-28 Kari fyller 27 år",
    "2027-02-28 Bryllupsdag, 23 år",
  ]);
  assertEquals(lines(data, 2028), [
    "2028-02-29 Kari fyller 28 år",
    "2028-02-29 Bryllupsdag, 24 år",
  ]);
});

Deno.test("year calendar: family events count years, and are absent before they happened", () => {
  const events = [occasion("Hytta", "2026-05-01"), occasion("Bryllup", "2028-05-01")];
  assertEquals(lines({ events }, 2027), ["2027-05-01 Hytta, 1 år"]);
  assertEquals(lines({ events }, 2026), ["2026-05-01 Hytta"]);
});

Deno.test("year calendar: remembrances only when asked for, and marked as quieter", () => {
  const people = [person("Astrid", "1941-03-02"), person("Halvor", "1930-04-04", "2010-09-01")];
  assertEquals(lines({ people }, 2027), ["2027-03-02 Astrid fyller 86 år"]);
  assertEquals(lines({ people }, 2027, true), [
    "2027-03-02 Astrid fyller 86 år",
    "2027-09-01 Til minne om Halvor",
  ]);
  const entries = yearCalendar({ people, events: [] }, 2027, true).flat();
  assertEquals(entries.map((entry) => entry.remembrance), [false, true]);
});

Deno.test("printable years: next year is suggested from November, by the date in Oslo", () => {
  const at = (iso: string) => printableYears(new Date(iso));
  assertEquals(at("2026-10-31T12:00:00Z"), { years: [2026, 2027], suggested: 2026 });
  assertEquals(at("2026-10-31T23:30:00Z").suggested, 2027); // already 1 November in Oslo
  assertEquals(at("2026-12-31T23:30:00Z"), { years: [2027, 2028], suggested: 2027 });
});

Deno.test("year calendar: in English the lines read as sentences too", () => {
  setLocale("en");
  try {
    assertEquals(lines({ people: [person("Astrid", "1941-03-02")] }, 2027), [
      "2027-03-02 Astrid turns 86",
    ]);
  } finally {
    setLocale("nb");
  }
});
