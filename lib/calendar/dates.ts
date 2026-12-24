import { dateKey, splitDate } from "@/lib/dates.ts";
import { dateLocale, t } from "@/lib/i18n.ts";

const dayMs = 86_400_000;

export function toKey(date: Date): string {
  return dateKey({ year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() });
}

export function parseDate(key: string): Date {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, month - 1, day);
}

export function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

export function firstOfMonthOffset(today: Date, offset: number): Date {
  return new Date(today.getFullYear(), today.getMonth() + offset, 1);
}

// Locale-aware Intl formatters, cached because they run in loops
// (timeline days and months). The locale is fixed for the lifetime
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

/** "man. 15." — day column on the printed calendar */
export const dayFormat = cachedFormat({ weekday: "short", day: "numeric" });
/** "mandag" */
export const weekdayFormat = cachedFormat({ weekday: "long" });
/** "mandag 15. januar" — the front page heading */
export const longDateFormat = cachedFormat({ weekday: "long", day: "numeric", month: "long" });
/** "januar 2026" — month headings */
export const monthFormat = cachedFormat({ month: "long", year: "numeric" });
/** "15. januar 2026" */
export const fullDateFormat = cachedFormat({ day: "numeric", month: "long", year: "numeric" });
/** "15. januar" — dates without a known year */
export const dayMonthFormat = cachedFormat({ day: "numeric", month: "long" });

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

/**
 * When something is, in the words you would use to say it: "i morgen",
 * "på lørdag", "om 12 dager", "om 3 uker", "for 2 måneder siden". Weeks and
 * months are rounded, so show the exact date next to it.
 */
export function relativeLabel(dateKey: string, todayKey: string): string {
  const days = Math.round(
    (parseDate(dateKey).getTime() - parseDate(todayKey).getTime()) / dayMs,
  );
  if (days === 0) return t("calendar.rel.today");
  if (days === 1) return t("calendar.rel.tomorrow");
  if (days === -1) return t("calendar.rel.yesterday");
  if (days > 0 && days < 7) {
    return t("calendar.rel.onWeekday", { weekday: weekdayFormat().format(parseDate(dateKey)) });
  }
  const distance = Math.abs(days);
  const [unit, count] = distance < 14
    ? ["Days", distance]
    : distance < 60
    ? ["Weeks", Math.round(distance / 7)]
    : ["Months", Math.round(distance / 30.44)];
  return t(`calendar.rel.${days > 0 ? "in" : "ago"}${unit}`, { count });
}
