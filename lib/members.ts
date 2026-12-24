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
  isAdmin?: boolean;
}

/** Trim, drop duplicates and sort a follow list, checking it against `groups`. */
function normalizeFollow(follow: Follow, groups: GroupInfo[], viewer?: Viewer): Follow {
  if (follow === "all") return "all";
  const known = new Set(visibleGroups(groups, viewer).map((group) => group.key));
  const keys = [...new Set(follow.map((key) => key.trim()).filter(Boolean))].sort();
  for (const key of keys) {
    if (!known.has(key)) {
      throw new ValidationError(`unknown group "${key}"`, { key: "validation.branchUnknown" });
    }
  }
  return keys;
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
    follow: normalizeFollow(input.follow ?? "all", groups),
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
  const viewer = await store.upsertViewer(newMember(input, await store.listGroups()));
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
  const invite = await store.getInvite(inviteToken);
  if (!invite) return null;
  const viewer = newMember({ ...input, isAdmin: invite.isAdmin }, await store.listGroups());
  const counted = await store.updateInvite(
    inviteToken,
    (current) =>
      inviteIsActive(current, now) ? { ...current, uses: (current.uses ?? 0) + 1 } : null,
    viewer,
  );
  if (!counted) return null;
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
 * Take away a member's access: every device, link and calendar subscription
 * stops working. What they own stays. False if they had none.
 */
export async function removeAccess(store: Store, id: string, actor: string): Promise<boolean> {
  const at = new Date().toISOString();
  const removed = await store.updateViewer(
    id,
    (current) =>
      viewerIsActive(current)
        ? { ...current, expiredAt: at, signInEpoch: (current.signInEpoch ?? 0) + 1 }
        : null,
  );
  if (!removed) return false;
  await store.appendAudit({
    at,
    actor,
    action: "expire_viewer",
    targetId: id,
    detail: `Expired access for ${removed.name}`,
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
 * What ticking `keys` in a list of groups means: every branch and nothing else
 * is the whole family, including branches created later.
 */
export function followFromKeys(keys: string[], groups: GroupInfo[]): Follow {
  const branches = groups.filter((group) => !isPersonalGroup(group)).map((group) => group.key);
  const wanted = new Set(keys);
  return wanted.size === branches.length && branches.every((key) => wanted.has(key)) ? "all" : keys;
}

/**
 * Change what a member follows, which drives the calendar, the subscription
 * and mail alike. Throws `ValidationError` for a group they can't follow.
 */
export async function setFollow(store: Store, viewer: Viewer, follow: Follow): Promise<Viewer> {
  const next = normalizeFollow(follow, await store.listGroups(), viewer);
  const updated = await store.updateViewer(viewer.id, (current) => ({ ...current, follow: next }));
  if (!updated) throw new ValidationError("member not found");
  await store.appendAudit({
    at: new Date().toISOString(),
    actor: viewer.name,
    action: "viewer_groups",
    targetId: viewer.id,
    detail: `Following: ${next === "all" ? "the whole family" : next.join(", ") || "none"}`,
    groups: next === "all" ? undefined : next,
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
 * calendar app that uses it.
 */
export async function replaceFeedToken(store: Store, viewer: Viewer): Promise<Viewer> {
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
    actor: viewer.name,
    action: "feed_replace",
    targetId: viewer.id,
    detail: "Replaced the calendar subscription address",
  });
  return updated;
}
