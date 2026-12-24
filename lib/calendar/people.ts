import { ageAtDate, nextOccurrence, splitDate } from "@/lib/dates.ts";
import { dateLocale } from "@/lib/i18n.ts";
import type { Person } from "@/lib/model.ts";
import type { ViewPerson } from "@/lib/view_data.ts";

/** A person as the pages show them. Relations must already be limited to visible people. */
export function toViewPerson(person: Person): ViewPerson {
  return {
    id: person.id,
    name: person.name,
    date: person.born || "",
    type: "birthday",
    affiliation: person.affiliation,
    notes: person.notes || "",
    died: person.died || "",
    ...(person.phone ? { phone: person.phone } : {}),
    ...(person.photo ? { photo: person.photo } : {}),
    ...(person.parents ? { parents: person.parents } : {}),
    ...(person.partners ? { partners: person.partners } : {}),
  };
}

/** The names of the people with these ids, as a list to read: "Kari, Odd og Åse". */
export function namesOf(ids: string[], people: ViewPerson[]): string {
  const names = people.filter(({ id }) => ids.includes(id)).map(({ name }) => name);
  return new Intl.ListFormat(dateLocale()).format(names);
}

function birthYear(person: ViewPerson): number | null {
  return splitDate(person.date)?.year ?? null;
}

/** The age a person turns in `year`, or null when the birth year is unknown. */
export function ageOn(person: ViewPerson, year: number): number | null {
  const born = birthYear(person);
  return born === null ? null : year - born;
}

export function milestone(age: number | null): string {
  if (!Number.isFinite(age)) return "";
  if ([1, 10, 18, 20, 25, 30, 40, 50, 60, 70, 75, 80, 90, 100].includes(age!)) {
    return "major";
  }
  if (age! > 0 && age! % 10 === 0) return "major";
  if (age! > 0 && age! % 5 === 0) return "minor";
  return "";
}

export interface PersonDetail {
  next: string | null;
  nextMemorial: string | null;
  age: number | null;
  ageAtDeath: number | null;
  born: string;
  mentionedBy: { person: ViewPerson; age: number | null }[];
}

/** Everything the detail sheet shows about a person, derived from the roster. */
export function personDetail(
  person: ViewPerson,
  people: ViewPerson[],
  currentYear: number,
  todayKey: string,
): PersonDetail {
  const next = nextOccurrence(person.date, todayKey);
  const nextMemorial = nextOccurrence(person.died, todayKey);
  const age = ageOn(person, currentYear);
  const born = person.date || "Unknown";
  const ageAtDeath = ageAtDate(person.date, person.died);
  // Incoming backlinks: people whose notes @-mention this person, oldest first.
  const id = person.id.toLowerCase();
  const mentionedBy = people
    .filter((p) => {
      if (p.id.toLowerCase() === id) return false;
      const regex = /@([a-z0-9-]+)/gi;
      let match;
      while ((match = regex.exec(p.notes || "")) !== null) {
        if (match[1].toLowerCase() === id) return true;
      }
      return false;
    })
    .map((p) => ({
      person: p,
      age: ageOn(p, currentYear),
    }))
    .sort((a, b) =>
      (b.age ?? -Infinity) - (a.age ?? -Infinity) ||
      a.person.name.localeCompare(b.person.name, "nb")
    );
  return { next, nextMemorial, age, ageAtDeath, born, mentionedBy };
}
