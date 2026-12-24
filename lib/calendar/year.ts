import { buildRawEvents, type CalendarEvent } from "@/lib/calendar/events.ts";
import { osloToday } from "@/lib/dates.ts";
import { t } from "@/lib/i18n.ts";
import type { CalendarViewData } from "@/lib/view_data.ts";

/** One line on the printed calendar. */
export interface YearEntry {
  /** The day it falls on that year, `YYYY-MM-DD`. */
  date: string;
  name: string;
  /** Follows the name: " fyller 40 år", ", 12 år", or empty without a year to count from. */
  detail: string;
  /** About someone who has passed: set quieter than the rest. */
  remembrance: boolean;
}

/** The years to choose between, and the one to start with: next year from November. */
export function printableYears(now = new Date()): { years: [number, number]; suggested: number } {
  const { year, month } = osloToday(now);
  return { years: [year, year + 1], suggested: month >= 11 ? year + 1 : year };
}

function yearsText(years: number | null): string {
  if (!years || years < 0) return "";
  return `, ${years === 1 ? t("calendar.oneYear") : t("calendar.nYears", { count: years })}`;
}

function toEntry(event: CalendarEvent): YearEntry {
  const entry = { date: event.date, name: event.name, detail: "", remembrance: false };
  if (event.type === "occasion") return { ...entry, detail: yearsText(event.years) };
  if (event.type === "memorial") return { ...entry, remembrance: true };
  if (event.type === "holiday" || !event.age) return entry;
  // Always "turns", also for days already past: the sheet hangs there all year.
  return { ...entry, detail: ` ${t("print.turns", { age: event.age })}` };
}

/**
 * January to December of `year`, for paper: birthdays and family events, and
 * the days people died when `remembrances` is on. Birthdays of those who have
 * passed are left out. `data` is `calendarViewData`, so it holds only what the
 * viewer follows.
 */
export function yearCalendar(
  { people, events }: Pick<CalendarViewData, "people" | "events">,
  year: number,
  remembrances = false,
): YearEntry[][] {
  const entries = buildRawEvents(people, [], events, year, year)
    .filter((event) =>
      event.type === "memorial" ? remembrances : event.type !== "birthday" || !event.person.died
    )
    .map(toEntry);
  return Array.from(
    { length: 12 },
    (_, month) => entries.filter((entry) => Number(entry.date.slice(5, 7)) === month + 1),
  );
}
