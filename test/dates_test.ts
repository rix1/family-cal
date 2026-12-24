import {
  ageAtDate,
  type DateKind,
  dateProblem,
  diedBeforeBorn,
  nextOccurrence,
  occurrenceInYear,
  osloHour,
  osloTodayKey,
  readDateEntry,
  slug,
  splitDate,
  toDateEntry,
} from "../lib/dates.ts";
import en from "../translations/en.json" with { type: "json" };
import { assert, assertEquals } from "./asserts.ts";

const TODAY = "2026-12-24";

Deno.test("ageAtDate accounts for whether the birthday occurred", () => {
  assertEquals(ageAtDate("1926-03-26", "2020-02-01"), 93);
  assertEquals(ageAtDate("1926-03-26", "2020-04-01"), 94);
});

Deno.test("ageAtDate requires full dates and rejects impossible ordering", () => {
  assertEquals(ageAtDate("03-26", "2020-04-01"), null);
  assertEquals(ageAtDate("2021-03-26", "2020-04-01"), null);
  assertEquals(ageAtDate("1950-31-12", "2020-04-01"), null);
});

Deno.test("ageAtDate: a leap-day child turns a year older on the day the calendar shows", () => {
  assertEquals(ageAtDate("2000-02-29", "2027-02-27"), 26);
  assertEquals(ageAtDate("2000-02-29", "2027-02-28"), 27);
  assertEquals(ageAtDate("2000-02-29", "2028-02-28"), 27);
  assertEquals(ageAtDate("2000-02-29", "2028-02-29"), 28);
});

Deno.test("splitDate reads full and year-less dates, and nothing that isn't a real day", () => {
  assertEquals(splitDate("1957-08-05"), { year: 1957, month: 8, day: 5 });
  assertEquals(splitDate("08-05"), { year: null, month: 8, day: 5 });
  assertEquals(splitDate("02-29"), { year: null, month: 2, day: 29 });
  assertEquals(splitDate("2000-02-29"), { year: 2000, month: 2, day: 29 });
  for (
    const bad of ["", "Unknown", "1900-02-29", "2023-04-31", "1950-31-12", "0019-05-05", "8-5"]
  ) {
    assertEquals(splitDate(bad), null, `"${bad}" should not parse`);
  }
});

Deno.test("yearly dates: 29 February shows on the 28th in ordinary years", () => {
  assertEquals(occurrenceInYear("2000-02-29", 2027), "2027-02-28");
  assertEquals(occurrenceInYear("2000-02-29", 2028), "2028-02-29");
  assertEquals(occurrenceInYear("02-29", 2027), "2027-02-28");
  assertEquals(occurrenceInYear("2000-02-29", 1999), null);
  assertEquals(occurrenceInYear("2000-02-29", 2000), "2000-02-29");
  assertEquals(occurrenceInYear("1950-31-12", 2027), null);
  assertEquals(occurrenceInYear("", 2027), null);
});

Deno.test("nextOccurrence is today or later, and never before the date itself", () => {
  assertEquals(nextOccurrence("1990-12-24", TODAY), "2026-12-24");
  assertEquals(nextOccurrence("12-23", TODAY), "2027-12-23");
  assertEquals(nextOccurrence("2000-02-29", TODAY), "2027-02-28");
  assertEquals(nextOccurrence("2029-06-01", TODAY), "2029-06-01");
  assertEquals(nextOccurrence(null, TODAY), null);
});

Deno.test("today is the day in Oslo, whatever zone the code runs in", () => {
  assertEquals(osloTodayKey(new Date("2026-06-23T21:59:59Z")), "2026-06-23");
  assertEquals(osloTodayKey(new Date("2026-06-23T22:00:00Z")), "2026-06-24");
  assertEquals(osloTodayKey(new Date("2026-12-31T23:30:00Z")), "2027-01-01");
});

Deno.test("dateProblem: rules per kind of date", () => {
  assertEquals(dateProblem(TODAY, "birth", TODAY), null);
  assertEquals(dateProblem("2026-12-25", "birth", TODAY), "future");
  assertEquals(dateProblem("2026-12-25", "death", TODAY), "future");
  assertEquals(dateProblem("2026-12-25", "event", TODAY), null);
  assertEquals(dateProblem("12-25", "birth", TODAY), null);
  assertEquals(dateProblem("12-25", "death", TODAY), "yearMissing");
  assertEquals(dateProblem("12-25", "event", TODAY), "yearMissing");
  assertEquals(dateProblem("0957-12-25", "birth", TODAY), "yearRange");
  assertEquals(dateProblem("2099-12-25", "event", TODAY), "yearRange");
  assert(diedBeforeBorn("1950-01-02", "1950-01-01"));
  assert(!diedBeforeBorn("01-02", "1950-01-01"));
});

Deno.test("the day / month / year field: reading what someone typed", () => {
  const read = (day: string, month: string, year: string, kind: DateKind = "birth") =>
    readDateEntry({ day, month, year }, kind, TODAY);

  assertEquals(read("5", "8", "1957"), { value: "1957-08-05", problem: null });
  assertEquals(read(" 05 ", "8", ""), { value: "08-05", problem: null });
  assertEquals(read("29", "2", ""), { value: "02-29", problem: null });
  assertEquals(read("", "", ""), { value: "", problem: null });
  assertEquals(read("", "", "1957").problem, "incomplete");
  assertEquals(read("5", "", "").problem, "incomplete");
  assertEquals(read("5", "8", "57").problem, "yearRange");
  assertEquals(read("5.", "8", "1957").problem, "unreal");
  assertEquals(read("0", "8", "1957").problem, "unreal");
  assertEquals(read("31", "4", "1957").problem, "unreal");
  assertEquals(read("29", "2", "2023").problem, "unreal");
  assertEquals(read("5", "8", "", "death").problem, "yearMissing");
});

Deno.test("the day / month / year field: filled from a stored date", () => {
  assertEquals(toDateEntry("1957-08-05"), { day: "5", month: "8", year: "1957" });
  assertEquals(toDateEntry("08-05"), { day: "5", month: "8", year: "" });
  assertEquals(toDateEntry(null), { day: "", month: "", year: "" });
  // What is left of an impossible date is still there to correct.
  assertEquals(toDateEntry("1950-31-12"), { day: "12", month: "", year: "1950" });
});

Deno.test("every date problem has a message", () => {
  const keys = ["incomplete", "unreal", "yearMissing", "yearRange", "future", "beforeBirth"];
  for (const key of [...keys, "required"]) {
    assert(`validation.date.${key}` in en, `missing message for ${key}`);
  }
});

Deno.test("slug keeps Norwegian names apart and leaves plain ones as they were", () => {
  assertEquals(slug("Bø"), "boe");
  assertEquals(slug("Bå"), "baa");
  assertEquals(slug("Ærlig Sørås"), "aerlig-soeraas");
  assertEquals(slug("Ba\u030a"), "baa"); // "å" typed as a + ring
  assertEquals(slug("André"), "andre");
  assertEquals(slug("Mormors side"), "mormors-side");
  assertEquals(slug("New Year's Day"), "new-year-s-day");
  assertEquals(slug("🎂"), "x");
});

Deno.test("the hour in Oslo follows summer time", () => {
  assertEquals(osloHour(new Date("2026-01-15T07:00:00Z")), 8);
  assertEquals(osloHour(new Date("2026-07-15T06:00:00Z")), 8);
  assertEquals(osloHour(new Date("2026-07-14T22:00:00Z")), 0);
  // 29 March 2026: 02:00 becomes 03:00.
  assertEquals(osloHour(new Date("2026-03-29T00:59:00Z")), 1);
  assertEquals(osloHour(new Date("2026-03-29T01:00:00Z")), 3);
});
