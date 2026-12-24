import { firstOfMonthOffset, toKey } from "@/lib/calendar/dates.ts";
import type { CalendarEvent } from "@/lib/calendar/events.ts";

/** The rendered stretch of months, counted from the current one. */
export interface MonthWindow {
  /** Offset of the first month: 0 is this month, negative is the past. */
  first: number;
  count: number;
}

export interface TimelineMonth {
  /** `YYYY-MM` */
  key: string;
  date: Date;
  days: [date: string, events: CalendarEvent[]][];
}

/**
 * Group date-sorted events into the months of the window, leaving out empty
 * months. The current month is always there, with a slot for today. It starts
 * at today until past months are loaded; after that it is shown in full.
 */
export function timelineMonths(
  events: CalendarEvent[],
  window: MonthWindow,
  today: Date,
): TimelineMonth[] {
  const todayKey = toKey(today);
  const months: TimelineMonth[] = [];
  for (let offset = window.first; offset < window.first + window.count; offset++) {
    const date = firstOfMonthOffset(today, offset);
    const key = toKey(date).slice(0, 7);
    const byDay = new Map<string, CalendarEvent[]>();
    if (offset === 0) byDay.set(todayKey, []);
    for (const event of events) {
      if (event.date.slice(0, 7) !== key) continue;
      if (offset === 0 && window.first === 0 && event.date < todayKey) continue;
      const day = byDay.get(event.date);
      if (day) day.push(event);
      else byDay.set(event.date, [event]);
    }
    if (!byDay.size) continue;
    months.push({
      key,
      date,
      // Today was seeded first; sort so it lands in date order.
      days: [...byDay].sort((a, b) => a[0].localeCompare(b[0])),
    });
  }
  return months;
}
