/**
 * Who is whose parent and partner. Parents are stored on the child; partners on
 * both, so the two records are always written together.
 *
 * A relation is only known to those with access to both people. What someone
 * can't see is never mentioned to them, and never lost when they save: it is
 * kept beside what they chose. So a record can hold more than two parents or one
 * partner, when people with different access each entered theirs.
 */

import type { Person } from "./model.ts";
import { ValidationError } from "./validation.ts";

export const MAX_PARENTS = 2;
export const MAX_PARTNERS = 1;

type People = ReadonlyMap<string, Person>;
type Sees = (id: string) => boolean;

/** The people `sees` accepts, without a trace of their relations to anyone else. */
export function visiblePeople(people: Person[], sees: (person: Person) => boolean): Person[] {
  const visible = people.filter(sees);
  const ids = new Set(visible.map((person) => person.id));
  return visible.map((person) => withVisibleRelations(person, (id) => ids.has(id)));
}

export function withVisibleRelations(person: Person, sees: Sees): Person {
  return withRelations(person, person.parents?.filter(sees), person.partners?.filter(sees));
}

/** `person` with these relations; the fields are absent when there are none. */
export function withRelations(
  { parents: _, partners: __, ...person }: Person,
  parents: string[] = [],
  partners: string[] = [],
): Person {
  return {
    ...person,
    ...(parents.length ? { parents } : {}),
    ...(partners.length ? { partners } : {}),
  };
}

/**
 * Everything to write, in one commit, for `next` to replace `before`: itself
 * first, then whoever became or stopped being a partner. `next` holds the
 * relations its editor chose among the people they see; those they can't see
 * are carried over from `before`.
 */
export function relationWrites(
  people: People,
  before: Person | null,
  next: Person,
  sees: Sees,
): Person[] {
  const known = (id: string) => people.has(id) && sees(id);
  const merge = (field: "parents" | "partners", max: number): string[] => {
    const had = before?.[field] ?? [];
    const chosen = next[field] ?? [];
    if (chosen.some((id) => !known(id))) {
      throw new ValidationError("unknown relative", { key: "validation.relation.unknown" });
    }
    // More than allowed can only be thinned out, not added to.
    if (chosen.length > max && chosen.some((id) => !had.includes(id))) {
      throw new ValidationError(`too many ${field}`, { key: "validation.relation.tooMany" });
    }
    const kept = had.filter((id) => chosen.includes(id) || !known(id));
    return [...new Set([...kept, ...chosen])];
  };
  const saved = withRelations(
    next,
    merge("parents", MAX_PARENTS),
    merge("partners", MAX_PARTNERS),
  );

  for (const id of [...saved.parents ?? [], ...saved.partners ?? []]) {
    if (id === saved.id) {
      throw new ValidationError("related to themselves", {
        key: "validation.relation.self",
        params: { name: saved.name },
      });
    }
  }
  for (const id of saved.parents ?? []) {
    if (before?.parents?.includes(id) || !isAncestor(people, saved.id, id)) continue;
    // Name the clash only when the editor can see all of it.
    throw isAncestor(people, saved.id, id, sees)
      ? new ValidationError("their own ancestor", {
        key: "validation.relation.loop",
        params: { name: saved.name, parent: people.get(id)!.name },
      })
      : new ValidationError("their own ancestor");
  }
  for (const id of saved.partners ?? []) {
    if (before?.partners?.includes(id)) continue;
    const taken = people.get(id)?.partners?.find((other) => other !== saved.id && known(other));
    if (taken) {
      throw new ValidationError("already has a partner", {
        key: "validation.relation.taken",
        params: { name: people.get(id)!.name, partner: people.get(taken)!.name },
      });
    }
  }
  return [saved, ...partnerWrites(people, before, saved)];
}

/**
 * The other half of each partner link in `before` or `after` that doesn't match
 * `after`. Whoever writes a person must write these too.
 */
export function partnerWrites(
  people: People,
  before: Person | null,
  after: Person | null,
): Person[] {
  const id = (after ?? before)?.id;
  const has = after?.partners ?? [];
  const writes: Person[] = [];
  for (const other of new Set([...before?.partners ?? [], ...has])) {
    const partner = people.get(other);
    if (!partner || !id || Boolean(partner.partners?.includes(id)) === has.includes(other)) {
      continue;
    }
    const rest = (partner.partners ?? []).filter((candidate) => candidate !== id);
    writes.push(
      withRelations(partner, partner.parents, has.includes(other) ? [...rest, id] : rest),
    );
  }
  return writes;
}

/**
 * Everything to write to bring back `older`, a version of someone from before.
 * Relations `known` rejects stay as they are now. So does a relation that no
 * longer fits, because their partner has found another or their parent is now
 * below them; those relatives are `missed`. `known` is about the older version
 * and `sees` about now. `current` is null for someone deleted, who is then in
 * `people` as they were.
 */
export function bringBack(
  people: People,
  current: Person | null,
  older: Person,
  known: Sees,
  sees: Sees,
): { writes: Person[]; missed: string[] } {
  const now = current ?? older;
  const missed: string[] = [];
  const back = (field: "parents" | "partners", fits: (id: string) => boolean) => {
    const had = older[field] ?? [];
    const has = now[field] ?? [];
    return [
      ...had.filter((id) => known(id) || has.includes(id)),
      ...has.filter((id) => !known(id) && !had.includes(id)),
    ].filter((id) => {
      if (current?.[field]?.includes(id) || fits(id)) return true;
      if (known(id)) missed.push(id);
      return false;
    });
  };
  const person = withRelations(
    older,
    back("parents", (id) => !isAncestor(people, older.id, id)),
    back("partners", (id) => {
      const others = people.get(id)?.partners ?? [];
      if (!known(id)) return !people.has(id) || others.includes(older.id);
      return !others.some((other) => other !== older.id && sees(other));
    }),
  );
  const links = { ...now, partners: [...now.partners ?? [], ...older.partners ?? []] };
  return { writes: [person, ...partnerWrites(people, links, person)], missed };
}

/** Whether `ancestor` is above `id`, following only people `sees` accepts. */
export function isAncestor(
  people: People,
  ancestor: string,
  id: string,
  sees: Sees = () => true,
): boolean {
  const queue = [id];
  const seen = new Set(queue);
  for (const current of queue) {
    for (const parent of people.get(current)?.parents ?? []) {
      if (seen.has(parent) || !sees(parent)) continue;
      if (parent === ancestor) return true;
      seen.add(parent);
      queue.push(parent);
    }
  }
  return false;
}
