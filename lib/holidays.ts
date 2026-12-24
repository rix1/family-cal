import type { CalDate, Country } from "./model.ts";
import { addDays } from "./dates.ts";

export interface Holiday {
  date: CalDate;
  /** Part of the UID in people's calendar apps, so a key never changes. */
  key: string;
  countries: Country[];
}

/** Translation key for a holiday's name. Both countries have a constitution day of their own. */
export function holidayNameKey(holiday: Pick<Holiday, "key" | "countries">): string {
  return holiday.key === "constitution-day"
    ? `holiday.constitution-day.${holiday.countries[0].toLowerCase()}`
    : `holiday.${holiday.key}`;
}

/**
 * Easter Sunday for a given year (Gregorian / Anonymous algorithm, Meeus).
 * Deterministic — this is why holidays need no external API.
 */
export function easterSunday(year: number): CalDate {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31); // 3 = March, 4 = April
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { year, month, day };
}

const FIXED: Array<{ month: number; day: number; key: string; countries: Country[] }> = [
  { month: 1, day: 1, key: "new-year-s-day", countries: ["NO", "DK"] },
  { month: 5, day: 1, key: "labour-day", countries: ["NO"] },
  { month: 5, day: 17, key: "constitution-day", countries: ["NO"] },
  { month: 6, day: 5, key: "constitution-day", countries: ["DK"] },
  { month: 12, day: 24, key: "christmas-eve", countries: ["DK"] },
  { month: 12, day: 25, key: "christmas-day", countries: ["NO", "DK"] },
  { month: 12, day: 26, key: "boxing-day", countries: ["NO", "DK"] },
  { month: 12, day: 31, key: "new-year-s-eve", countries: ["DK"] },
];

const EASTER_RELATIVE: Array<{ offset: number; key: string; countries: Country[] }> = [
  { offset: -3, key: "maundy-thursday", countries: ["NO", "DK"] },
  { offset: -2, key: "good-friday", countries: ["NO", "DK"] },
  { offset: 0, key: "easter-sunday", countries: ["NO", "DK"] },
  { offset: 1, key: "easter-monday", countries: ["NO", "DK"] },
  { offset: 39, key: "ascension-day", countries: ["NO", "DK"] },
  { offset: 49, key: "whit-sunday", countries: ["NO", "DK"] },
  { offset: 50, key: "whit-monday", countries: ["NO", "DK"] },
];

/** All NO/DK public holidays for one year, sorted by date. */
export function holidaysForYear(year: number): Holiday[] {
  const easter = easterSunday(year);
  const holidays: Holiday[] = [
    ...FIXED.map((h) => ({
      date: { year, month: h.month, day: h.day },
      key: h.key,
      countries: h.countries,
    })),
    ...EASTER_RELATIVE.map((h) => ({
      date: addDays(easter, h.offset),
      key: h.key,
      countries: h.countries,
    })),
  ];
  return holidays.sort(
    (a, b) => a.date.month - b.date.month || a.date.day - b.date.day || a.key.localeCompare(b.key),
  );
}

/** Holidays across an inclusive range of years, optionally filtered by country. */
export function holidaysForYears(
  startYear: number,
  endYear: number,
  countries: Country[] = ["NO", "DK"],
): Holiday[] {
  const want = new Set(countries);
  const all: Holiday[] = [];
  for (let year = startYear; year <= endYear; year++) {
    for (const h of holidaysForYear(year)) {
      if (h.countries.some((c) => want.has(c))) all.push(h);
    }
  }
  return all;
}
