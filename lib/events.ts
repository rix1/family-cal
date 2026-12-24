import type { CalEvent, Country, EventKind, FamilyEvent, PartialDate, Person } from "./model.ts";
import { compactDate, occurrenceInYear, osloToday, splitDate } from "./dates.ts";
import { holidayNameKey, holidaysForYears } from "./holidays.ts";
import { DEFAULT_LOCALE, type Locale, translate } from "./i18n.ts";

const FLAGS: Record<Country, string> = { NO: "🇳🇴", DK: "🇩🇰" };

/**
 * Reminder policy by event kind. This is the seam for per-viewer reminder
 * preferences later; for now these are the shared defaults.
 *
 * Triggers are relative to an all-day event anchored at 00:00, so `-PT15H`
 * fires at ~09:00 the day before (never midnight). Birthdays remind; the rest
 * stay quiet by default.
 */
export const reminderDefaults: Record<string, string[]> = {
  birthday: ["-PT15H"],
  memorial: [],
  holiday: [],
  occasion: ["-PT15H"],
};

/** Anchor year for recurring events whose real year is unknown. */
const UNKNOWN_YEAR_ANCHOR = 1900;

/** Inclusive range of years that explicitly dated entries are written out for. */
export interface YearWindow {
  startYear: number;
  endYear: number;
}

const LEAP_DAY_YEARS_BACK = 1;
const LEAP_DAY_YEARS_AHEAD = 10;

/** The years 29 February entries are written out for, around `now`. */
export function leapDayWindow(now = new Date()): YearWindow {
  const { year } = osloToday(now);
  return { startYear: year - LEAP_DAY_YEARS_BACK, endYear: year + LEAP_DAY_YEARS_AHEAD };
}

/**
 * The entries for one yearly date: normally a single recurring event.
 *
 * 29 February can't be one. By the standard a plain yearly rule skips ordinary
 * years, and what could say "28 February then" (`BYMONTHDAY=-1`, or a list of
 * `RDATE`s) is a corner of it that calendar apps support unevenly. So each year
 * becomes an ordinary dated entry, the way holidays already are, over
 * a window that moves along as the app refreshes its subscription. The entry on
 * the original date keeps the UID the recurring event had.
 */
function yearlyEntries(
  id: string,
  date: PartialDate | null,
  entry: Omit<CalEvent, "uid" | "start" | "recurring">,
  leapDays: YearWindow,
): CalEvent[] {
  const parts = splitDate(date);
  if (!parts) return [];
  const { year, month, day } = parts;
  const uid = `${id}@family-cal`;
  if (month !== 2 || day !== 29) {
    const start = { year: year ?? UNKNOWN_YEAR_ANCHOR, month, day };
    return [{ uid, ...entry, start, recurring: true }];
  }

  const out: CalEvent[] = [];
  if (year !== null) {
    out.push({ uid, ...entry, start: { year, month, day }, recurring: false });
  }
  for (let y = leapDays.startYear; y <= leapDays.endYear; y++) {
    const occurrence = splitDate(occurrenceInYear(date, y));
    if (!occurrence || y === year) continue;
    // A "." never occurs in a generated id, so this can't match another entry's UID.
    out.push({
      uid: `${id}.${y}@family-cal`,
      ...entry,
      start: { year: y, month: occurrence.month, day: occurrence.day },
      recurring: false,
    });
  }
  return out;
}

/**
 * Birthday events (yearly). Summaries deliberately omit the age: a
 * single RRULE event has one title for all years, and age changes annually —
 * the rich web view computes age/"would have turned". Deceased people get a
 * memorial-flavored title instead of being dropped.
 */
export function birthdayEvents(
  people: Person[],
  leapDays = leapDayWindow(),
  locale: Locale = DEFAULT_LOCALE,
): CalEvent[] {
  return people.flatMap((person) => {
    const deceased = Boolean(person.died);
    return yearlyEntries(`bday-${person.id}`, person.born, {
      summary: deceased
        ? `🕯️ ${translate(locale, "feed.birthdayOfDeceased", { name: person.name })}`
        : `🎂 ${person.name}`,
      description: person.notes || undefined,
      reminders: deceased ? [] : reminderDefaults.birthday,
      categories: [translate(locale, "calendar.birthday")],
    }, leapDays);
  });
}

/* Feed/export titles keep a type prefix so events stay recognizable inside
   Google/Apple calendars; the in-app UI itself renders no emoji. */
const OCCASION_ICONS: Record<EventKind, string> = {
  wedding: "💍",
  baptism: "🎉",
  confirmation: "🎉",
  other: "🎉",
};

/** Explicit life events (weddings, baptisms, ...), all yearly. */
export function occasionEvents(
  events: FamilyEvent[],
  leapDays = leapDayWindow(),
  locale: Locale = DEFAULT_LOCALE,
): CalEvent[] {
  return events.flatMap((event) => {
    const kind = translate(
      locale,
      event.kind === "other" ? "eventKind.generic" : `eventKind.${event.kind}`,
    );
    const title = event.kind === "other"
      ? event.title
      : `${event.title} (${kind.toLocaleLowerCase(locale)})`;
    return yearlyEntries(`event-${event.id}`, event.date, {
      summary: `${OCCASION_ICONS[event.kind]} ${title}`,
      description: event.notes || undefined,
      reminders: reminderDefaults.occasion,
      categories: [kind],
    }, leapDays);
  });
}

/** Death-anniversary remembrances (yearly), one per person with a death date. */
export function memorialEvents(
  people: Person[],
  leapDays = leapDayWindow(),
  locale: Locale = DEFAULT_LOCALE,
): CalEvent[] {
  return people.flatMap((person) =>
    yearlyEntries(`memorial-${person.id}`, person.died, {
      summary: `🕯️ ${translate(locale, "calendar.inMemoryOf", { name: person.name })}`,
      reminders: reminderDefaults.memorial,
      categories: [translate(locale, "feed.remembrance")],
    }, leapDays)
  );
}

/**
 * Holiday events for a window of years. These are NOT recurring: Easter-relative
 * dates move every year, so each occurrence is an explicit dated event.
 */
export function holidayEvents(
  startYear: number,
  endYear: number,
  countries: Country[] = ["NO", "DK"],
  locale: Locale = DEFAULT_LOCALE,
): CalEvent[] {
  return holidaysForYears(startYear, endYear, countries).map((h) => {
    const flags = h.countries.map((c) => FLAGS[c]).join("");
    return {
      uid: `holiday-${compactDate(h.date)}-${h.key}@family-cal`,
      summary: `${flags} ${translate(locale, holidayNameKey(h))}`,
      start: h.date,
      recurring: false,
      reminders: reminderDefaults.holiday,
      categories: [translate(locale, "calendar.holiday"), ...h.countries],
    } satisfies CalEvent;
  });
}
