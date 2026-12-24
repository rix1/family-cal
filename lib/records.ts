/**
 * Saving people and events. Every write keeps what was there before, so it can
 * be looked up and undone (lib/history.ts). Nothing here looks inside a record
 * beyond the groups it belongs to and who someone's relatives are: other new
 * fields need no changes.
 */

import type { Person, Photo, RecordChange, RecordKind, Records, Viewer } from "./model.ts";
import type { NewGroup } from "./groups.ts";
import { withRelations } from "./relations.ts";
import type { Store } from "./store.ts";

/** What a save resulted in. */
export interface Saved<T> {
  record: T;
  /** Its number in the record's history, for undoing it. Null when nothing was different. */
  change: number | null;
}

/** The groups a record is filed under; access to one of them is access to the record. */
export function recordGroups(record: Records[RecordKind]): string[] {
  return "affiliation" in record ? [(record as Person).affiliation] : record.groups;
}

export function canAccess(record: Records[RecordKind], keys: Set<string>): boolean {
  return recordGroups(record).some((key) => keys.has(key));
}

/** JSON with the fields of every object in the same order. */
function canonical(value: unknown): string {
  return JSON.stringify(
    value,
    (_, part) =>
      part && typeof part === "object" && !Array.isArray(part)
        ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => a < b ? -1 : 1))
        : part,
  );
}

/** Whether two records, or two values in them, say the same thing. */
export function sameRecord(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b);
}

const AUDIT_NAMES = {
  person: { create: "create", update: "update", delete: "delete" },
  event: { create: "create_event", update: "update_event", delete: "delete_event" },
} as const;

async function log(
  store: Store,
  change: RecordChange,
  relativeGroups: string[] = [],
): Promise<void> {
  const { before, after, undoes } = change;
  const names = AUDIT_NAMES[change.kind];
  const record = (after ?? before)!;
  const label = "name" in record ? record.name : `${record.kind} "${record.title}"`;
  await store.appendAudit({
    at: change.at,
    actor: change.actor,
    action: !before ? names.create : !after ? names.delete : names.update,
    targetId: change.id,
    detail: undoes === undefined ? label : `${label} (undid a change)`,
    groups: [...new Set([before, after].flatMap((state) => state ? recordGroups(state) : []))],
    ...(relativeGroups.length ? { relativeGroups } : {}),
  });
}

/** Store what `change` makes of an event, and log it. See `store.updateEvent`. */
export async function saveEvent(
  store: Store,
  viewer: Viewer,
  id: string,
  change: Parameters<Store["updateEvent"]>[1],
  undoes?: ReadonlyMap<string, number>,
): Promise<RecordChange<"event"> | null> {
  const saved = await store.updateEvent(id, change, {
    actorId: viewer.id,
    actor: viewer.name,
    undoes,
  });
  if (saved) await log(store, saved);
  return saved;
}

/** Store what `change` makes of people, and log it. See `store.updatePeople`. */
export async function savePeople(
  store: Store,
  viewer: Viewer,
  change: Parameters<Store["updatePeople"]>[0],
  also: { undoes?: ReadonlyMap<string, number>; photo?: Photo; newGroup?: NewGroup } = {},
): Promise<RecordChange<"person">[]> {
  let people = new Map<string, Person>();
  const changes = await store.updatePeople((current) => {
    people = current;
    return change(new Map(current));
  }, { actorId: viewer.id, actor: viewer.name, ...also });
  for (const saved of changes) if (saved.after) people.set(saved.id, saved.after);
  for (const saved of changes) await log(store, saved, relativeGroups(saved, people));
  return changes;
}

/** The groups of the relatives someone gained or lost, when nothing else about them changed. */
function relativeGroups(
  { before, after }: RecordChange<"person">,
  people: ReadonlyMap<string, Person>,
): string[] {
  if (!before || !after || !sameRecord(withRelations(before), withRelations(after))) return [];
  const [from, to] = [before, after].map((person) =>
    new Set([...person.parents ?? [], ...person.partners ?? []])
  );
  const groups = [...from.symmetricDifference(to)]
    .flatMap((id) => people.get(id)?.affiliation ?? []);
  return [...new Set(groups)];
}
