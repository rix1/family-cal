import {
  easterSunday,
  holidayNameKey,
  holidaysForYear,
  holidaysForYears,
} from "../lib/holidays.ts";
import { translate } from "../lib/i18n.ts";
import { assert, assertEquals } from "./asserts.ts";

Deno.test("easterSunday matches known Gregorian dates", () => {
  // Reference: well-known Western Easter dates.
  assertEquals(easterSunday(2023), { year: 2023, month: 4, day: 9 });
  assertEquals(easterSunday(2024), { year: 2024, month: 3, day: 31 });
  assertEquals(easterSunday(2025), { year: 2025, month: 4, day: 20 });
  assertEquals(easterSunday(2026), { year: 2026, month: 4, day: 5 });
  assertEquals(easterSunday(2027), { year: 2027, month: 3, day: 28 });
});

Deno.test("holidaysForYear includes fixed and movable feasts", () => {
  const h = holidaysForYear(2025);
  const find = (key: string) => h.find((x) => x.key === key);

  // Fixed
  assertEquals(find("new-year-s-day")?.date, { year: 2025, month: 1, day: 1 });
  assertEquals(find("constitution-day")?.date, { year: 2025, month: 5, day: 17 }); // NO (first match)

  // Movable (Easter 2025-04-20)
  assertEquals(find("good-friday")?.date, { year: 2025, month: 4, day: 18 });
  assertEquals(find("easter-monday")?.date, { year: 2025, month: 4, day: 21 });
  assertEquals(find("ascension-day")?.date, { year: 2025, month: 5, day: 29 });
  assertEquals(find("whit-monday")?.date, { year: 2025, month: 6, day: 9 });
});

Deno.test("holidays are sorted within a year", () => {
  const h = holidaysForYear(2026);
  for (let i = 1; i < h.length; i++) {
    const prev = h[i - 1].date;
    const cur = h[i].date;
    const prevN = prev.month * 100 + prev.day;
    const curN = cur.month * 100 + cur.day;
    assert(prevN <= curN, `holidays out of order at index ${i}`);
  }
});

Deno.test("country filter narrows the set", () => {
  const all = holidaysForYears(2025, 2025);
  const noOnly = holidaysForYears(2025, 2025, ["NO"]);
  const dkOnly = holidaysForYears(2025, 2025, ["DK"]);
  assert(noOnly.length < all.length, "NO-only should drop DK-only holidays");
  assert(dkOnly.length < all.length, "DK-only should drop NO-only holidays");
  // May 17 (NO) present in NO-only, absent in DK-only.
  assert(
    noOnly.some((h) => h.key === "constitution-day" && h.date.month === 5 && h.date.day === 17),
  );
  assert(!dkOnly.some((h) => h.date.month === 5 && h.date.day === 17));
});

Deno.test("every holiday has a name of its own in both languages", () => {
  const names = (locale: "nb" | "en") =>
    holidaysForYear(2026).map((h) => translate(locale, holidayNameKey(h)));
  assertEquals(names("nb"), [
    "1. nyttårsdag",
    "Skjærtorsdag",
    "Langfredag",
    "1. påskedag",
    "2. påskedag",
    "Arbeidernes dag",
    "Kristi himmelfartsdag",
    "Grunnlovsdagen 17. mai",
    "1. pinsedag",
    "2. pinsedag",
    "Danmarks grunnlovsdag",
    "Julaften",
    "1. juledag",
    "2. juledag",
    "Nyttårsaften",
  ]);
  assert(names("en").every((name) => !name.startsWith("holiday.")));
  assertEquals(new Set(names("en")).size, 15);
});
