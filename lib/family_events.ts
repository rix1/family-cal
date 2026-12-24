import {
  EVENT_KINDS,
  type EventKind,
  type FamilyEvent,
  isPersonalGroup,
  type Viewer,
} from "./model.ts";
import { editableKeys, type EditScope } from "./access.ts";
import { slug } from "./dates.ts";
import { ValidationError, validDate } from "./people.ts";
import { canAccess, type Saved, saveEvent } from "./records.ts";
import type { Store } from "./store.ts";

export const eventKindLabels: Record<EventKind, string> = {
  wedding: "Wedding",
  baptism: "Baptism",
  confirmation: "Confirmation",
  other: "Other",
};

export interface FamilyEventInput {
  kind?: string;
  title?: string;
  date?: string;
  groups?: string[];
  notes?: string;
}

/**
 * Validate and normalize one input into an event. The id is the caller's to
 * decide: an existing event's, or a fresh one by default.
 */
export function normalizeEvent(
  input: FamilyEventInput,
  knownGroups: Set<string>,
  id?: string,
): FamilyEvent {
  const kind = (input.kind ?? "") as EventKind;
  if (!EVENT_KINDS.includes(kind)) {
    throw new ValidationError(`unknown event kind "${String(input.kind)}"`, {
      key: "validation.eventKind",
    });
  }

  const title = (input.title ?? "").trim();
  if (!title) throw new ValidationError("title is required", { key: "validation.titleRequired" });

  const date = validDate(input.date, "event");
  if (!date) {
    throw new ValidationError("date is required", { key: "validation.date.required" });
  }

  const groups = Array.isArray(input.groups) ? input.groups.filter(Boolean) : [];
  if (!groups.length) {
    throw new ValidationError("at least one group is required", {
      key: "validation.branchRequired",
    });
  }
  for (const group of groups) {
    if (!knownGroups.has(group)) {
      throw new ValidationError(`unknown group "${group}"`, { key: "validation.branchUnknown" });
    }
  }

  return {
    id: id ?? `${kind}-${slug(title)}-${crypto.randomUUID().slice(0, 8)}`,
    kind,
    title,
    date,
    groups,
    notes: (input.notes ?? "").trim(),
  };
}

/**
 * The branches `viewer` may put events in. Events are shared family milestones,
 * so they go to branches only; personal lists are people-only by design
 * (docs/personal-groups.md, question 2).
 */
async function eventBranches(store: Store, viewer: Viewer, scope: EditScope): Promise<Set<string>> {
  const groups = await store.listGroups();
  const keys = editableKeys(viewer, groups, scope);
  return new Set(
    groups.filter((group) => !isPersonalGroup(group) && keys.has(group.key)).map(({ key }) => key),
  );
}

/** An event out of reach looks the same as one that doesn't exist. */
function eventNotFound(): ValidationError {
  return new ValidationError("event not found", { key: "validation.eventNotFound" });
}

/** Validate and create one event, in branches `viewer` may edit. */
export async function addEvent(
  store: Store,
  input: FamilyEventInput,
  viewer: Viewer,
  scope: EditScope = {},
): Promise<Saved<FamilyEvent>> {
  const event = normalizeEvent(input, await eventBranches(store, viewer, scope));
  const saved = await saveEvent(store, viewer, event.id, () => event);
  return { record: event, change: saved!.number };
}

/** `chosen`, with the branches out of `current` that `editable` doesn't have. */
export function keepBranches(
  chosen: string[],
  current: string[],
  editable: Set<string>,
): string[] {
  const kept = current.filter((group) => !editable.has(group));
  return [...new Set([...chosen, ...kept])];
}

/**
 * Change the given fields of one event, leaving the rest as they are. It has to
 * be in a branch `viewer` may edit, before and after. Branches they can't edit
 * keep the event, whether or not they are among the given `groups`.
 */
export async function updateEvent(
  store: Store,
  id: string,
  input: FamilyEventInput,
  viewer: Viewer,
  scope: EditScope = {},
): Promise<Saved<FamilyEvent>> {
  const branches = await eventBranches(store, viewer, scope);
  const given = Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  );
  let record!: FamilyEvent;
  const saved = await saveEvent(store, viewer, id, (current) => {
    if (!current || !canAccess(current, branches)) throw eventNotFound();
    const groups = Array.isArray(input.groups)
      ? keepBranches(input.groups, current.groups, branches)
      : given.groups;
    record = normalizeEvent(
      { ...current, ...given, ...(groups ? { groups } : {}) },
      new Set([...branches, ...current.groups]),
      id,
    );
    if (!canAccess(record, branches)) {
      throw new ValidationError("the event would leave the editor's branches", {
        key: "validation.eventOwnBranch",
      });
    }
    return record;
  });
  return { record, change: saved?.number ?? null };
}

/** Delete one event. Its history is kept, so it can be undone. */
export async function deleteEvent(
  store: Store,
  id: string,
  viewer: Viewer,
  scope: EditScope = {},
): Promise<{ change: number }> {
  const branches = await eventBranches(store, viewer, scope);
  const saved = await saveEvent(store, viewer, id, (current) => {
    if (!current || !canAccess(current, branches)) throw eventNotFound();
    return null;
  });
  return { change: saved!.number };
}
