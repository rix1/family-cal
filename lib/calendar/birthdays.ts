import { splitDate } from "@/lib/dates.ts";
import type { BirthdayEvent, CalendarEvent } from "@/lib/calendar/events.ts";
import type { ViewPerson } from "@/lib/view_data.ts";

/** Birthdays to celebrate: those of the living. */
function celebrations(events: CalendarEvent[]): BirthdayEvent[] {
  return events.filter((event): event is BirthdayEvent =>
    event.type === "birthday" && !event.person.died
  );
}

/**
 * The next `count` birthdays after today, each person once: a small family runs
 * out of people before it runs out of dates. `events` must be date-sorted.
 */
export function upcomingBirthdays(
  events: CalendarEvent[],
  todayKey: string,
  count: number,
): BirthdayEvent[] {
  const next = new Map<string, BirthdayEvent>();
  for (const event of celebrations(events)) {
    if (next.size === count) break;
    if (event.date > todayKey && !next.has(event.person.id)) next.set(event.person.id, event);
  }
  return [...next.values()];
}

/** The last `count` birthdays from `sinceKey` up to today, latest first; being born isn't one. */
export function recentBirthdays(
  events: CalendarEvent[],
  sinceKey: string,
  todayKey: string,
  count: number,
): BirthdayEvent[] {
  return celebrations(events)
    .filter((event) => event.date >= sinceKey && event.date < todayKey && event.age !== 0)
    .slice(-count)
    .reverse();
}

/**
 * The living whose birthday we don't know, an impossible stored date included.
 * A day without a year is a known birthday.
 */
export function missingBirthdays(people: ViewPerson[]): ViewPerson[] {
  return people.filter((person) => !person.died && !splitDate(person.date));
}
