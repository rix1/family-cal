/**
 * Who sees what. `accessibleGroups` is the one rule: every read (calendar,
 * feed, mail, quiz, search) shows only people and events in these groups, and
 * every write is allowed only within them.
 */

import { type GroupInfo, isPersonalGroup, type Viewer } from "./model.ts";

/**
 * Branches the viewer follows, their own list, and other people's lists while
 * those are shared and followed.
 */
export function accessibleGroups(viewer: Viewer, groups: GroupInfo[]): GroupInfo[] {
  const { follow, followLists = [] } = viewer;
  const named = follow === "all" ? followLists : follow;
  return groups.filter((group) => {
    if (!isPersonalGroup(group)) return follow === "all" || named.includes(group.key);
    if (group.ownerId === viewer.id) return true;
    return Boolean(group.listed) && named.includes(group.key);
  });
}

/** The keys of `accessibleGroups`, for filtering people and events. */
export function accessibleKeys(viewer: Viewer, groups: GroupInfo[]): Set<string> {
  return new Set(accessibleGroups(viewer, groups).map((group) => group.key));
}

export interface EditScope {
  /** For the admin area: admins manage every branch, also those they don't follow. */
  anyBranch?: boolean;
}

/**
 * The keys of the groups where `viewer` may change things: those they have
 * access to and, in the admin area, every branch. Never someone else's private list.
 */
export function editableKeys(
  viewer: Viewer,
  groups: GroupInfo[],
  { anyBranch }: EditScope = {},
): Set<string> {
  const keys = accessibleKeys(viewer, groups);
  if (anyBranch && viewer.isAdmin) {
    for (const group of groups) if (!isPersonalGroup(group)) keys.add(group.key);
  }
  return keys;
}

/**
 * The groups a viewer may know exist and choose to follow: every branch, their
 * own list, and lists others have shared. Without a viewer: what a newcomer is
 * offered.
 */
export function visibleGroups(groups: GroupInfo[], viewer?: Viewer): GroupInfo[] {
  return groups.filter((group) =>
    !isPersonalGroup(group) || group.listed || (viewer && group.ownerId === viewer.id)
  );
}

/**
 * Keys of other people's lists this viewer has no access to. The admin area
 * works on everything except these: being an admin doesn't open private lists.
 */
export function othersPrivateKeys(viewer: Viewer, groups: GroupInfo[]): Set<string> {
  const accessible = accessibleKeys(viewer, groups);
  return new Set(
    groups
      .filter((group) => isPersonalGroup(group) && !accessible.has(group.key))
      .map((group) => group.key),
  );
}
