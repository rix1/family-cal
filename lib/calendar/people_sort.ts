import { pad2, splitDate } from "@/lib/dates.ts";
import type { ViewPerson } from "@/lib/view_data.ts";

export const PEOPLE_ORDERS = ["name", "date", "age"] as const;

export interface PeopleSort {
  by: typeof PEOPLE_ORDERS[number];
  /** The other way around: Å to A, December to January, oldest first. */
  reversed: boolean;
}

/** Choosing an order starts it the usual way; choosing it again turns it around. */
export function nextSort(current: PeopleSort, by: PeopleSort["by"]): PeopleSort {
  return { by, reversed: current.by === by && !current.reversed };
}

/** Text that sorts by day of the year, or from youngest to oldest; null when not known. */
function sortKey(person: ViewPerson, by: "date" | "age"): string | null {
  const born = splitDate(person.date);
  if (!born) return null;
  const day = `${pad2(born.month)}-${pad2(born.day)}`;
  if (by === "date") return day;
  return born.year ? `${String(born.year).padStart(4, "0")}-${day}` : null;
}

/**
 * People in the order asked for. Those whose birthday or birth year is unknown
 * come last either way, and people who are alike go by name.
 */
export function sortPeople(people: ViewPerson[], { by, reversed }: PeopleSort): ViewPerson[] {
  const byName = (a: ViewPerson, b: ViewPerson) => a.name.localeCompare(b.name, "nb");
  if (by === "name") {
    return people.toSorted((a, b) => reversed ? byName(b, a) : byName(a, b));
  }
  // The youngest has the latest birth date, so age runs against the calendar.
  const direction = (by === "age") === reversed ? 1 : -1;
  return people
    .map((person) => ({ person, key: sortKey(person, by) }))
    .sort((a, b) => {
      if (a.key === b.key) return byName(a.person, b.person);
      if (a.key === null) return 1;
      if (b.key === null) return -1;
      return a.key < b.key ? -direction : direction;
    })
    .map(({ person }) => person);
}
