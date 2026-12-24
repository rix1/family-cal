import type { CalDate, PartialDate } from "./model.ts";

/** English month names, indexed 0-11. Use `MONTH_NAMES[month - 1]` for 1-12. */
export const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const monthNameCache = new Map<string, string[]>();

/**
 * Month names for a BCP-47 locale, indexed 0-11 — Intl gives each language its
 * native style (nb-NO: lowercase "januar", short "jan."). Cached per locale.
 */
export function localizedMonthNames(locale: string, style: "long" | "short" = "long"): string[] {
  const cacheKey = `${locale}:${style}`;
  let names = monthNameCache.get(cacheKey);
  if (!names) {
    const format = new Intl.DateTimeFormat(locale, { month: style });
    names = Array.from({ length: 12 }, (_, month) => format.format(new Date(2000, month, 15)));
    monthNameCache.set(cacheKey, names);
  }
  return names;
}

export function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Older than anyone the family has dates for; catches a slipped digit. */
const MIN_YEAR = 1700;

export interface DateParts {
  /** Null when only the month and day are known. */
  year: number | null;
  month: number;
  day: number;
}

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

/** Days in a month; without a year, February counts 29 so a leap-day birthday stays possible. */
export function daysInMonth(month: number, year: number | null): number {
  if (month === 2) return year === null || isLeapYear(year) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/**
 * Parse a stored `YYYY-MM-DD` or `MM-DD` into its parts. Null for anything that
 * isn't a day on the calendar or has an absurd year, so a bad date from old data
 * is treated as unknown rather than reaching a view or the calendar feed.
 */
export function splitDate(date: PartialDate | null | undefined): DateParts | null {
  const match = date?.match(/^(?:(\d{4})-)?(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = match[1] === undefined ? null : Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year !== null && year < MIN_YEAR) return null;
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(month, year)) return null;
  return { year, month, day };
}

export function dateKey(date: CalDate): string {
  return `${String(date.year).padStart(4, "0")}-${pad2(date.month)}-${pad2(date.day)}`;
}

// --- Today ---

const osloFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Oslo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** `YYYY-MM-DD` in Europe/Oslo. The family's "today", whatever zone the code runs in. */
export function osloTodayKey(now = new Date()): string {
  return dateKey(osloToday(now));
}

/** Calendar date in Europe/Oslo for an instant. */
export function osloToday(now = new Date()): CalDate {
  // By part, since the order and separators of a formatted date vary by browser.
  const parts = osloFormatter.formatToParts(now);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { year: part("year"), month: part("month"), day: part("day") };
}

const osloHourFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Oslo",
  hour: "2-digit",
  hourCycle: "h23",
});

/** The hour of the day in Europe/Oslo, 0–23. */
export function osloHour(now = new Date()): number {
  return Number(osloHourFormatter.format(now));
}

// --- Yearly occurrences ---

/** The day a yearly date falls on in `year`: 29 February becomes 28 in ordinary years. */
export function observedDay(date: { month: number; day: number }, year: number): number {
  return Math.min(date.day, daysInMonth(date.month, year));
}

/**
 * Where a birthday, remembrance or yearly event falls in `year`, as
 * `YYYY-MM-DD`. Null before the date itself, or when it isn't a real date.
 */
export function occurrenceInYear(
  date: PartialDate | null | undefined,
  year: number,
): string | null {
  const parts = splitDate(date);
  if (!parts || (parts.year !== null && year < parts.year)) return null;
  return dateKey({ year, month: parts.month, day: observedDay(parts, year) });
}

/** The first yearly occurrence on or after `today` (`YYYY-MM-DD`). */
export function nextOccurrence(
  date: PartialDate | null | undefined,
  today: string,
): string | null {
  const parts = splitDate(date);
  if (!parts) return null;
  const year = Math.max(Number(today.slice(0, 4)), parts.year ?? 0);
  const occurrence = occurrenceInYear(date, year);
  return occurrence && occurrence >= today ? occurrence : occurrenceInYear(date, year + 1);
}

// --- Validation, shared by the forms and the server ---

/** How far ahead an event may be planned. */
const MAX_YEARS_AHEAD = 10;

/** Each problem has a `validation.date.<problem>` message in the translation files. */
export type DateProblem =
  | "incomplete"
  | "unreal"
  | "yearMissing"
  | "yearRange"
  | "future"
  | "beforeBirth";

export type DateKind = "birth" | "death" | "event";

/**
 * What is wrong with a date someone entered, or null when it is fine. Only a
 * birth date may leave the year out, and only an event may lie in the future.
 */
export function dateProblem(value: string, kind: DateKind, today: string): DateProblem | null {
  if (!/^(\d{4}-)?\d{2}-\d{2}$/.test(value)) return "incomplete";
  if (value.length === 10 && Number(value.slice(0, 4)) < MIN_YEAR) return "yearRange";
  const parts = splitDate(value);
  if (!parts) return "unreal";
  if (parts.year === null) return kind === "birth" ? null : "yearMissing";
  if (kind === "event") {
    return parts.year > Number(today.slice(0, 4)) + MAX_YEARS_AHEAD ? "yearRange" : null;
  }
  return value > today ? "future" : null;
}

/** True when both dates are complete and the death comes before the birth. */
export function diedBeforeBorn(
  born: string | null | undefined,
  died: string | null | undefined,
): boolean {
  return splitDate(born)?.year != null && splitDate(died)?.year != null && died! < born!;
}

/** What a day / month / year field holds while someone is typing. */
export interface DateEntry {
  day: string;
  month: string;
  year: string;
}

/**
 * Fill the field from a stored date. An impossible stored date keeps its
 * pieces, so the person correcting it sees what was there.
 */
export function toDateEntry(value: string | null | undefined): DateEntry {
  const match = value?.match(/^(?:(\d{4})-)?(\d{2})-(\d{2})$/);
  if (!match) return { day: "", month: "", year: "" };
  const month = Number(match[2]);
  return {
    day: String(Number(match[3])),
    month: month >= 1 && month <= 12 ? String(month) : "",
    year: match[1] ?? "",
  };
}

/** The date a field holds ("" when left empty) and what is wrong with it, if anything. */
export function readDateEntry(
  entry: DateEntry,
  kind: DateKind,
  today: string,
): { value: string; problem: DateProblem | null } {
  const day = entry.day.trim();
  const month = entry.month.trim();
  const year = entry.year.trim();
  if (!day && !month && !year) return { value: "", problem: null };
  if (!day || !month) return { value: "", problem: "incomplete" };
  if (!/^\d{1,2}$/.test(day)) return { value: "", problem: "unreal" };
  if (year && !/^\d{4}$/.test(year)) return { value: "", problem: "yearRange" };
  const value = `${year ? `${year}-` : ""}${pad2(Number(month))}-${pad2(Number(day))}`;
  return { value, problem: dateProblem(value, kind, today) };
}

/** Add `delta` days to a calendar date using UTC arithmetic (DST-safe). */
export function addDays(date: CalDate, delta: number): CalDate {
  const dt = new Date(Date.UTC(date.year, date.month - 1, date.day));
  dt.setUTCDate(dt.getUTCDate() + delta);
  return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1, day: dt.getUTCDate() };
}

/**
 * Completed years at `at`, or null unless both are full dates in order. Someone
 * born 29 February turns a year older on the 28th in ordinary years, the day
 * the calendar shows.
 */
export function ageAtDate(
  born: string | null | undefined,
  at: string | null | undefined,
): number | null {
  const birthYear = splitDate(born)?.year;
  const atYear = splitDate(at)?.year;
  if (birthYear == null || atYear == null) return null;
  const birthday = occurrenceInYear(born, atYear);
  if (!birthday) return null;
  const age = atYear - birthYear - (at! < birthday ? 1 : 0);
  return age >= 0 ? age : null;
}

/** `YYYYMMDD` for an all-day DATE value. */
export function compactDate(date: CalDate): string {
  return dateKey(date).replaceAll("-", "");
}

/** `YYYYMMDDTHHMMSSZ` UTC timestamp for DTSTAMP. */
export function compactStampUTC(when: Date): string {
  return (
    `${when.getUTCFullYear()}${pad2(when.getUTCMonth() + 1)}${pad2(when.getUTCDate())}` +
    `T${pad2(when.getUTCHours())}${pad2(when.getUTCMinutes())}${pad2(when.getUTCSeconds())}Z`
  );
}

/**
 * Localized "2 hours ago" for an ISO timestamp, in the largest unit that reads
 * naturally (minutes → months). `locale` is a BCP-47 tag (see `dateLocale()`).
 */
export function relativeTime(iso: string, now: Date, locale: string): string {
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const minutes = Math.round((new Date(iso).getTime() - now.getTime()) / 60000);
  if (Math.abs(minutes) < 60) return rtf.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return rtf.format(hours, "hour");
  const days = Math.round(hours / 24);
  if (Math.abs(days) < 7) return rtf.format(days, "day");
  if (Math.abs(days) < 35) return rtf.format(Math.round(days / 7), "week");
  return rtf.format(Math.round(days / 30), "month");
}

const LETTERS: Record<string, string> = { "æ": "ae", "ø": "oe", "å": "aa", "ä": "ae", "ö": "oe" };

/**
 * ASCII key for a name: "Bø" is "boe", "Bå" is "baa". For making new keys and
 * ids only. Stored keys stay as they were made, so never look one up by
 * slugging a label again.
 */
export function slug(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[æøåäö]/g, (letter) => LETTERS[letter])
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "x";
}
