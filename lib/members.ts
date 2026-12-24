/**
 * Members: who they are, what they follow, and their calendar address. How they
 * prove who they are lives in login.ts and passkeys.ts; what they may see, in
 * access.ts.
 */

import { accessibleKeys, visibleGroups } from "./access.ts";
import { normalizeEmail } from "./email.ts";
import {
  type Follow,
  type GroupInfo,
  inviteIsActive,
  isPersonalGroup,
  type Viewer,
  viewerIsActive,
} from "./model.ts";
import { ValidationError } from "./people.ts";
import type { Store } from "./store.ts";
import { hashToken, randomToken } from "./tokens.ts";

export interface NewMember {
  name: string;
  /** Optional; blank counts as none. */
  email?: string | null;
  /** Default: the whole family. */
  follow?: Follow;
  followLists?: string[];
  isAdmin?: boolean;
}

/** What a member follows, as it is stored. */
type Following = Pick<Viewer, "follow" | "followLists">;

/**
 * Trim, drop duplicates and sort what a member follows, checking it against
 * `groups`. A branch that is being merged counts as the one it is merged into,
 * and one that is being deleted as none: whoever empties it may already have
 * been past this member.
 */
function checkedFollow(
  { follow = "all", followLists = [] }: Partial<Following>,
  groups: GroupInfo[],
  viewer?: Viewer,
): Following {
  const known = new Map(visibleGroups(groups, viewer).map((group) => [group.key, group]));
  const named = [...follow === "all" ? [] : follow, ...followLists];
  const keys = named.map((key) => key.trim()).filter(Boolean).flatMap((key) => {
    const group = known.get(key);
    if (!group) {
      throw new ValidationError(`unknown group "${key}"`, { key: "validation.branchUnknown" });
    }
    return group.closing ? group.closing.into ?? [] : key;
  });
  const sorted = [...new Set(keys)].sort();
  if (follow !== "all") return { follow: sorted };
  const lists = sorted.filter((key) => isPersonalGroup(known.get(key)!));
  return { follow, ...(lists.length ? { followLists: lists } : {}) };
}

/** A valid, not yet stored member with a fresh id and calendar address. */
export function newMember(input: NewMember, groups: GroupInfo[]): Viewer {
  const name = input.name.trim();
  if (!name) throw new ValidationError("name is required", { key: "validation.nameRequired" });
  return {
    id: randomToken().slice(0, 24),
    name,
    createdAt: new Date().toISOString(),
    email: input.email?.trim() ? normalizeEmail(input.email) : undefined,
    ...checkedFollow(input, groups),
    isAdmin: input.isAdmin ?? false,
    feedToken: randomToken(),
  };
}

/** Create a member on an admin's behalf. Several may share a name or an address. */
export async function createMember(
  store: Store,
  input: NewMember,
  actor: string,
): Promise<Viewer> {
  const viewer = await store.createViewer((groups) => newMember(input, groups));
  await store.appendAudit({
    at: viewer.createdAt!,
    actor,
    action: "create_viewer",
    targetId: viewer.id,
    detail: `Added ${viewer.name}${viewer.isAdmin ? " as an administrator" : ""}`,
  });
  return viewer;
}

/**
 * Create a member through an invite. The signup is counted and the member
 * stored in one step, so a signup limit holds however many people join at
 * once. Null when the invite is unknown, expired or used up.
 */
export async function joinThroughInvite(
  store: Store,
  inviteToken: string,
  input: Omit<NewMember, "isAdmin">,
  now = new Date(),
): Promise<Viewer | null> {
  const viewer = await store.createViewerThroughInvite(
    inviteToken,
    (current) =>
      inviteIsActive(current, now) ? { ...current, uses: (current.uses ?? 0) + 1 } : null,
    (invite, groups) => newMember({ ...input, isAdmin: invite.isAdmin }, groups),
  );
  if (!viewer) return null;
  await store.appendAudit({
    at: now.toISOString(),
    actor: viewer.name,
    action: "accept_invite",
    targetId: viewer.id,
    detail: "Joined through an invite",
  });
  return viewer;
}

/**
 * Change a member's name and address. A new address has to be confirmed anew
 * (`requestEmailVerification`), and links mailed to the old one stop working.
 */
export async function updateMember(
  store: Store,
  id: string,
  input: { name: string; email: string },
  actor: string,
): Promise<{ member: Viewer; emailChanged: boolean }> {
  const name = input.name.trim();
  if (!name) throw new ValidationError("name is required", { key: "validation.nameRequired" });
  const email = input.email.trim() ? normalizeEmail(input.email) : undefined;
  let changed: string[] = [];
  const updated = await store.updateViewer(id, (current) => {
    changed = [
      ...(name === current.name ? [] : ["name"]),
      ...(email === current.email ? [] : ["email address"]),
    ];
    if (!changed.length) return null;
    const { email: _, emailVerifiedAt, ...rest } = current;
    return {
      ...rest,
      name,
      ...(email && { email }),
      ...(email === current.email && emailVerifiedAt && { emailVerifiedAt }),
    };
  });
  const member = updated ?? await store.getViewer(id);
  if (!member) throw new ValidationError("member not found");
  if (updated) {
    await store.appendAudit({
      at: new Date().toISOString(),
      actor,
      action: "update_viewer",
      targetId: id,
      detail: `Changed the ${changed.join(" and ")} of ${member.name}`,
    });
  }
  return { member, emailChanged: changed.includes("email address") };
}

// --- Who has access, and who is an administrator ---

/** Throws when nobody but `id` is an administrator. */
export function requireAnotherAdmin(id: string, members: Viewer[]): void {
  if (!members.some((other) => other.id !== id && other.isAdmin && viewerIsActive(other))) {
    throw new ValidationError(
      "Someone has to be an administrator. Give the role to another first.",
    );
  }
}

/**
 * One admin's change of another member's role or access. The admin has to be one
 * still when it is stored: another may have acted at the same moment.
 */
function asAdmin(
  store: Store,
  id: string,
  admin: Viewer,
  change: (current: Viewer) => Viewer | null,
): Promise<Viewer | null> {
  if (id === admin.id) {
    throw new ValidationError("You can't change this for yourself. Ask another administrator.");
  }
  return store.updateMembership(id, (current, members) => {
    if (!members.some((one) => one.id === admin.id && one.isAdmin && viewerIsActive(one))) {
      throw new ValidationError("You are no longer an administrator.");
    }
    const next = change(current);
    if (next && !(next.isAdmin && viewerIsActive(next))) requireAnotherAdmin(id, members);
    return next;
  });
}

/** Make a member an administrator, or an ordinary member again. False if they already were. */
export async function setAdminRole(
  store: Store,
  id: string,
  isAdmin: boolean,
  admin: Viewer,
): Promise<boolean> {
  const updated = await asAdmin(
    store,
    id,
    admin,
    (current) => current.isAdmin === isAdmin ? null : { ...current, isAdmin },
  );
  if (!updated) return false;
  await store.appendAudit({
    at: new Date().toISOString(),
    actor: admin.name,
    action: "viewer_role",
    targetId: id,
    detail: isAdmin
      ? `Made ${updated.name} an administrator`
      : `${updated.name} is no longer an administrator`,
  });
  return true;
}

/**
 * Take away a member's access: every device, link and calendar subscription
 * stops working. What they own stays. False if they had none.
 */
export async function removeAccess(store: Store, id: string, admin: Viewer): Promise<boolean> {
  const at = new Date().toISOString();
  const removed = await asAdmin(
    store,
    id,
    admin,
    (current) =>
      viewerIsActive(current)
        ? { ...current, expiredAt: at, signInEpoch: (current.signInEpoch ?? 0) + 1 }
        : null,
  );
  if (!removed) return false;
  await store.appendAudit({
    at,
    actor: admin.name,
    action: "expire_viewer",
    targetId: id,
    detail: `Removed access for ${removed.name}`,
  });
  return true;
}

/**
 * Give access back. Their calendar address and passkeys work again; earlier
 * devices and links don't. False if they had access.
 */
export async function restoreAccess(store: Store, id: string, admin: Viewer): Promise<boolean> {
  const restored = await asAdmin(store, id, admin, (current) => {
    if (viewerIsActive(current)) return null;
    const { expiredAt: _, ...rest } = current;
    return rest;
  });
  if (!restored) return false;
  await store.appendAudit({
    at: new Date().toISOString(),
    actor: admin.name,
    action: "restore_viewer",
    targetId: id,
    detail: `Gave access back to ${restored.name}`,
  });
  return true;
}

/** Say which person in the calendar this member is, or null for none. */
export async function setOwnPerson(
  store: Store,
  viewer: Viewer,
  personId: string | null,
): Promise<void> {
  if (personId !== null) {
    const person = await store.getPerson(personId);
    const accessible = accessibleKeys(viewer, await store.listGroups());
    if (!person || !accessible.has(person.affiliation)) {
      throw new ValidationError("person not found", { key: "validation.personNotFound" });
    }
  }
  await store.updateViewer(viewer.id, ({ personId: _, ...current }) => ({
    ...current,
    ...(personId === null ? {} : { personId }),
  }));
}

/** The active members with this address; more than one when a couple shares it. */
export async function membersByEmail(store: Store, email: string): Promise<Viewer[]> {
  return (await store.listViewers())
    .filter((viewer) => viewerIsActive(viewer) && viewer.email === email);
}

/**
 * Where to send this member anything other than sign-in and confirmation mail:
 * an address that has been shown to reach them, or null.
 */
export function mailAddress(viewer: Viewer): string | null {
  return viewer.email && viewer.emailVerifiedAt ? viewer.email : null;
}

// --- Following ---

/**
 * What a form where people choose whom to follow says (components/GroupPicker.tsx).
 * The branches are sent along when they chose the whole family, but aren't shown
 * then and mean nothing.
 */
export function followFromForm(form: FormData): Required<Following> {
  const keys = (field: string) => form.getAll(field).map(String);
  return {
    follow: form.get("family") === "all" ? "all" : keys("groups"),
    followLists: keys("lists"),
  };
}

/**
 * Change what a member follows, which drives the calendar, the subscription
 * and mail alike. Throws `ValidationError` for a group they can't follow.
 */
export async function setFollow(
  store: Store,
  viewer: Viewer,
  follow: Follow,
  followLists: string[] = [],
): Promise<Viewer> {
  let groups: GroupInfo[] = [];
  const updated = await store.updateFollow(viewer.id, (current, now) => {
    groups = now;
    const { follow: _, followLists: __, ...rest } = current;
    return { ...rest, ...checkedFollow({ follow, followLists }, now, current) };
  });
  if (!updated) throw new ValidationError("member not found");
  const all = updated.follow === "all";
  const named = updated.follow === "all" ? updated.followLists ?? [] : updated.follow;
  // Someone's own list may be private, now or later, so the log only counts those.
  const branches = groups.filter((group) => !isPersonalGroup(group) && named.includes(group.key));
  const lists = named.length - branches.length;
  const names = [
    ...(all ? ["the whole family"] : []),
    ...branches.map((group) => group.label),
    ...(lists ? [`${lists} personal ${lists === 1 ? "list" : "lists"}`] : []),
  ];
  await store.appendAudit({
    at: new Date().toISOString(),
    actor: viewer.name,
    action: "viewer_groups",
    targetId: viewer.id,
    detail: `Following: ${names.join(", ") || "none"}`,
    groups: all ? undefined : branches.map((group) => group.key),
  });
  return updated;
}

// --- Calendar subscription ---

/** The address a member's calendar app subscribes to. */
export function feedUrl(viewer: Viewer, baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/cal/${viewer.feedToken}.ics`;
}

/** The member a calendar address belongs to, active or not, or null. */
export async function viewerByFeedToken(store: Store, token: string): Promise<Viewer | null> {
  if (!token) return null;
  const hash = await hashToken(token);
  const viewers = await store.listViewers();
  return viewers.find((viewer) =>
    viewer.feedToken === token || viewer.oldFeedTokenHashes?.includes(hash)
  ) ?? null;
}

/**
 * Give a member a new calendar address. The old one stops working, in every
 * calendar app that uses it. `actor` is who did it, when that isn't the member.
 */
export async function replaceFeedToken(
  store: Store,
  viewer: Viewer,
  actor = viewer.name,
): Promise<Viewer> {
  let replaced = "";
  const updated = await store.updateViewer(
    viewer.id,
    ({ oldFeedTokenHashes: _, ...current }) => {
      replaced = current.feedToken;
      return { ...current, feedToken: randomToken() };
    },
  );
  if (!updated) throw new ValidationError("member not found");
  await store.deleteFeedActivity(replaced);
  await store.appendAudit({
    at: new Date().toISOString(),
    actor,
    action: "feed_replace",
    targetId: viewer.id,
    detail: `Replaced the calendar address of ${viewer.name}`,
  });
  return updated;
}
