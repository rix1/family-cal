import { editableKeys, type EditScope } from "./access.ts";
import type { NewGroup } from "./groups.ts";
import { type GroupInfo, isPersonalGroup, type Person, type Viewer } from "./model.ts";
import { type DateKind, dateProblem, diedBeforeBorn, osloTodayKey, slug } from "./dates.ts";
import { normalizePhone } from "./phone.ts";
import { readPhoto } from "./photos.ts";
import { canAccess, type Saved, savePeople } from "./records.ts";
import { relationWrites, withRelations, withVisibleRelations } from "./relations.ts";
import type { Store } from "./store.ts";
import { ValidationError } from "./validation.ts";

export { ValidationError, validationMessage } from "./validation.ts";

export interface PersonInput {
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
 * decide: an existing person's, or a fresh one by default.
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

/** Someone out of reach looks the same as someone who doesn't exist. */
function personNotFound(): ValidationError {
  return new ValidationError("person not found", { key: "validation.personNotFound" });
}

export interface SaveOptions extends EditScope {
  /** The group the person is filed under, when it is made along with them. */
  newGroup?: NewGroup;
}

/**
 * Whether a save moves someone from where others see them to a private list. The
 * rest of the family can neither see that nor take it back, so it is only for
 * whoever added them.
 */
function hidesFromFamily(
  before: Person,
  after: Person,
  viewer: Viewer,
  groups: GroupInfo[],
): boolean {
  if (before.affiliation === after.affiliation) return false;
  const [from, to] = [before, after].map(({ affiliation }) =>
    groups.find(({ key }) => key === affiliation)
  );
  const wasTheirOwn = from && isPersonalGroup(from) && from.ownerId === viewer.id;
  return Boolean(to && isPersonalGroup(to) && !wasTheirOwn);
}

/**
 * Validate and create one new person, in a group `viewer` may edit. Returns
 * what the viewer may see of them.
 */
export function addPerson(
  store: Store,
  input: PersonInput,
  viewer: Viewer,
  options: SaveOptions = {},
): Promise<Saved<Person>> {
  return savePerson(store, null, input, viewer, options);
}

/**
 * Change the given fields of one person, leaving the rest as they are. The
 * person has to be in a group `viewer` may edit, before and after. Returns what
 * the viewer may see of them.
 */
export function updatePerson(
  store: Store,
  id: string,
  input: PersonInput,
  viewer: Viewer,
  options: SaveOptions = {},
): Promise<Saved<Person>> {
  return savePerson(store, id, input, viewer, options);
}

/** Save one person together with relatives that change or are added along with them. */
async function savePerson(
  store: Store,
  id: string | null,
  input: PersonInput,
  viewer: Viewer,
  { newGroup, ...scope }: SaveOptions,
): Promise<Saved<Person>> {
  const stored = await store.listGroups();
  const groups = newGroup ? [...stored, newGroup.group] : stored;
  const keys = editableKeys(viewer, groups, scope);
  const addedByViewer = id !== null && (await store.addedBy([id])).get(id) === viewer.id;
  const given = Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  );
  // Only a photo sent along is accepted, never the id of one that exists.
  const photo = input.photo ? readPhoto(input.photo) : undefined;
  if (photo) given.photo = photo.id;
  let saved!: Person;

  const changes = await savePeople(store, viewer, (people) => {
    const sees = (other: string) => keys.has(people.get(other)?.affiliation ?? "");
    const current = id === null ? null : people.get(id) ?? null;
    if (id !== null && (!current || !canAccess(current, keys))) throw personNotFound();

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
            keys,
          );
          added.push(person);
          people.set(person.id, person);
          return person.id;
        })
        : relatives;
    const next = normalizePerson(
      { ...merged, parents: addNamed(merged.parents), partners: addNamed(merged.partners) },
      keys,
      id ?? undefined,
    );
    if (current && !addedByViewer && hidesFromFamily(current, next, viewer, groups)) {
      throw new ValidationError("only whoever added someone may take them out of the family", {
        key: "validation.onlyAdderHides",
        params: { name: current.name },
      });
    }
    const writes = relationWrites(people, current, next, sees);
    saved = withVisibleRelations(writes[0], sees);
    // Those added come first, so that a new partner is written with the link.
    const all = new Map([...added, ...writes].map((person) => [person.id, person]));
    return new Map([[next.id, writes[0]], ...all]);
  }, { photo, newGroup });
  const change = changes.find((one) => one.id === saved.id);
  return { record: saved, change: change?.number ?? null };
}

/**
 * Delete one person. Their history is kept, so it can be undone, and their
 * relatives keep the id, so that the relations are back then too.
 */
export async function deletePerson(
  store: Store,
  id: string,
  viewer: Viewer,
  scope: EditScope = {},
): Promise<{ change: number }> {
  const keys = editableKeys(viewer, await store.listGroups(), scope);
  const [deleted] = await savePeople(store, viewer, (people) => {
    const current = people.get(id);
    if (!current || !canAccess(current, keys)) throw personNotFound();
    return new Map([[id, null]]);
  });
  return { change: deleted.number };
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
