/**
 * Personal groups and member-created branches (docs/personal-groups.md).
 *
 * The add-person form submits `affiliation` either as a real group key or as
 * one of two sentinels resolved here, server-side, before the person is
 * validated: `__personal__` files the person under the viewer's own list
 * ("Mine folk", created unlisted on first use), and `__new__:<label>` creates
 * a new branch anyone can follow. Creating either auto-follows the creator —
 * you should always see what you just added.
 */

import { slug } from "./dates.ts";
import { nextFreeColor, PERSONAL_GROUP_COLOR } from "./group_colors.ts";
import { type GroupInfo, isPersonalGroup, type Viewer } from "./model.ts";
import { ValidationError } from "./people.ts";
import type { Store } from "./store.ts";

export const PERSONAL_AFFILIATION = "__personal__";
export const NEW_BRANCH_PREFIX = "__new__:";

/** The viewer's own list, if they created one. Ownership is by profile email. */
export function ownPersonalGroup(groups: GroupInfo[], email: string): GroupInfo | undefined {
  return groups.find((group) => isPersonalGroup(group) && group.owner === email);
}

/** "Halvor" → "Halvors folk"; names already ending in s get an apostrophe. */
function personalLabel(viewerName: string): string {
  const first = viewerName.trim().split(/\s+/)[0] || viewerName.trim();
  return /s$/i.test(first) ? `${first}' folk` : `${first}s folk`;
}

async function followGroup(store: Store, viewer: Viewer, key: string): Promise<void> {
  await store.updateViewer(
    viewer.token,
    (current) =>
      current.groups.includes(key) ? null : { ...current, groups: [...current.groups, key].sort() },
  );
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
    (groups) => ownPersonalGroup(groups, viewer.email),
    () => ({
      key: `list-${slug(viewer.email)}`,
      label: personalLabel(viewer.name),
      color: PERSONAL_GROUP_COLOR.key,
      kind: "personal",
      owner: viewer.email,
      listed: false,
    }),
  );
  if (!created) return group;
  await followGroup(store, viewer, group.key);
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
    (groups) => {
      const taken = new Set(groups.map(({ key }) => key));
      let key = wanted;
      for (let n = 2; taken.has(key); n++) key = `${wanted}-${n}`;
      return {
        key,
        label: trimmed,
        color: nextFreeColor(groups.filter((g) => !isPersonalGroup(g)).map((g) => g.color)),
      };
    },
  );
  await followGroup(store, viewer, group.key);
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

/**
 * Turn the add-person form's affiliation into a real group key, creating the
 * personal list or a new branch when a sentinel asks for it.
 */
export async function resolveAffiliation(
  store: Store,
  viewer: Viewer,
  affiliation: string | undefined,
): Promise<string | undefined> {
  if (affiliation === PERSONAL_AFFILIATION) {
    return (await ensurePersonalGroup(store, viewer)).key;
  }
  if (affiliation?.startsWith(NEW_BRANCH_PREFIX)) {
    return (await ensureBranch(store, viewer, affiliation.slice(NEW_BRANCH_PREFIX.length))).key;
  }
  return affiliation;
}

/**
 * The groups a viewer may see named anywhere (pickers, calendar filter):
 * branches, their own lists, and lists others have shared. Other people's
 * unlisted lists stay invisible even if a stale follow-list references one.
 */
export function visibleGroups(groups: GroupInfo[], viewerEmail: string): GroupInfo[] {
  return groups.filter(
    (group) => !isPersonalGroup(group) || group.listed || group.owner === viewerEmail,
  );
}
