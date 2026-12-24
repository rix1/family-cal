/**
 * Personal groups and member-created branches (docs/personal-groups.md).
 *
 * The add-person form submits `affiliation` either as a real group key or as
 * one of two sentinels resolved here, server-side, as the person is saved:
 * `__personal__` files the person under the viewer's own list
 * ("Mine folk", created unlisted on first use), and `__new__:<label>` creates
 * a new branch anyone can follow.
 */

import type { EditScope } from "./access.ts";
import { slug } from "./dates.ts";
import { nextFreeColor, PERSONAL_GROUP_COLOR } from "./group_colors.ts";
import { type GroupInfo, isPersonalGroup, type Viewer } from "./model.ts";
import { ValidationError } from "./people.ts";
import type { Store } from "./store.ts";

export const PERSONAL_AFFILIATION = "__personal__";
export const NEW_BRANCH_PREFIX = "__new__:";

/** The viewer's own list, if they created one. */
export function ownPersonalGroup(groups: GroupInfo[], viewer: Viewer): GroupInfo | undefined {
  return groups.find((group) => isPersonalGroup(group) && group.ownerId === viewer.id);
}

/** "Halvor" → "Halvors folk"; names already ending in s get an apostrophe. */
function personalLabel(viewerName: string): string {
  const first = viewerName.trim().split(/\s+/)[0] || viewerName.trim();
  return /s$/i.test(first) ? `${first}' folk` : `${first}s folk`;
}

/** `viewer` as they are after following the branches among `keys` as well. */
function following(viewer: Viewer, keys: string[], groups: GroupInfo[]): Viewer {
  const { follow } = viewer;
  if (follow === "all") return viewer;
  const added = groups
    .filter((group) => keys.includes(group.key) && !isPersonalGroup(group) && !group.closing)
    .map(({ key }) => key)
    .filter((key) => !follow.includes(key));
  return added.length ? { ...viewer, follow: [...follow, ...added].sort() } : viewer;
}

/**
 * Save something in the groups `keys`. Filing it under a branch makes the viewer
 * follow it: you should always see what you just added. `save` gets them as they
 * will be then, and nothing changes for them unless it goes through.
 */
export async function saveAndFollow<T>(
  store: Store,
  viewer: Viewer,
  keys: string[],
  save: (viewer: Viewer) => Promise<T>,
  groups?: GroupInfo[],
): Promise<T> {
  const follower = following(viewer, keys, groups ?? await store.listGroups());
  const saved = await save(follower);
  if (follower !== viewer) {
    await store.updateFollow(viewer.id, (current, groups) => {
      const next = following(current, keys, groups);
      return next === current ? null : next;
    });
  }
  return saved;
}

/** Someone else made the same group just now, so theirs is the one to use. */
class GroupTaken extends Error {}

/** A group to store in the same commit as the first person in it. */
export interface NewGroup {
  group: GroupInfo;
  /** The groups with it among them. */
  addTo: (groups: GroupInfo[]) => GroupInfo[];
}

/** The group `find` finds or, when there is none, how to make it. */
function findOrPlan(
  groups: GroupInfo[],
  find: (groups: GroupInfo[]) => GroupInfo | undefined,
  build: () => GroupInfo,
): { group: GroupInfo; newGroup?: NewGroup } {
  const existing = find(groups);
  if (existing) return { group: existing };
  const group = build();
  const addTo = (current: GroupInfo[]) => {
    if (find(current)) throw new GroupTaken();
    return [...current, group];
  };
  return { group, newGroup: { group, addTo } };
}

/** The viewer's own list, unlisted when it has to be made. */
function personalGroup(viewer: Viewer, groups: GroupInfo[]) {
  return findOrPlan(
    groups,
    (groups) => ownPersonalGroup(groups, viewer),
    () => ({
      key: `list-${crypto.randomUUID().slice(0, 8)}`,
      label: personalLabel(viewer.name),
      color: PERSONAL_GROUP_COLOR.key,
      kind: "personal",
      ownerId: viewer.id,
      listed: false,
    }),
  );
}

/**
 * A key for a new branch, unlike any there is or has been. If it could be that of
 * a branch merged or deleted earlier, a page or a merge that still means the old
 * one would act on the new.
 */
export function newBranchKey(label: string): string {
  return `${slug(label)}-${crypto.randomUUID().slice(0, 8)}`;
}

/**
 * A member-created branch. A label matching an existing branch (case- and
 * slug-insensitively) resolves to that branch instead of erroring — the
 * server-side twin of the typeahead's near-match suggestion.
 */
function branchCalled(label: string, groups: GroupInfo[]) {
  const trimmed = label.trim();
  if (!trimmed) {
    throw new ValidationError("new branch needs a name", { key: "validation.branchNameRequired" });
  }
  const wanted = slug(trimmed);
  return findOrPlan(
    groups,
    // Compare labels, never stored keys: a key keeps the spelling it was made
    // with, so it may stand for a different name than the same slug would today.
    (groups) => groups.find((group) => !isPersonalGroup(group) && slug(group.label) === wanted),
    () => ({
      key: newBranchKey(trimmed),
      label: trimmed,
      color: nextFreeColor(groups.filter((g) => !isPersonalGroup(g)).map((g) => g.color)),
    }),
  );
}

/** Where a person is about to be filed. */
export interface Target {
  /** A group key, or undefined when the form didn't say. */
  key: string | undefined;
  /** The viewer as they are once it is saved, following the group. */
  viewer: Viewer;
  /** The viewer didn't have the group before, so their page doesn't know it either. */
  isNew: boolean;
  /** The group, when saving has to make it. */
  newGroup?: NewGroup;
}

/** How often to look again when others make the same group at the same moment. */
const MAX_ATTEMPTS = 20;

/**
 * Save a person under a form's affiliation: a group key, or a sentinel that asks
 * for the viewer's own list or a new branch. `save` gets the real key, and has to
 * pass `newGroup` on to the store, so that a group is only made along with the
 * person in it. Whether they may write to the group is for `editableKeys` to say.
 */
export async function saveUnder<T>(
  store: Store,
  viewer: Viewer,
  affiliation: string | undefined,
  { anyBranch }: EditScope,
  save: (target: Target) => Promise<T>,
): Promise<{ saved: T; target: Target }> {
  // An admin tidying up branches is not choosing to follow them.
  if (anyBranch) {
    const target = { key: affiliation, viewer, isNew: false };
    return { saved: await save(target), target };
  }
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const groups = await store.listGroups();
    const found = affiliation === PERSONAL_AFFILIATION
      ? personalGroup(viewer, groups)
      : affiliation?.startsWith(NEW_BRANCH_PREFIX)
      ? branchCalled(affiliation.slice(NEW_BRANCH_PREFIX.length), groups)
      : undefined;
    const key = found?.group.key ?? affiliation;
    const newGroup = found?.newGroup;
    let target!: Target;
    let saved: T;
    try {
      saved = await saveAndFollow(
        store,
        viewer,
        key === undefined ? [] : [key],
        (follower) => {
          const isNew = key !== affiliation || follower !== viewer;
          target = { key, viewer: follower, isNew, newGroup };
          return save(target);
        },
        newGroup ? [...groups, newGroup.group] : groups,
      );
    } catch (error) {
      if (error instanceof GroupTaken) continue;
      throw error;
    }
    if (newGroup) await recordNewGroup(store, viewer, newGroup.group);
    return { saved, target };
  }
  throw new Error("Gave up making a group: too many made at once");
}

async function recordNewGroup(store: Store, viewer: Viewer, group: GroupInfo): Promise<void> {
  const personal = isPersonalGroup(group);
  await store.appendAudit({
    at: new Date().toISOString(),
    actor: viewer.name,
    action: personal ? "create_list" : "create_group",
    detail: `Created ${personal ? "personal list" : "branch"} "${group.label}"`,
    groups: [group.key],
  });
}

/** The group a target is about, for a page that doesn't know it yet; otherwise undefined. */
export async function groupBrief(store: Store, { key, isNew }: Target) {
  const group = isNew && (await store.listGroups()).find((candidate) => candidate.key === key);
  if (!group) return undefined;
  return {
    key: group.key,
    label: group.label,
    color: group.color,
    ...(isPersonalGroup(group) ? { kind: "personal" as const } : {}),
  };
}
