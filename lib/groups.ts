/**
 * Personal groups and member-created branches (docs/personal-groups.md).
 *
 * The add-person form submits `affiliation` either as a real group key or as
 * one of two sentinels resolved here, server-side, before the person is
 * validated: `__personal__` files the person under the viewer's own list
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

/**
 * Follow a branch as well, if the viewer doesn't already and it isn't on its way
 * out. Returns them as they are now.
 */
async function followBranch(store: Store, viewer: Viewer, key: string): Promise<Viewer> {
  const updated = await store.updateFollow(
    viewer.id,
    (current, groups) =>
      current.follow === "all" || current.follow.includes(key) ||
        !groups.some((group) => group.key === key && !group.closing)
        ? null
        : { ...current, follow: [...current.follow, key].sort() },
  );
  return updated ?? viewer;
}

/**
 * Find the wanted group or add it, as one atomic step: of two requests creating
 * the same group at once, the second gets the first one's.
 */
async function findOrAddGroup(
  store: Store,
  find: (groups: GroupInfo[]) => GroupInfo | undefined,
  build: (groups: GroupInfo[]) => GroupInfo,
): Promise<{ group: GroupInfo; created: boolean }> {
  let group!: GroupInfo;
  const written = await store.updateGroups((groups) => {
    const existing = find(groups);
    if (existing) {
      group = existing;
      return null;
    }
    group = build(groups);
    // The wanted group isn't there, yet its key is: another kind of group holds
    // it. Refuse rather than silently merging worlds.
    if (groups.some(({ key }) => key === group.key)) {
      throw new ValidationError(`group key "${group.key}" already exists`);
    }
    return [...groups, group];
  });
  return { group, created: written !== null };
}

/** The viewer's own list, created (unlisted) on first use. */
export async function ensurePersonalGroup(store: Store, viewer: Viewer): Promise<GroupInfo> {
  const { group, created } = await findOrAddGroup(
    store,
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
  if (!created) return group;
  await store.appendAudit({
    at: new Date().toISOString(),
    actor: viewer.name,
    action: "create_list",
    detail: `Created personal list "${group.label}"`,
    groups: [group.key],
  });
  return group;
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
export async function ensureBranch(
  store: Store,
  viewer: Viewer,
  label: string,
): Promise<GroupInfo> {
  const trimmed = label.trim();
  if (!trimmed) {
    throw new ValidationError("new branch needs a name", { key: "validation.branchNameRequired" });
  }
  const wanted = slug(trimmed);
  const { group, created } = await findOrAddGroup(
    store,
    // Compare labels, never stored keys: a key keeps the spelling it was made
    // with, so it may stand for a different name than the same slug would today.
    (groups) => groups.find((group) => !isPersonalGroup(group) && slug(group.label) === wanted),
    (groups) => ({
      key: newBranchKey(trimmed),
      label: trimmed,
      color: nextFreeColor(groups.filter((g) => !isPersonalGroup(g)).map((g) => g.color)),
    }),
  );
  if (!created) return group;
  await store.appendAudit({
    at: new Date().toISOString(),
    actor: viewer.name,
    action: "create_group",
    detail: `Created branch "${group.label}"`,
    groups: [group.key],
  });
  return group;
}

/** Where a person or event is about to be filed. */
export interface Target {
  /** A real group key, or undefined when the form didn't say. */
  key: string | undefined;
  /** The viewer as they are now; they may have started following the group. */
  viewer: Viewer;
  /** The viewer didn't have the group before, so their page doesn't know it either. */
  isNew: boolean;
}

/**
 * Turn a form's affiliation into a real group key, creating the personal list
 * or a new branch when a sentinel asks for it. Filing someone under a branch
 * makes the viewer follow it: you should always see what you just added.
 * Whether they may write to the group is for `accessibleGroups` to say.
 */
export async function resolveAffiliation(
  store: Store,
  viewer: Viewer,
  affiliation: string | undefined,
  { anyBranch }: EditScope = {},
): Promise<Target> {
  // An admin tidying up branches is not choosing to follow them.
  if (anyBranch) return { key: affiliation, viewer, isNew: false };
  if (affiliation === PERSONAL_AFFILIATION) {
    return { key: (await ensurePersonalGroup(store, viewer)).key, viewer, isNew: true };
  }
  let key = affiliation;
  if (affiliation?.startsWith(NEW_BRANCH_PREFIX)) {
    key = (await ensureBranch(store, viewer, affiliation.slice(NEW_BRANCH_PREFIX.length))).key;
  }
  const group = (await store.listGroups()).find((candidate) => candidate.key === key);
  if (!group || isPersonalGroup(group)) return { key, viewer, isNew: false };
  const follower = await followBranch(store, viewer, group.key);
  return { key, viewer: follower, isNew: key !== affiliation || follower !== viewer };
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
