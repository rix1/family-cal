import { dateKey, osloTodayKey, splitDate } from "@/lib/dates.ts";
import { dateLocale, t } from "@/lib/i18n.ts";

export const dayMs = 86_400_000;

export function toKey(date: Date): string {
  return dateKey({ year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() });
}

export function parseDate(key: string): Date {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, month - 1, day);
}

/**
 * Oslo's calendar day as a `Date` at local midnight, for month arithmetic and
 * formatting. A relative abroad sees the same "today" as everyone else.
 */
export function todayDate(now = new Date()): Date {
  return parseDate(osloTodayKey(now));
}

/** Order by day of the year, ignoring the year (which may be missing). */
export function compareMonthDayKeys(a: string, b: string): number {
  return a.slice(-5).localeCompare(b.slice(-5));
}

export function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

export function firstOfMonthOffset(today: Date, offset: number): Date {
  return new Date(today.getFullYear(), today.getMonth() + offset, 1);
}

// Locale-aware Intl formatters, cached because they run in loops (heatmap
// tooltips, table rows, timeline days). The locale is fixed for the lifetime
// of a page load (the language toggle does a full reload), so one instance per
// options-set is enough in practice; the Map keys by locale to stay correct.
function cachedFormat(options: Intl.DateTimeFormatOptions): () => Intl.DateTimeFormat {
  const formatters = new Map<string, Intl.DateTimeFormat>();
  return () => {
    const locale = dateLocale();
    let format = formatters.get(locale);
    if (!format) {
      format = new Intl.DateTimeFormat(locale, options);
      formatters.set(locale, format);
    }
    return format;
  };
}

/** "15. jan." / "15 Jan" */
export const shortDateFormat = cachedFormat({ day: "numeric", month: "short" });
/** "man. 15" — timeline day column */
export const dayFormat = cachedFormat({ weekday: "short", day: "numeric" });
/** "mandag 15. januar 2026" — page header */
export const longDateFormat = cachedFormat({
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
});
/** "januar 2026" — month headings */
export const monthFormat = cachedFormat({ month: "long", year: "numeric" });
/** "15. januar 2026" */
export const fullDateFormat = cachedFormat({ day: "numeric", month: "long", year: "numeric" });
/** "15. januar" — dates without a known year */
export const dayMonthFormat = cachedFormat({ day: "numeric", month: "long" });
/** "15. jan. 2026" — table cells */
export const tableDateFormat = cachedFormat({ day: "numeric", month: "short", year: "numeric" });

export function shortDate(date: string): string {
  return shortDateFormat().format(
    new Date(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))),
  );
}

/** Render a stored date for reading: "15. januar 2026", or "15. januar" without a year. */
export function formatPersonDate(value: string | null | undefined): string {
  // "Unknown" is a stored data sentinel — compare literally, translate only the display.
  if (!value || value === "Unknown") return t("common.unknown");
  const parts = splitDate(value);
  if (!parts) return value; // impossible date from old data: show it, so it gets fixed
  const { year, month, day } = parts;
  return year === null
    ? dayMonthFormat().format(new Date(2000, month - 1, day))
    : fullDateFormat().format(new Date(year, month - 1, day));
}

export function formatTableDate(value: string): string {
  return splitDate(value)?.year != null
    ? tableDateFormat().format(parseDate(value))
    : formatPersonDate(value);
}

/** "i dag" / "om 3 dager" / "for 2 dager siden" relative to `todayKey`. */
export function relativeLabel(dateKey: string, todayKey: string): string {
  const days = Math.round(
    (parseDate(dateKey).getTime() - parseDate(todayKey).getTime()) / dayMs,
  );
  if (days === 0) return t("calendar.rel.today");
  if (days === 1) return t("calendar.rel.tomorrow");
  if (days === -1) return t("calendar.rel.yesterday");
  if (days > 0) return t("calendar.rel.inDays", { days });
  return t("calendar.rel.daysAgo", { days: Math.abs(days) });
}
