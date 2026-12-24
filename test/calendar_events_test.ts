import { addDays, formatPersonDate, parseDate, todayDate, toKey } from "@/lib/calendar/dates.ts";
import {
  ageText,
  type BirthdayEvent,
  buildRawEvents,
  buildTableRows,
  filterEvents,
  sortTableRows,
} from "@/lib/calendar/events.ts";
import { hasYear, personDetail } from "@/lib/calendar/people.ts";
import type { ViewPerson } from "@/lib/view_data.ts";
import { assertEquals } from "./asserts.ts";

const living: ViewPerson = {
  id: "liv",
  name: "Liv",
  date: "1980-04-02",
  type: "birthday",
  affiliation: "no",
  notes: "",
  died: "",
};

const gone: ViewPerson = {
  id: "gunnar",
  name: "Gunnar",
  date: "1930-06-05",
  type: "birthday",
  affiliation: "no",
  notes: "",
  died: "2010-09-01",
};

Deno.test("filterEvents: the memorial toggle gates deceased birthdays and remembrances", () => {
  const raw = buildRawEvents([living, gone], [], [], 2026, 2026);
  const groups = new Set(["no"]);

  const defaultView = filterEvents(raw, groups, new Set(["birthday"]), "");
  assertEquals(
    defaultView.map((event) => `${event.type}:${event.date}`),
    ["birthday:2026-04-02"],
  );

  const withGone = filterEvents(raw, groups, new Set(["birthday", "memorial"]), "");
  assertEquals(
    withGone.map((event) => `${event.type}:${event.date}`),
    ["birthday:2026-04-02", "birthday:2026-06-05", "memorial:2026-09-01"],
  );
});

const leap: ViewPerson = { ...living, id: "kari", name: "Kari", date: "2000-02-29" };
const yearless: ViewPerson = { ...living, id: "odd", name: "Odd", date: "03-30" };

Deno.test("29 February: birthdays, remembrances and events show on the 28th in ordinary years", () => {
  const remembered = { ...gone, id: "halvor", name: "Halvor", date: "", died: "2020-02-29" };
  const wedding = {
    id: "w",
    kind: "wedding",
    title: "Bryllup",
    date: "2004-02-29",
    groups: ["no"],
    notes: "",
  };
  const raw = buildRawEvents([leap, remembered], [], [wedding], 2027, 2028);
  assertEquals(
    raw.map((event) => `${event.type}:${event.date}`),
    [
      "birthday:2027-02-28",
      "memorial:2027-02-28",
      "occasion:2027-02-28",
      "birthday:2028-02-29",
      "memorial:2028-02-29",
      "occasion:2028-02-29",
    ],
  );
  assertEquals((raw[0] as BirthdayEvent).age, 27);
  assertEquals(personDetail(leap, [leap], 2027, "2027-02-01").next, "2027-02-28");
});

Deno.test("a birthday without a year: shown every year, never with an age", () => {
  const raw = buildRawEvents([yearless], [], [], 2026, 2027) as BirthdayEvent[];
  assertEquals(raw.map((event) => event.date), ["2026-03-30", "2027-03-30"]);
  assertEquals(raw.map((event) => event.age), [null, null]);
  assertEquals(ageText(raw[0], "2026-03-30"), "");

  assertEquals(hasYear(yearless), false);
  const detail = personDetail(yearless, [yearless], 2026, "2026-04-01");
  assertEquals(detail.age, null);
  assertEquals(detail.next, "2027-03-30");
  assertEquals(formatPersonDate(detail.born), "30. mars");
});

Deno.test("table: year-less birthdays sort by day of the year, and last by age", () => {
  const january = { ...living, id: "emil", name: "Emil", date: "2015-01-10" };
  const rows = buildTableRows(
    buildRawEvents([living, yearless, january], [], [], 2026, 2027),
    "2026-01-01",
  );
  const order = (key: "date" | "age", dir: 1 | -1) =>
    sortTableRows(rows, { key, dir }).map((row) => row.name);
  assertEquals(order("date", 1), ["Emil", "Odd", "Liv"]);
  assertEquals(order("date", -1), ["Liv", "Odd", "Emil"]);
  assertEquals(order("age", -1), ["Liv", "Emil", "Odd"]);
  assertEquals(order("age", 1), ["Emil", "Liv", "Odd"]);
});

Deno.test("an impossible stored date stays out of the calendar but is still readable", () => {
  const broken = { ...living, date: "1950-31-12" };
  assertEquals(buildRawEvents([broken], [], [], 2026, 2027), []);
  assertEquals(hasYear(broken), false);
  assertEquals(formatPersonDate(broken.date), "1950-31-12");
});

Deno.test("the calendar's today is the day in Oslo", () => {
  assertEquals(toKey(todayDate(new Date("2026-06-23T22:30:00Z"))), "2026-06-24");
  assertEquals(toKey(todayDate(new Date("2026-12-31T23:30:00Z"))), "2027-01-01");
});

Deno.test("a 29 February birthday shows exactly once a year: timeline, table, coming up", () => {
  const everyone = [leap, { ...leap, id: "aase", name: "Åse", date: "02-29" }];
  const events = buildRawEvents(everyone, [], [], 2024, 2032);
  for (const { id } of everyone) {
    const dates = events.filter((e) => e.type === "birthday" && e.person.id === id)
      .map((e) => e.date);
    assertEquals(dates, [
      "2024-02-29",
      "2025-02-28",
      "2026-02-28",
      "2027-02-28",
      "2028-02-29",
      "2029-02-28",
      "2030-02-28",
      "2031-02-28",
      "2032-02-29",
    ]);
  }

  // Seen from the 28th of a leap year the birthday is still to come; from the
  // 28th of an ordinary year it is today.
  for (const [today, next] of [["2028-02-28", "2028-02-29"], ["2027-02-28", "2027-02-28"]]) {
    assertEquals(
      buildTableRows(events, today).map((row) => `${row.name} ${row.nextDate}`),
      [`Kari ${next}`, `Åse ${next}`],
    );
    // "Coming up" lists the timeline's events for the next 120 days.
    const comingUp = events.filter((e) =>
      e.date >= today && e.date <= toKey(addDays(parseDate(today), 120))
    );
    assertEquals(comingUp.map((e) => `${e.name} ${e.date}`), [`Kari ${next}`, `Åse ${next}`]);
  }
});
