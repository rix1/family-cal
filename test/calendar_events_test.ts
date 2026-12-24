import { missingBirthdays, recentBirthdays, upcomingBirthdays } from "@/lib/calendar/birthdays.ts";
import { formatPersonDate, parseDate } from "@/lib/calendar/dates.ts";
import {
  ageText,
  type BirthdayEvent,
  buildRawEvents,
  filterEvents,
} from "@/lib/calendar/events.ts";
import { personDetail } from "@/lib/calendar/people.ts";
import { timelineMonths } from "@/lib/calendar/timeline.ts";
import { nextOccurrence } from "@/lib/dates.ts";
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

  const defaultView = filterEvents(raw, groups, new Set(["birthday"]));
  assertEquals(
    defaultView.map((event) => `${event.type}:${event.date}`),
    ["birthday:2026-04-02"],
  );

  const withGone = filterEvents(raw, groups, new Set(["birthday", "memorial"]));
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

  const detail = personDetail(yearless, [yearless], 2026, "2026-04-01");
  assertEquals(detail.age, null);
  assertEquals(detail.next, "2027-03-30");
  assertEquals(formatPersonDate(detail.born), "30. mars");
});

Deno.test("an impossible stored date stays out of the calendar but is still readable", () => {
  const broken = { ...living, date: "1950-31-12" };
  assertEquals(buildRawEvents([broken], [], [], 2026, 2027), []);
  assertEquals(formatPersonDate(broken.date), "1950-31-12");
});

Deno.test("a 29 February birthday shows exactly once a year: timeline, today, coming up, jump", () => {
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

  const comingUp = (today: string) =>
    upcomingBirthdays(events, today, 6).map((e) => `${e.name} ${e.date}`);
  const onDay = (today: string) => events.filter((e) => e.date === today).map((e) => e.name);

  // Seen from the 28th of a leap year the birthday is still to come; from the
  // 28th of an ordinary year it is today, and the next one is a year away.
  assertEquals(onDay("2028-02-28"), []);
  assertEquals(comingUp("2028-02-28"), ["Kari 2028-02-29", "Åse 2028-02-29"]);
  assertEquals(onDay("2027-02-28"), ["Kari", "Åse"]);
  assertEquals(comingUp("2027-02-28"), ["Kari 2028-02-29", "Åse 2028-02-29"]);
  assertEquals(comingUp("2027-02-27"), ["Kari 2027-02-28", "Åse 2027-02-28"]);
  assertEquals(
    recentBirthdays(events, "2027-01-01", "2027-03-01", 4).map((e) => e.date),
    ["2027-02-28", "2027-02-28"],
  );

  // Search rows and "show in the calendar" use the next occurrence, which has
  // to be a day the timeline has a card on.
  for (const today of ["2027-01-15", "2027-02-28", "2027-03-01", "2028-02-28"]) {
    const months = timelineMonths(events, { first: 0, count: 14 }, parseDate(today));
    for (const person of everyone) {
      const next = nextOccurrence(person.date, today);
      const day = months.flatMap((month) => month.days).find(([date]) => date === next);
      assertEquals(day?.[1].some((e) => e.type === "birthday" && e.person === person), true);
    }
  }
});

Deno.test("coming up: each living person once, soonest first, not counting today", () => {
  const emil = { ...living, id: "emil", name: "Emil", date: "2015-01-10" };
  const events = buildRawEvents([living, gone, yearless, emil], [], [], 2025, 2027);
  const comingUp = (count: number) =>
    upcomingBirthdays(events, "2026-01-10", count).map((e) => `${e.name} ${e.date}`);
  assertEquals(comingUp(6), ["Odd 2026-03-30", "Liv 2026-04-02", "Emil 2027-01-10"]);
  assertEquals(comingUp(2), ["Odd 2026-03-30", "Liv 2026-04-02"]);
});

Deno.test("missing birthdays: no date or an impossible one, not a missing year or the departed", () => {
  const dates = ["", "1950-31-12", "2001-02-29", "03-30", "02-29", "1980-04-02"];
  const people = dates.map((date) => ({ ...living, id: date, date }));
  assertEquals(
    missingBirthdays([...people, { ...gone, date: "" }]).map((person) => person.date),
    ["", "1950-31-12", "2001-02-29"],
  );
});
