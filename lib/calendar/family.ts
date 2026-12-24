/**
 * Relatives of a person, worked out from parents and partners. `people` is what
 * the viewer has access to, so nothing here can hint at anyone else.
 */

import { splitDate } from "@/lib/dates.ts";
import type { ViewPerson } from "@/lib/view_data.ts";

export interface Family {
  parents: ViewPerson[];
  partners: ViewPerson[];
  /** Everyone who shares a parent with them. */
  siblings: ViewPerson[];
  children: ViewPerson[];
}

/** Oldest first; those without a birth year last. */
function byAge(a: ViewPerson, b: ViewPerson): number {
  const key = (person: ViewPerson) => splitDate(person.date)?.year ? person.date : "9999";
  return key(a).localeCompare(key(b)) || a.name.localeCompare(b.name, "nb");
}

export function familyOf(id: string, people: ViewPerson[]): Family {
  const person = people.find((candidate) => candidate.id === id);
  const parents = person?.parents ?? [];
  const partners = person?.partners ?? [];
  return {
    parents: people.filter((other) => parents.includes(other.id)).sort(byAge),
    partners: people.filter((other) => partners.includes(other.id)).sort(byAge),
    siblings: people
      .filter((other) => other.id !== id && other.parents?.some((p) => parents.includes(p)))
      .sort(byAge),
    children: people.filter((other) => other.parents?.includes(id)).sort(byAge),
  };
}

/** What someone is to you. The words don't say gender, since it isn't recorded. */
export type Kinship =
  | "self"
  | "partner"
  | "parent"
  | "grandparent"
  | "greatGrandparent"
  | "child"
  | "grandchild"
  | "greatGrandchild"
  | "sibling"
  | "auntUncle"
  | "nieceNephew"
  | "cousin"
  | "parentInLaw"
  | "childInLaw"
  | "siblingInLaw"
  | "relative";

/** By generations up from you to the shared ancestor, and down again to them. */
const BLOOD: Record<string, Kinship> = {
  "1,0": "parent",
  "2,0": "grandparent",
  "3,0": "greatGrandparent",
  "0,1": "child",
  "0,2": "grandchild",
  "0,3": "greatGrandchild",
  "1,1": "sibling",
  "2,1": "auntUncle",
  "1,2": "nieceNephew",
  "2,2": "cousin",
};

/**
 * What `them` is to `me`, or null when it isn't clear: someone married into the
 * family further out, or records that point two ways.
 */
export function kinship(me: string, them: string, people: ViewPerson[]): Kinship | null {
  const byId = new Map(people.map((person) => [person.id, person]));
  if (!byId.has(me) || !byId.has(them)) return null;
  if (me === them) return "self";

  /** Generations up to everyone above `id`, themselves included at 0. */
  function ancestors(id: string): Map<string, number> {
    const found = new Map([[id, 0]]);
    for (const [current, distance] of found) {
      for (const parent of byId.get(current)?.parents ?? []) {
        if (byId.has(parent) && !found.has(parent)) found.set(parent, distance + 1);
      }
    }
    return found;
  }

  function byBlood(a: string, b: string): Kinship | null {
    const above = ancestors(a);
    let nearest = Infinity;
    let kinds = new Set<Kinship>();
    for (const [id, down] of ancestors(b)) {
      const up = above.get(id);
      if (up === undefined || up + down > nearest) continue;
      if (up + down < nearest) kinds = new Set();
      nearest = up + down;
      kinds.add(BLOOD[`${up},${down}`] ?? "relative");
    }
    // Related in two ways that are equally close: true either way, but no one word.
    return kinds.size > 1 ? "relative" : [...kinds][0] ?? null;
  }

  const partnersOf = (id: string) => (byId.get(id)?.partners ?? []).filter((p) => byId.has(p));
  const blood = byBlood(me, them);
  if (partnersOf(me).includes(them)) return blood ? null : "partner";
  if (blood) return blood;

  const kinds = new Set<Kinship>();
  for (const partner of partnersOf(me)) {
    const theirs = byBlood(partner, them);
    if (theirs === "parent") kinds.add("parentInLaw");
    if (theirs === "sibling") kinds.add("siblingInLaw");
  }
  for (const partner of partnersOf(them)) {
    const mine = byBlood(me, partner);
    if (mine === "child") kinds.add("childInLaw");
    if (mine === "sibling") kinds.add("siblingInLaw");
  }
  return kinds.size === 1 ? [...kinds][0] : null;
}
