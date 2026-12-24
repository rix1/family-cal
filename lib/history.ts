/**
 * What happened to people and events, and taking it back.
 *
 * The history follows the same access rule as the records (lib/access.ts), and
 * applies it to both sides of a change: someone moved out of a private list
 * into a branch brings nothing from the list along. A record you can't open now
 * shows no history either, whatever group it was in before. A relation shows
 * only when you have access to the relative now and would have had it then; a
 * change that was only about others is not shown at all.
 *
 * Only the latest change of a record can be undone, so an undo never overwrites
 * something newer. What one save did to several people is undone together. An
 * undo is saved as a change like any other, and can be undone too.
 */

import { editableKeys, type EditScope } from "./access.ts";
import type { FamilyEvent, Person, RecordChange, RecordKind, Records, Viewer } from "./model.ts";
import { keepBranches } from "./family_events.ts";
import { canAccess, sameRecord, saveEvent, savePeople } from "./records.ts";
import { bringBack, withRelations, withVisibleRelations } from "./relations.ts";
import type { Store } from "./store.ts";
import { ValidationError } from "./validation.ts";

type ChangeType = "created" | "updated" | "deleted" | "restored";
type People = ReadonlyMap<string, Person>;

/** One save, as shown to someone with access to it. */
export interface ChangeView {
  kind: RecordKind;
  id: string;
  /** Which of the record's changes this is; pass it to `undoChange`. */
  change: number;
  at: string;
  actor: string;
  type: ChangeType;
  /** It took back an earlier change. */
  isUndo: boolean;
  /** The person's name or the event's title. */
  name: string;
  /** What is different, for an update. Relatives are given by id. */
  fields: { field: string; before: unknown; after: unknown }[];
  /** Others who were added, deleted or brought back in the same save. */
  also: { id: string; name: string; type: ChangeType }[];
  /** Nothing has been saved after it, and undoing it would change something. */
  canUndo: boolean;
}

function changedFields(before: unknown, after: unknown): ChangeView["fields"] {
  if (!before || !after) return [];
  const [from, to] = [before, after] as Record<string, unknown>[];
  return [...new Set([...Object.keys(from), ...Object.keys(to)])]
    .filter((field) => !sameRecord(from[field] ?? null, to[field] ?? null))
    .map((field) => ({ field, before: from[field] ?? null, after: to[field] ?? null }));
}

function changeType({ before, after, undoes }: RecordChange): ChangeType {
  if (!after) return "deleted";
  if (before) return "updated";
  return undoes === undefined ? "created" : "restored";
}

function lastState<K extends RecordKind>(change: RecordChange<K>): Records[K] {
  return (change.after ?? change.before)!;
}

function nameOf(record: Person | FamilyEvent): string {
  return "name" in record ? record.name : record.title;
}

/** The history as one member may see it. */
class History {
  readonly #bySave: Map<number, RecordChange[]>;
  /** Oldest first, for each record. */
  readonly #byRecord: Map<string, RecordChange[]>;

  private constructor(
    /** Oldest first. */
    readonly changes: RecordChange[],
    readonly people: People,
    readonly events: ReadonlyMap<string, FamilyEvent>,
    readonly keys: Set<string>,
  ) {
    this.#bySave = Map.groupBy(changes, (change) => change.save);
    this.#byRecord = Map.groupBy(changes, (change) => `${change.kind}/${change.id}`);
  }

  static async read(store: Store, viewer: Viewer, scope: EditScope): Promise<History> {
    const [groups, changes, people, events] = await Promise.all([
      store.listGroups(),
      store.listChanges(),
      store.listPeople(),
      store.listEvents(),
    ]);
    return new History(
      changes,
      new Map(people.map((person) => [person.id, person])),
      new Map(events.map((event) => [event.id, event])),
      editableKeys(viewer, groups, scope),
    );
  }

  of(kind: RecordKind, id: string): RecordChange[] {
    return this.#byRecord.get(`${kind}/${id}`) ?? [];
  }

  /** Whether they have access to a relative now, and to where they were when `change` was made. */
  sees(change: RecordChange, id: string, people = this.people): boolean {
    const now = people.get(id);
    if (!now || !canAccess(now, this.keys)) return false;
    let then: RecordChange["before"] = null;
    for (const other of this.of("person", id)) {
      if (other.save === change.save && other.before && !canAccess(other.before, this.keys)) {
        return false;
      }
      // The first save after this one tells where they were until then. If they
      // were deleted at the time, that is where they were before it.
      then = other.before ?? then;
      if (other.save > change.save) return !then || canAccess(then, this.keys);
    }
    return true;
  }

  /** Everything the save `change` was part of did. Not for showing: see `save`. */
  parts(change: RecordChange): RecordChange[] {
    return this.#bySave.get(change.save) ?? [];
  }

  /** One side of a change, without relations they can't see. */
  seen(change: RecordChange, state: RecordChange["before"], people = this.people) {
    return state && "name" in state
      ? withVisibleRelations(state, (id) => this.sees(change, id, people))
      : state;
  }

  visible(change: RecordChange): boolean {
    const now = (change.kind === "person" ? this.people : this.events).get(change.id) ??
      lastState(this.of(change.kind, change.id).at(-1)!);
    const { before, after } = change;
    if (![now, before, after].every((state) => !state || canAccess(state, this.keys))) return false;
    return !before || !after || !sameRecord(this.seen(change, before), this.seen(change, after));
  }

  /**
   * What undoing a change to an event leaves, when `current` is how it is now.
   * As when editing, branches they can't edit keep the event.
   */
  eventBack({ before }: RecordChange, current: FamilyEvent | null): FamilyEvent | null {
    const event = before as FamilyEvent | null;
    if (!event || !current) return event;
    return { ...event, groups: keepBranches(event.groups, current.groups, this.keys) };
  }

  /** What they may see of the save `change` was part of, the one that was edited first. */
  save(change: RecordChange): RecordChange[] {
    return this.parts(change).filter((part) => this.visible(part));
  }

  /**
   * Whether nothing newer has been saved about a record, as far as they can
   * see, when `current` is how it is now. For someone who was added in the
   * change, that includes others having named them as a relative since.
   */
  stands(change: RecordChange, current: Records[RecordKind] | null, people = this.people): boolean {
    const latest = this.of(change.kind, change.id).findLast((other) => this.visible(other));
    if (latest !== change || change.erasing) return false;
    const [now, then] = [current, change.after].map((state) => this.seen(change, state, people));
    if (!sameRecord(now, then)) return false;
    if (change.kind === "event") {
      const event = current as FamilyEvent | null;
      return !sameRecord(event, this.eventBack(change, event));
    }
    if (changeType(change) !== "created") return true;
    return ![...people.values()].some((other) =>
      canAccess(other, this.keys) && !this.parts(change).some(({ id }) => id === other.id) &&
      [...other.parents ?? [], ...other.partners ?? []].includes(change.id)
    );
  }

  view(change: RecordChange): ChangeView {
    const [, ...others] = this.save(change);
    return {
      kind: change.kind,
      id: change.id,
      change: change.number,
      at: change.at,
      actor: change.actor,
      type: changeType(change),
      isUndo: change.undoes !== undefined,
      name: nameOf(lastState(change)),
      fields: changedFields(this.seen(change, change.before), this.seen(change, change.after)),
      also: others
        .map((other) => ({
          id: other.id,
          name: nameOf(lastState(other)),
          type: changeType(other),
        }))
        .filter(({ type }) => type !== "updated"),
      canUndo: change.kind === "person"
        ? takenBack(this, change as RecordChange<"person">, this.people) !== null
        : this.stands(change, this.events.get(change.id) ?? null),
    };
  }
}

/**
 * The latest saves `viewer` may see, newest first; those that touched one
 * record when `of` names it.
 */
export async function recentChanges(
  store: Store,
  viewer: Viewer,
  options: EditScope & { of?: { kind: RecordKind; id: string }; limit?: number } = {},
): Promise<ChangeView[]> {
  const history = await History.read(store, viewer, options);
  const { of } = options;
  const saves = (of ? history.of(of.kind, of.id) : history.changes)
    .filter((change) => history.visible(change))
    .map((change) => history.save(change)[0]);
  return [...new Set(saves)]
    .slice(-(options.limit ?? 50))
    .reverse()
    .map((change) => history.view(change));
}

export interface Undone {
  kind: RecordKind;
  /** The record that was edited in the save; not always the one asked about. */
  id: string;
  /** How it is now, or null when undoing removed it. */
  record: Records[RecordKind] | null;
  /** The undo itself, for undoing that. */
  change: number;
  /** Ids of others in the save who stay as they are, since something newer was saved. */
  missed: string[];
}

/**
 * Take back change number `number` of a record, and the rest of the save it was
 * part of. Throws `ValidationError` when something newer has been saved since,
 * when `viewer` has no access to what was there before or after it, or when
 * the branch it would go back to is no longer there.
 */
export async function undoChange(
  store: Store,
  change: { kind: RecordKind; id: string; number: number },
  viewer: Viewer,
  scope: EditScope = {},
): Promise<Undone> {
  try {
    return await undo(store, change, viewer, scope);
  } catch (error) {
    if (!(error instanceof ValidationError) || error.key !== "validation.branchUnknown") {
      throw error;
    }
    // "Reload the page" is advice for a form, and wouldn't help here.
    throw new ValidationError(error.message, { key: "changes.error.branch" });
  }
}

async function undo(
  store: Store,
  { kind, id, number }: { kind: RecordKind; id: string; number: number },
  viewer: Viewer,
  scope: EditScope,
): Promise<Undone> {
  const history = await History.read(store, viewer, scope);
  const asked = history.of(kind, id).find((change) => change.number === number);
  // What is out of reach looks the same as what doesn't exist.
  if (!asked || !history.visible(asked) || asked.erasing) {
    throw new ValidationError("change not found", { key: "changes.error.notFound" });
  }
  const newer = () =>
    new ValidationError("something newer has been saved", { key: "changes.error.newer" });
  const [lead] = history.save(asked);
  const undoes = new Map(history.parts(lead).map((part) => [part.id, part.number]));

  if (kind === "event") {
    const saved = await saveEvent(store, viewer, id, (current) => {
      if (!history.stands(lead, current)) throw newer();
      return history.eventBack(lead, current);
    }, undoes);
    if (!saved) throw newer();
    return { kind, id, record: saved.after, change: saved.number, missed: [] };
  }

  let done!: { people: Map<string, Person>; missed: string[] };
  const saved = await savePeople(store, viewer, (people) => {
    const back = takenBack(history, lead as RecordChange<"person">, people);
    if (!back) throw newer();
    done = back;
    return new Map(
      [lead.id, ...people.keys(), ...back.people.keys()]
        .map((one) => [one, back.people.get(one) ?? null]),
    );
  }, { undoes });
  const now = done.people.get(lead.id);
  const canSee = (other: string) => {
    const relative = done.people.get(other);
    return relative !== undefined && canAccess(relative, history.keys);
  };
  const { number: change } = saved.find((one) => one.id === lead.id)!;
  return {
    kind,
    id: lead.id,
    record: now ? withVisibleRelations(now, canSee) : null,
    change,
    missed: done.missed,
  };
}

/**
 * Everyone as they would be with the save `lead` was the main part of taken
 * back, when `now` is how they are. Null when it can't be: something newer has
 * been saved, or all there was to bring back is a relation that no longer fits.
 */
function takenBack(
  history: History,
  lead: RecordChange<"person">,
  now: People,
): { people: Map<string, Person>; missed: string[] } | null {
  const people = new Map(now);
  const missed = new Set<string>();
  const canSee = (other: string) => {
    const relative = people.get(other);
    return relative !== undefined && canAccess(relative, history.keys);
  };
  const stands = (change: RecordChange) => history.stands(change, now.get(change.id) ?? null, now);
  if (!stands(lead)) return null;
  // Partners follow from the one that was edited; people who came or went don't.
  const back = [
    lead,
    ...history.save(lead).filter((part) => {
      if (part === lead || changeType(part) === "updated") return false;
      if (stands(part)) return true;
      missed.add(part.id);
      return false;
    }),
  ] as RecordChange<"person">[];

  const returning = back.filter((change) => change.before && !change.after);
  for (const change of returning) people.set(change.id, change.before!);
  for (const change of back) {
    if (!change.before) continue;
    const returns = (other: string) => returning.some(({ id }) => id === other);
    const known = (other: string) => returns(other) || history.sees(change, other, now);
    const current = now.get(change.id) ?? null;
    const result = bringBack(people, current, change.before, known, canSee);
    for (const person of result.writes) people.set(person.id, person);
    for (const other of result.missed) missed.add(other);
  }
  for (const change of back) if (!change.before) people.delete(change.id);
  if (sameRecord(now.get(lead.id) ?? null, people.get(lead.id) ?? null)) return null;
  // Whoever is gone since is not left as they were.
  return { people, missed: [...missed].filter((id) => people.has(id)) };
}

// --- Permanent removal ---

export interface DeletedPerson {
  id: string;
  name: string;
  deletedAt: string;
  deletedBy: string;
  /** The deletion, for `undoChange`. */
  change: number;
  /** Removing them for good has begun but isn't finished. They can't be brought back. */
  erasing: boolean;
}

/** Deleted people whose history is still kept, latest first. For the admin area. */
export async function deletedPeople(store: Store, admin: Viewer): Promise<DeletedPerson[]> {
  const keys = editableKeys(admin, await store.listGroups(), { anyBranch: true });
  const latest = new Map<string, RecordChange<"person">>();
  for (const change of await store.listChanges({ kind: "person" })) {
    latest.delete(change.id); // a Map keeps the first place, and the latest is wanted
    latest.set(change.id, change);
  }
  return [...latest.values()]
    .filter((change) => !change.after && canAccess(lastState(change), keys))
    .reverse()
    .map((change) => ({
      id: change.id,
      name: (lastState(change) as Person).name,
      deletedAt: change.at,
      deletedBy: change.actor,
      change: change.number,
      erasing: change.erasing ?? false,
    }));
}

/**
 * Remove a deleted person for good: their history, photos and place among
 * their relatives, and what the audit log says about them. Only someone already
 * deleted can be erased, so it takes two deliberate steps. See "History and
 * permanent removal" in docs/architecture.md for what it doesn't reach.
 */
export async function erasePerson(store: Store, id: string, admin: Viewer): Promise<void> {
  const notFound = () => new ValidationError("no deleted person has that id");
  if (!admin.isAdmin) throw notFound();
  if (!(await deletedPeople(store, admin)).some((person) => person.id === id)) throw notFound();
  // Marked first, so nobody can bring them back without what is already gone. The
  // history goes last: until then the person is still listed as deleted, so if
  // this stops halfway it can be done again.
  if (!await store.beginErasing("person", id)) throw notFound();
  await removeDataOf(store, id);
  if (!await store.eraseDeleted("person", id)) throw notFound();
  await store.appendAudit({
    at: new Date().toISOString(),
    actor: admin.name,
    action: "erase_person",
    detail: "Removed a person permanently",
  });
}

/**
 * Everything kept about a person outside their own record and its history. The
 * one place to add to when something new is stored about people. Every step must
 * be safe to run twice.
 */
async function removeDataOf(store: Store, id: string): Promise<void> {
  await store.deletePhotosOf(id);
  await store.deleteAuditAbout(id);
  for (const viewer of await store.listViewers()) {
    if (viewer.personId !== id) continue;
    await store.updateViewer(viewer.id, ({ personId, ...rest }) => personId === id ? rest : null);
  }
  const others = (ids?: string[]) => ids?.filter((other) => other !== id);
  const unrelated = (person: Person) =>
    withRelations(person, others(person.parents), others(person.partners));
  await store.rewritePeople(unrelated, (change) => ({
    ...change,
    before: change.before && unrelated(change.before),
    after: change.after && unrelated(change.after),
  }));
}
