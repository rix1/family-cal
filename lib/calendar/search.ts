import type { CalendarEvent } from "@/lib/calendar/events.ts";
import type { ViewPerson } from "@/lib/view_data.ts";

/** Fold case and Norwegian letters, so "ase" and "Aase" both find "Åse". */
export function foldName(text: string): string {
  return text
    .toLocaleLowerCase("nb")
    .replaceAll("ø", "o")
    .replaceAll("æ", "ae")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replaceAll("aa", "a")
    .replace(/\s+/g, " ")
    .trim();
}

/** 0 is the best match: name start, word start, inside the name, then notes. */
function matchRank(person: ViewPerson, query: string): number | null {
  const name = foldName(person.name);
  if (name.startsWith(query)) return 0;
  const words = query.split(" ");
  if (words.every((word) => ` ${name}`.includes(` ${word}`))) return 1;
  if (words.every((word) => name.includes(word))) return 2;
  if (foldName(person.notes).includes(query)) return 3;
  return null;
}

/** Everyone who matches, however far away their birthday is; best match first. */
export function searchPeople(people: ViewPerson[], text: string): ViewPerson[] {
  const query = foldName(text);
  if (!query) return [];
  return people
    .map((person) => ({ person, rank: matchRank(person, query) }))
    .filter((hit): hit is { person: ViewPerson; rank: number } => hit.rank !== null)
    .sort((a, b) => a.rank - b.rank || a.person.name.localeCompare(b.person.name, "nb"))
    .map((hit) => hit.person);
}

export type SharedEvent = Extract<CalendarEvent, { type: "occasion" | "holiday" }>;

/**
 * Matching holidays and family events, each at its next occurrence.
 * `events` must be date-sorted, so the first hit is the next one.
 */
export function searchEvents(
  events: CalendarEvent[],
  text: string,
  todayKey: string,
): SharedEvent[] {
  const query = foldName(text);
  if (!query) return [];
  const hits = new Map<string, SharedEvent>();
  for (const event of events) {
    if (event.date < todayKey) continue;
    if (event.type !== "occasion" && event.type !== "holiday") continue;
    const key = event.type === "occasion" ? event.occasion.id : event.name;
    if (!hits.has(key) && foldName(event.name).includes(query)) hits.set(key, event);
  }
  return [...hits.values()];
}
