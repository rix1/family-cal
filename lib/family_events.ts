import {
  EVENT_KINDS,
  type EventKind,
  type FamilyEvent,
  isPersonalGroup,
  type Viewer,
} from "./model.ts";
import { accessibleGroups } from "./access.ts";
import { slug } from "./dates.ts";
import { ValidationError, validDate } from "./people.ts";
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

/** Validate and normalize one input into a new FamilyEvent with a server-made id. */
export function normalizeEvent(input: FamilyEventInput, knownGroups: Set<string>): FamilyEvent {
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

  const id = `${kind}-${slug(title)}-${crypto.randomUUID().slice(0, 8)}`;

  return { id, kind, title, date, groups, notes: (input.notes ?? "").trim() };
}

/**
 * Validate and create one event, assigning an id and auditing the editor.
 * Every group must be one `viewer` has access to; the admin area passes
 * `anyBranch`, since admins manage branches they don't follow themselves.
 */
export async function addEvent(
  store: Store,
  input: FamilyEventInput,
  viewer: Viewer,
  options: { anyBranch?: boolean } = {},
): Promise<FamilyEvent> {
  // Events are shared family milestones, so they tag branches only — personal
  // lists are people-only by design (docs/personal-groups.md, question 2).
  const groups = await store.listGroups();
  const allowed = options.anyBranch ? groups : accessibleGroups(viewer, groups);
  const knownGroups = new Set(
    allowed.filter((group) => !isPersonalGroup(group)).map((group) => group.key),
  );
  const event = normalizeEvent(input, knownGroups);
  await store.upsertEvent(event);
  await store.appendAudit({
    at: new Date().toISOString(),
    actor: viewer.name,
    action: "create_event",
    targetId: event.id,
    detail: `Added ${event.kind} "${event.title}" on ${event.date}`,
    groups: event.groups,
  });
  return event;
}
