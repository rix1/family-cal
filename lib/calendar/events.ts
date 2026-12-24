import { occurrenceInYear, splitDate } from "@/lib/dates.ts";
import { t } from "@/lib/i18n.ts";
import type { ViewEvent, ViewHoliday, ViewPerson } from "@/lib/view_data.ts";
import { ageOn, milestone } from "@/lib/calendar/people.ts";

export type CalendarEvent =
  | {
    date: string;
    type: "birthday";
    name: string;
    person: ViewPerson;
    age: number | null;
    flare: string;
  }
  | {
    date: string;
    type: "holiday";
    name: string;
  }
  | {
    date: string;
    type: "memorial";
    name: string;
    person: ViewPerson;
  }
  | {
    date: string;
    type: "occasion";
    kind: string;
    name: string;
    occasion: ViewEvent;
    years: number | null;
  };

export type BirthdayEvent = Extract<CalendarEvent, { type: "birthday" }>;

/** Every occurrence of every event between `startYear` and `endYear`, date-sorted. */
export function buildRawEvents(
  people: ViewPerson[],
  holidays: ViewHoliday[],
  occasions: ViewEvent[],
  startYear: number,
  endYear: number,
): CalendarEvent[] {
  const out: CalendarEvent[] = [];

  for (let year = startYear; year <= endYear; year++) {
    for (const person of people) {
      const birthday = occurrenceInYear(person.date, year);
      if (birthday) {
        const age = ageOn(person, year);
        out.push({
          date: birthday,
          type: "birthday",
          name: person.name,
          person,
          age,
          flare: milestone(age),
        });
      }
      const remembrance = occurrenceInYear(person.died, year);
      if (remembrance) {
        out.push({
          date: remembrance,
          type: "memorial",
          name: t("calendar.inMemoryOf", { name: person.name }),
          person,
        });
      }
    }

    for (const occasion of occasions) {
      const date = occurrenceInYear(occasion.date, year);
      if (!date) continue;
      const since = splitDate(occasion.date)?.year ?? null;
      out.push({
        date,
        type: "occasion",
        kind: occasion.kind,
        name: occasion.title,
        occasion,
        years: since === null ? null : year - since,
      });
    }
  }

  for (const holiday of holidays) {
    const year = Number(holiday.date.slice(0, 4));
    if (year >= startYear && year <= endYear) {
      out.push({ date: holiday.date, type: "holiday", name: t(holiday.nameKey) });
    }
  }

  return out.sort(
    (a, b) => a.date.localeCompare(b.date) || a.type.localeCompare(b.type),
  );
}

/** Apply the type and group filters. */
export function filterEvents(
  rawEvents: CalendarEvent[],
  activeGroups: Set<string>,
  activeTypes: Set<string>,
): CalendarEvent[] {
  return rawEvents.filter((event) => {
    if (event.type === "holiday") return activeTypes.has("holiday");
    if (event.type === "occasion") {
      return activeTypes.has(event.kind) &&
        event.occasion.groups.some((group) => activeGroups.has(group));
    }
    if (!activeTypes.has(event.type)) return false;
    // The "gått bort" toggle (the memorial key) gates the person, not just
    // the event kind: birthdays of those who have passed ride it too.
    if (event.type === "birthday" && event.person.died && !activeTypes.has("memorial")) {
      return false;
    }
    return activeGroups.has(event.person.affiliation);
  });
}

export function ageText(event: BirthdayEvent, todayKey: string): string {
  if (!event.age) return ""; // no known year, or the day they were born
  const age = event.age;
  if (event.person.died) return t("calendar.age.wouldHaveTurned", { age });
  if (event.date < todayKey) return t("calendar.age.turned", { age });
  if (event.date === todayKey) return t("calendar.age.turnsToday", { age });
  return t("calendar.age.turns", { age });
}
