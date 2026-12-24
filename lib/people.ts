import type { Person } from "./model.ts";
import { type DateKind, dateProblem, diedBeforeBorn, osloTodayKey, slug } from "./dates.ts";
import { type Locale, translate } from "./i18n.ts";
import type { Store } from "./store.ts";

export interface ValidationErrorOptions extends ErrorOptions {
  /** Translation key for what a member should read. The message itself is for logs and admins. */
  key?: string;
  params?: Record<string, string | number>;
}

/** Input the user can correct. Member-facing routes show `validationMessage(error, locale)`. */
export class ValidationError extends Error {
  readonly key?: string;
  readonly params?: Record<string, string | number>;

  constructor(message: string, { key, params, ...options }: ValidationErrorOptions = {}) {
    super(message, options);
    this.key = key;
    this.params = params;
  }
}

/** The error in the reader's language; a general sentence when it has no wording of its own. */
export function validationMessage(error: ValidationError, locale: Locale): string {
  return translate(locale, error.key ?? "validation.generic", error.params);
}

export interface PersonInput {
  /** Only matched against existing people in a bulk save; new people always get a server-made id. */
  id?: string;
  name?: string;
  born?: string | null;
  died?: string | null;
  affiliation?: string;
  notes?: string;
}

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

/**
 * Validate and normalize one input into a Person. The id is the caller's to
 * decide: an existing person's, or a fresh one by default. `input.id` is ignored.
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

  return {
    id: id ?? `${slug(name)}-${crypto.randomUUID().slice(0, 8)}`,
    name,
    born,
    died,
    affiliation,
    notes: (input.notes ?? "").trim(),
  };
}

/**
 * Apply a full replacement of the people list: deletes removed, upserts changed
 * or new, and records each change in the audit log. Returns the resulting list.
 */
export async function applyPeople(
  store: Store,
  inputs: PersonInput[],
  actor: string,
): Promise<Person[]> {
  if (!Array.isArray(inputs)) throw new ValidationError("expected an array of people");

  const knownGroups = new Set((await store.listGroups()).map((g) => g.key));
  const current = await store.listPeople();
  const currentById = new Map(current.map((p) => [p.id, p]));
  const next = inputs.map((input) =>
    normalizePerson(
      input,
      knownGroups,
      input.id && currentById.has(input.id) ? input.id : undefined,
    )
  );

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

  return await store.listPeople();
}

/** Validate and create one new person without replacing the full collection. */
export async function addPerson(
  store: Store,
  input: PersonInput,
  actor: string,
): Promise<Person> {
  const knownGroups = new Set((await store.listGroups()).map((group) => group.key));
  const next = normalizePerson(input, knownGroups);
  await store.upsertPerson(next);
  await store.appendAudit({
    at: new Date().toISOString(),
    actor,
    action: "create",
    targetId: next.id,
    detail: next.name,
    groups: [next.affiliation],
  });
  return next;
}

/** Validate and update one existing person without replacing the full collection. */
export async function updatePerson(
  store: Store,
  id: string,
  input: PersonInput,
  actor: string,
): Promise<Person> {
  const current = await store.getPerson(id);
  if (!current) {
    throw new ValidationError("person not found", { key: "validation.personNotFound" });
  }

  const knownGroups = new Set((await store.listGroups()).map((group) => group.key));
  const next = normalizePerson(input, knownGroups, id);
  await store.upsertPerson(next);
  if (JSON.stringify(current) !== JSON.stringify(next)) {
    await store.appendAudit({
      at: new Date().toISOString(),
      actor,
      action: "update",
      targetId: id,
      detail: next.name,
      groups: [...new Set([current.affiliation, next.affiliation])],
    });
  }
  return next;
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
