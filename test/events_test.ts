import {
  birthdayEvents,
  holidayEvents,
  leapDayWindow,
  memorialEvents,
  occasionEvents,
  reminderDefaults,
} from "../lib/events.ts";
import type { CalEvent, Person } from "../lib/model.ts";
import { compactDate } from "../lib/dates.ts";
import { assert, assertEquals } from "./asserts.ts";

const person = (over: Partial<Person>): Person => ({
  id: "x",
  name: "X",
  born: null,
  died: null,
  affiliation: "no",
  notes: "",
  ...over,
});

Deno.test("birthdayEvents: full date anchors to birth year, recurring, with reminder", () => {
  const [ev] = birthdayEvents([person({ id: "aase", name: "Åse", born: "1957-08-05" })]);
  assertEquals(ev.start, { year: 1957, month: 8, day: 5 });
  assert(ev.recurring);
  assertEquals(ev.reminders, reminderDefaults.birthday);
  assertEquals(ev.summary, "🎂 Åse");
});

Deno.test("birthdayEvents: unknown year uses the anchor and still recurs", () => {
  const [ev] = birthdayEvents([person({ id: "sverre", name: "Sverre", born: "03-30" })]);
  assertEquals(ev.start, { year: 1900, month: 3, day: 30 });
  assert(ev.recurring);
});

Deno.test("birthdayEvents: people with no date are skipped", () => {
  assertEquals(birthdayEvents([person({ born: null })]).length, 0);
});

Deno.test("birthdayEvents: deceased gets memorial title and no reminder", () => {
  const [ev] = birthdayEvents([
    person({ id: "m", name: "Mormor", born: "1926-01-16", died: "2020-02-01" }),
  ]);
  assertEquals(ev.summary, "🕯️ Mormor (bursdag)");
  assertEquals(ev.reminders, []);
});

Deno.test("memorialEvents: only for people with a death date", () => {
  const events = memorialEvents([
    person({ id: "a", name: "A", died: "2020-02-01" }),
    person({ id: "b", name: "B", died: null }),
  ]);
  assertEquals(events.length, 1);
  assertEquals(events[0].summary, "🕯️ Til minne om A");
  assertEquals(events[0].start, { year: 2020, month: 2, day: 1 });
  assert(events[0].recurring);
});

Deno.test("holidayEvents: explicit per-year occurrences, not recurring", () => {
  const events = holidayEvents(2025, 2025, ["NO"]);
  assert(events.length > 0);
  assert(events.every((e) => e.recurring === false), "holidays must not use RRULE");
  assert(events.some((e) => e.summary === "🇳🇴 Grunnlovsdagen 17. mai"));
  // Unique UIDs.
  assertEquals(new Set(events.map((e) => e.uid)).size, events.length);
});

Deno.test("29 February: one dated entry a year, on the 28th in ordinary years", () => {
  const window = { startYear: 2026, endYear: 2029 };
  const summarize = (events: CalEvent[]) =>
    events.map((e) => `${e.uid} ${compactDate(e.start)}${e.recurring ? " yearly" : ""}`);

  const born = birthdayEvents([person({ id: "kari", born: "2000-02-29" })], window);
  assertEquals(summarize(born), [
    // The birth itself keeps the UID subscribers already have.
    "bday-kari@family-cal 20000229",
    "bday-kari.2026@family-cal 20260228",
    "bday-kari.2027@family-cal 20270228",
    "bday-kari.2028@family-cal 20280229",
    "bday-kari.2029@family-cal 20290228",
  ]);
  assert(born.every((e) => e.reminders.length === 1), "every year reminds");

  // Without a year there is no first date to show, only the yearly ones.
  assertEquals(
    summarize(birthdayEvents([person({ id: "odd", born: "02-29" })], window)).length,
    4,
  );
  // Nothing before the date itself, and the first year isn't written twice.
  assertEquals(summarize(memorialEvents([person({ id: "a", died: "2028-02-29" })], window)), [
    "memorial-a@family-cal 20280229",
    "memorial-a.2029@family-cal 20290228",
  ]);
  const wedding = { kind: "wedding", title: "x", groups: ["no"], notes: "" } as const;
  assertEquals(
    summarize(
      occasionEvents([{ ...wedding, groups: ["no"], id: "w", date: "2028-02-29" }], window),
    ).length,
    2,
  );

  // The 28th itself is an ordinary date.
  assertEquals(summarize(birthdayEvents([person({ id: "b", born: "2001-02-28" })], window)), [
    "bday-b@family-cal 20010228 yearly",
  ]);
  assertEquals(leapDayWindow(new Date("2026-12-31T23:30:00Z")), { startYear: 2026, endYear: 2037 });
});

Deno.test("an impossible stored date never reaches the feed", () => {
  const broken = person({ born: "1950-31-12", died: "2023-02-31" });
  assertEquals(birthdayEvents([broken]), []);
  assertEquals(memorialEvents([broken]), []);
});

Deno.test("holiday UIDs are the ones subscribers already have, in either language", () => {
  const uids = [
    "holiday-20260101-new-year-s-day@family-cal",
    "holiday-20260402-maundy-thursday@family-cal",
    "holiday-20260403-good-friday@family-cal",
    "holiday-20260405-easter-sunday@family-cal",
    "holiday-20260406-easter-monday@family-cal",
    "holiday-20260501-labour-day@family-cal",
    "holiday-20260514-ascension-day@family-cal",
    "holiday-20260517-constitution-day@family-cal",
    "holiday-20260524-whit-sunday@family-cal",
    "holiday-20260525-whit-monday@family-cal",
    "holiday-20260605-constitution-day@family-cal",
    "holiday-20261224-christmas-eve@family-cal",
    "holiday-20261225-christmas-day@family-cal",
    "holiday-20261226-boxing-day@family-cal",
    "holiday-20261231-new-year-s-eve@family-cal",
  ];
  assertEquals(holidayEvents(2026, 2026).map((e) => e.uid), uids);
  assertEquals(holidayEvents(2026, 2026, undefined, "en").map((e) => e.uid), uids);
});
