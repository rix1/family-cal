import { parseDate, relativeLabel } from "@/lib/calendar/dates.ts";
import type { CalendarEvent } from "@/lib/calendar/events.ts";
import { comingMonths, timelineMonths } from "@/lib/calendar/timeline.ts";
import { setLocale } from "@/lib/i18n.ts";
import { assertEquals } from "./asserts.ts";

const event = (date: string): CalendarEvent => ({ date, type: "holiday", name: date });
const events = ["2026-03-02", "2026-04-05", "2026-04-20", "2026-07-01"].map(event);
const shape = (first: number, count: number) =>
  timelineMonths(events, { first, count }, parseDate("2026-04-10"))
    .map((month) => [month.key, ...month.days.map(([date, list]) => `${date}:${list.length}`)]);

Deno.test("timelineMonths starts at today and leaves out empty months", () => {
  assertEquals(shape(0, 4), [
    ["2026-04", "2026-04-10:0", "2026-04-20:1"],
    ["2026-07", "2026-07-01:1"],
  ]);
});

Deno.test("timelineMonths shows all of this month once the past is loaded", () => {
  assertEquals(shape(-1, 2), [
    ["2026-03", "2026-03-02:1"],
    ["2026-04", "2026-04-05:1", "2026-04-10:0", "2026-04-20:1"],
  ]);
});

Deno.test("comingMonths is a year from this month, and tells which ones are empty", () => {
  const months = comingMonths(events, parseDate("2026-04-10"));
  assertEquals(months.length, 12);
  assertEquals(months[0].key, "2026-04");
  assertEquals(months[11], { key: "2027-03", year: 2027, month: 3, offset: 11, empty: true });
  assertEquals(months.filter((month) => !month.empty).map(({ key }) => key), [
    "2026-04",
    "2026-07",
  ]);
  // This month is always in the timeline, so it can always be gone to.
  assertEquals(comingMonths([], parseDate("2026-04-10"))[0].empty, false);
});

Deno.test("relativeLabel says when in everyday words", () => {
  setLocale("nb");
  const label = (date: string) => relativeLabel(date, "2026-04-10"); // a Friday
  assertEquals(label("2026-04-10"), "i dag");
  assertEquals(label("2026-04-11"), "i morgen");
  assertEquals(label("2026-04-16"), "på torsdag");
  assertEquals(label("2026-04-17"), "om 7 dager");
  assertEquals(label("2026-05-01"), "om 3 uker");
  assertEquals(label("2026-08-10"), "om 4 måneder");
  assertEquals(label("2026-04-09"), "i går");
  assertEquals(label("2026-04-06"), "for 4 dager siden");
});
