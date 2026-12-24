import { accessibleKeys, othersPrivateKeys } from "./access.ts";
import type { Person, Viewer } from "./model.ts";
import { type DateKind, dateProblem, diedBeforeBorn, osloTodayKey, slug } from "./dates.ts";
import { normalizePhone } from "./phone.ts";
import { readPhoto } from "./photos.ts";
import { relationWrites, visiblePeople, withRelations, withVisibleRelations } from "./relations.ts";
import type { Store } from "./store.ts";
import { ValidationError } from "./validation.ts";

export { ValidationError, validationMessage } from "./validation.ts";

export interface PersonInput {
  /** Only matched against existing people in a bulk save; new people always get a server-made id. */
  id?: string;
  name?: string;
  born?: string | null;
  died?: string | null;
  affiliation?: string;
  notes?: string;
  /** As written; stored by `normalizePhone`. */
  phone?: string | null;
  /** From an editor: a new photo as a `data:` URL, or null to remove it. */
  photo?: string | null;
  /**
   * Ids, or the name of someone to add along with them. Everyone the editor
   * should see as a parent or partner afterwards; left out means no change.
   */
  parents?: RelativeInput[];
  partners?: RelativeInput[];
}

export type RelativeInput = string | { name: string };

/** A checked date, or null when empty. Throws with a localized reason. */
export function validDate(value: unknown, kind: DateKind, today = osloTodayKey()): string | null {
  const date = typeof value === "string" ? value.trim() : value;
  if (date == null || date === "") return null;
  const problem = typeof date === "string" ? dateProblem(date, kind, today) : "incomplete";
  if (problem) {
    throw new ValidationError(`invalid ${kind} date "${String(value)}" (${problem})`, {
      key: `validation.date.${problem}`,
    });
  }
  return date as string;
}

function relativeIds(value: unknown): string[] {
  if (value == null) return [];
  if (!Array.isArray(value) || value.some((id) => typeof id !== "string" || !id)) {
    throw new ValidationError("relatives must be ids", { key: "validation.relation.unknown" });
  }
  return [...new Set(value)];
}

/**
 * Validate and normalize one input into a Person. The id is the caller's to
 * decide: an existing person's, or a fresh one by default. `input.id` is ignored.
 * How relatives fit with everyone else is checked by `relationWrites`. `photo`
 * is the id of one that `readPhoto` has checked.
 */
export function normalizePerson(
  input: PersonInput,
  knownGroups: Set<string>,
  id?: string,
): Person {
  const name = (input.name ?? "").trim();
  if (!name) throw new ValidationError("name is required", { key: "validation.nameRequired" });

  const affiliation = (input.affiliation ?? "").trim();
  if (!affiliation) {
    throw new ValidationError(`${name} needs a group affiliation`, {
      key: "validation.branchRequired",
    });
  }
  if (!knownGroups.has(affiliation)) {
    throw new ValidationError(`unknown group "${affiliation}" for ${name}`, {
      key: "validation.branchUnknown",
    });
  }

  const born = validDate(input.born, "birth");
  const died = validDate(input.died, "death");
  if (diedBeforeBorn(born, died)) {
    throw new ValidationError(`${name} died before being born`, {
      key: "validation.date.beforeBirth",
    });
  }

  const phone = normalizePhone(String(input.phone ?? ""));
  if (phone === undefined) {
    throw new ValidationError("invalid phone number", { key: "validation.phone" });
  }

  return withRelations(
    {
      id: id ?? `${slug(name)}-${crypto.randomUUID().slice(0, 8)}`,
      name,
      born,
      died,
      affiliation,
      notes: (input.notes ?? "").trim(),
      ...(phone ? { phone } : {}),
      ...(input.photo ? { photo: input.photo } : {}),
    },
    relativeIds(input.parents),
    relativeIds(input.partners),
  );
}

/**
 * Apply a full replacement of the people an admin manages: deletes removed, upserts changed
 * or new, and records each change in the audit log. People in other members'
 * own lists are not the admin's to see, so they are left alone. Returns the
 * resulting list.
 */
export async function applyPeople(
  store: Store,
  inputs: PersonInput[],
  admin: Viewer,
): Promise<Person[]> {
  if (!Array.isArray(inputs)) throw new ValidationError("expected an array of people");

  const groups = await store.listGroups();
  const hidden = othersPrivateKeys(admin, groups);
  const actor = admin.name;
  const knownGroups = new Set(groups.map((g) => g.key).filter((key) => !hidden.has(key)));
  const current = (await store.listPeople()).filter((p) => !hidden.has(p.affiliation));
  const currentById = new Map(current.map((p) => [p.id, p]));
  const next = inputs.map((input) => {
    const prev = input.id ? currentById.get(input.id) : undefined;
    // The table doesn't show relations, phone or photo, so it doesn't change them either.
    return withRelations(
      normalizePerson(
        { ...input, phone: prev?.phone, photo: prev?.photo },
        knownGroups,
        prev?.id,
      ),
      prev?.parents,
      prev?.partners,
    );
  });

  const ids = new Set<string>();
  for (const p of next) {
    if (ids.has(p.id)) throw new ValidationError(`duplicate id "${p.id}"`);
    ids.add(p.id);
  }

  const at = new Date().toISOString();

  for (const p of current) {
    if (!ids.has(p.id)) {
      await store.deletePerson(p.id);
      await store.appendAudit({
        at,
        actor,
        action: "delete",
        targetId: p.id,
        detail: p.name,
        groups: [p.affiliation],
      });
    }
  }

  for (const p of next) {
    const prev = currentById.get(p.id);
    if (!prev) {
      await store.upsertPerson(p);
      await store.appendAudit({
        at,
        actor,
        action: "create",
        targetId: p.id,
        detail: p.name,
        groups: [p.affiliation],
      });
    } else if (JSON.stringify(prev) !== JSON.stringify(p)) {
      await store.upsertPerson(p);
      await store.appendAudit({
        at,
        actor,
        action: "update",
        targetId: p.id,
        detail: p.name,
        groups: [...new Set([prev.affiliation, p.affiliation])],
      });
    }
  }

  return visiblePeople(await store.listPeople(), (p) => !hidden.has(p.affiliation));
}

/**
 * Validate and create one new person, in a group `viewer` has access to.
 * Returns what the viewer may see of them.
 */
export async function addPerson(
  store: Store,
  input: PersonInput,
  viewer: Viewer,
): Promise<Person> {
  return (await savePerson(store, null, input, viewer))!;
}

/**
 * Change the given fields of one person, leaving the rest as they are. The
 * person has to be in a group `viewer` has access to, before and after.
 * Returns what the viewer may see of them.
 */
export async function updatePerson(
  store: Store,
  id: string,
  input: PersonInput,
  viewer: Viewer,
): Promise<Person> {
  const saved = await savePerson(store, id, input, viewer);
  // Someone out of reach looks the same as someone who doesn't exist.
  if (!saved) throw new ValidationError("person not found", { key: "validation.personNotFound" });
  return saved;
}

/** Save one person together with relatives that change or are added along with them. */
async function savePerson(
  store: Store,
  id: string | null,
  input: PersonInput,
  viewer: Viewer,
): Promise<Person | null> {
  const accessible = accessibleKeys(viewer, await store.listGroups());
  const given = Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  );
  // Only a photo sent along is accepted, never the id of one that exists.
  const photo = input.photo ? readPhoto(input.photo) : undefined;
  if (photo) given.photo = photo.id;
  let before = new Map<string, Person>();
  let everyone = before;
  const sees = (other: string) => accessible.has(everyone.get(other)?.affiliation ?? "");

  const written = await store.updatePeople((people) => {
    before = people;
    everyone = new Map(people);
    const current = id === null ? null : people.get(id) ?? null;
    if (id !== null && (!current || !accessible.has(current.affiliation))) return null;

    const merged: PersonInput = {
      ...(current ? withVisibleRelations(current, sees) : {}),
      ...given,
    };
    const added: Person[] = [];
    const addNamed = (relatives?: RelativeInput[]) =>
      Array.isArray(relatives)
        ? relatives.map((relative) => {
          if (typeof relative === "string" || !relative) return relative;
          const person = normalizePerson(
            { name: String(relative.name ?? ""), affiliation: merged.affiliation },
            accessible,
          );
          added.push(person);
          everyone.set(person.id, person);
          return person.id;
        })
        : relatives;
    const next = normalizePerson(
      { ...merged, parents: addNamed(merged.parents), partners: addNamed(merged.partners) },
      accessible,
      id ?? undefined,
    );
    const writes = relationWrites(everyone, current, next, sees);
    const covered = new Set(writes.map((person) => person.id));
    return [...writes, ...added.filter((person) => !covered.has(person.id))];
  }, photo);
  if (!written) return null;

  const at = new Date().toISOString();
  for (const person of written) {
    const previous = before.get(person.id);
    everyone.set(person.id, person);
    if (JSON.stringify(previous) === JSON.stringify(person)) continue;
    await store.appendAudit({
      at,
      actor: viewer.name,
      action: previous ? "update" : "create",
      targetId: person.id,
      detail: person.name,
      groups: [...new Set([previous?.affiliation ?? person.affiliation, person.affiliation])],
    });
  }
  return withVisibleRelations(written[0], sees);
}

/** Member names per group key, alphabetized for display (GroupPicker preview). */
export function memberNamesByGroup(people: Person[]): Record<string, string[]> {
  const members: Record<string, string[]> = {};
  for (const person of people) {
    (members[person.affiliation] ??= []).push(person.name);
  }
  for (const names of Object.values(members)) names.sort((a, b) => a.localeCompare(b, "nb"));
  return members;
}
