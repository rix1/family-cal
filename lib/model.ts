/**
 * Domain model for the family calendar.
 *
 * `Person` is the canonical fact. Birthdays are derived from `born`; explicit
 * life events (weddings, baptisms, ...) live in `FamilyEvent`. Per the
 * architecture, holidays, ages and "would have turned" are *computed*, never
 * stored.
 */

import type { Locale } from "./i18n.ts";

/**
 * A calendar date: `YYYY-MM-DD`, or `MM-DD` when the year is unknown. Only a
 * birth date may be saved without its year; readers accept it everywhere. Read
 * one with `splitDate` or `occurrenceInYear` (lib/dates.ts), not by slicing.
 */
export type PartialDate = string;

export interface Person {
  id: string;
  name: string;
  /** Birth date: `YYYY-MM-DD`, `MM-DD` when the year is unknown, or null. */
  born: PartialDate | null;
  /** Death date: `YYYY-MM-DD` or null. Drives "in memory" + remembrance. */
  died: PartialDate | null;
  /**
   * The single group this person belongs to (which branch of the family they
   * are). Required. Viewers see a person when they follow this group. Distinct
   * from `FamilyEvent.groups`, which stays a multi-tag (an occasion can surface
   * to several branches).
   */
  affiliation: string;
  /** Free text for informal color ("praktikant for Sigurd"). */
  notes: string;
}

export interface GroupInfo {
  key: string;
  label: string;
  /** Palette key from `group_colors.ts`; styles the group's badges. */
  color: string;
  /**
   * One friendly sentence explaining who the group covers ("Norwegian side —
   * everyone descending from ..."). Shown at signup and on the profile so
   * newcomers understand what they're choosing.
   */
  description?: string;
  /**
   * "branch" (absent = branch): an admin-defined side of the family, listed
   * for everyone. "personal": a viewer-created list ("Mine folk") — friends
   * and other people-only extras, private to its owner unless `listed`.
   * See docs/personal-groups.md.
   */
  kind?: "branch" | "personal";
  /** Owner's profile email (stable across token rotation). Personal groups only. */
  owner?: string;
  /** Personal groups only: shown in everyone's group picker. Default false. */
  listed?: boolean;
}

/** Branches are admin-defined; absent `kind` means branch (pre-feature records). */
export function isPersonalGroup(group: GroupInfo): boolean {
  return group.kind === "personal";
}

export const EVENT_KINDS = ["wedding", "baptism", "confirmation", "other"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/**
 * An explicit life event (wedding, baptism, ...). Every event recurs yearly by
 * nature — this app has no one-off events. Birthdays stay derived from
 * `Person.born` and never live here. People are referenced informally through
 * `@id` mentions in `notes`, not structurally.
 */
export interface FamilyEvent {
  id: string;
  kind: EventKind;
  title: string;
  /** `YYYY-MM-DD`. */
  date: PartialDate;
  /**
   * Visibility tags, like `Person.groups` (1+; overlapping or distinct are
   * both valid). A viewer sees the event when any group matches.
   */
  groups: string[];
  notes: string;
}

/**
 * A viewer's opt-in to the monthly birthday email. Absence on the viewer means
 * unsubscribed. The digest's content follows the viewer's followed `groups` — it
 * is no longer chosen independently — so this only records the address and timing.
 */
export interface NewsletterPreference {
  email: string;
  subscribedAt: string;
  updatedAt: string;
}

/**
 * A subscriber. The `token` is a capability: it both authorizes access to a feed
 * and identifies the viewer (for subsetting and, later, attribution). Rotating a
 * token revokes exactly one person.
 */
export interface Viewer {
  token: string;
  name: string;
  /** When this capability was issued. Absent only on seeded/test records. */
  createdAt?: string;
  /**
   * Profile email, collected at onboarding. Identifies the viewer for magic-link
   * login and seeds the newsletter. Distinct from `newsletter.email`, which is an
   * opt-in and whose absence means unsubscribed.
   */
  email: string;
  /** Explicit follow list of group tags. Empty = follows nothing. */
  groups: string[];
  /**
   * Whether this capability may administer the family: manage members and
   * invites, delete events, send the newsletter, read the audit log. Adding
   * and editing people/events is open to every active viewer.
   */
  isAdmin: boolean;
  /** Set when a newer capability is issued for the same named viewer. */
  expiredAt?: string;
  /**
   * Long-lived, read-only token for the iCal subscription feed. Kept separate
   * from `token` so it survives a replaced token (signing out everywhere) — a calendar
   * the family subscribed once keeps updating. Absent on legacy viewers until
   * first needed; `ensureFeedToken` backfills it.
   */
  feedToken?: string;
  /**
   * The language this member chose, for what reaches them outside the site (the
   * calendar feed). Absent until they pick one = Norwegian.
   */
  locale?: Locale;
  /** Monthly email opt-in. Absent = unsubscribed. */
  newsletter?: NewsletterPreference;
  /** Set once the welcome tour was finished or skipped; it never shows again. */
  welcomedAt?: string;
  /** Set when the getting-started checklist is dismissed ("I'll do this later"). */
  checklistDismissedAt?: string;
  /** Set when the passkey offer after an email sign-in was declined; it isn't made again. */
  passkeyOfferDeclinedAt?: string;
}

export function viewerIsActive(viewer: Viewer): boolean {
  return !viewer.expiredAt;
}

/**
 * A short-lived, single-use credential emailed for cross-device sign-in. Clicking
 * the link signs that device in as the named viewer; once used or expired, the
 * link itself grants nothing.
 */
export interface LoginToken {
  token: string;
  /** Normalized email this link authenticates. */
  email: string;
  /** The viewer the link signs in as when clicked. */
  viewerToken: string;
  createdAt: string;
  expiresAt: string;
  /** Set the moment the link is redeemed; a used token can't be redeemed again. */
  usedAt?: string;
}

export function loginTokenIsActive(token: LoginToken, now = new Date()): boolean {
  if (token.usedAt) return false;
  return new Date(token.expiresAt).getTime() > now.getTime();
}

/**
 * A WebAuthn credential (passkey) that signs its owner in without the email
 * round-trip. Bound to the profile email rather than a viewer token, so it
 * survives the token being replaced.
 */
export interface Passkey {
  /** Credential ID, base64url. */
  id: string;
  /** Owner's profile email (stable across token rotation). */
  email: string;
  /**
   * WebAuthn user handle, base64url. Random, and shared by all of one person's
   * passkeys so an authenticator replaces its entry instead of piling up copies.
   */
  userHandle: string;
  /** COSE public key, base64url. */
  publicKey: string;
  /** Signature counter last reported by the authenticator; 0 for synced passkeys. */
  counter: number;
  /** Device it was created on ("Mac", "iPhone"), to tell passkeys apart. May be "". */
  label: string;
  /** Transport hints from the browser, replayed in `excludeCredentials`. */
  transports: string[];
  createdAt: string;
  lastUsedAt?: string;
}

/** A reusable signup capability that creates viewer links until it expires. */
export interface Invite {
  token: string;
  createdAt: string;
  expiresAt: string;
  /** Admin permission inherited by every viewer created through this invite. */
  isAdmin: boolean;
  /** Max redemptions allowed. null/undefined = unlimited until expiry. */
  maxUses?: number | null;
  /** Redemptions so far. Absent on legacy invites = 0. */
  uses?: number;
}

export function inviteUsesRemaining(invite: Invite): number | null {
  if (invite.maxUses == null) return null;
  return Math.max(0, invite.maxUses - (invite.uses ?? 0));
}

export function inviteIsActive(invite: Invite, now = new Date()): boolean {
  if (new Date(invite.expiresAt).getTime() <= now.getTime()) return false;
  const remaining = inviteUsesRemaining(invite);
  return remaining === null || remaining > 0;
}

/**
 * "draft" can be edited. "sending" is claimed: content and recipients are
 * frozen, and some may still be waiting or need another try. "sent" is done.
 * The status only ever moves in that direction.
 */
export type NewsletterDraftStatus = "draft" | "sending" | "sent";

/** What happened to one recipient's copy of an issue. */
export interface NewsletterDelivery {
  name: string;
  /** Normalized address, unique within the issue. */
  email: string;
  /**
   * - `pending`: not tried yet.
   * - `sending`: claimed by a run that is about to mail it, or that died doing so.
   * - `sent`: accepted by the mail provider.
   * - `failed`: refused by the mail provider, so certainly not delivered.
   * - `unclear`: no answer, so it may or may not have gone out.
   * - `skipped`: left the calendar or unsubscribed before it went out.
   */
  status: "pending" | "sending" | "sent" | "failed" | "unclear" | "skipped";
  /** First try with the current key. The provider's protection against duplicates counts from here. */
  firstTriedAt?: string;
  /** The latest try. */
  triedAt?: string;
  /** Times the provider refused it. Each refusal starts over with a new key. */
  refusals?: number;
  /** Why it failed, for the admin page. */
  error?: string;
}

/**
 * One newsletter issue for one audience segment. Drafts are editable and their
 * recipient list stays dynamic; sending freezes both and records what happened
 * to each recipient.
 */
export interface NewsletterDraft {
  id: string;
  /** Target month, `YYYY-MM`. */
  month: string;
  /** Canonical group-segment key: sorted unique groups joined by `+`, or `all`. */
  segment: string;
  subject: string;
  /**
   * Editable heading shown inside the email template. Model-suggested at
   * generation time; absent means the deterministic "Bursdager i <måned>".
   */
  title?: string;
  /** Editable Markdown body. */
  body: string;
  /** Copyable, anonymous LLM prompt for the introduction. */
  prompt: string;
  /** Audience groups (normalized). Empty = all groups. */
  groups: string[];
  createdAt: string;
  updatedAt: string;
  status: NewsletterDraftStatus;
  sentAt?: string;
  sentBy?: string;
  /** How many the mail provider accepted. */
  recipientCount?: number;
  /** Set when sending starts. Absent on issues sent before this was recorded. */
  deliveries?: NewsletterDelivery[];
}

/** Client families that fetch the iCal feed, inferred from the User-Agent. */
export type FeedAgent = "google" | "apple" | "outlook" | "browser" | "other";

/**
 * Rolling sync record for one feed token — who fetches the iCal feed and what
 * they last got. One fixed-size record per token (the agent key set is closed),
 * so it never grows and needs no pruning. Keyed by `Viewer.feedToken`, which
 * survives session rotation, so the history follows the subscription.
 */
export interface FeedActivity {
  feedToken: string;
  /** ISO timestamp of the first recorded fetch. */
  firstFetchAt: string;
  /**
   * Content hash + time of the last response (200 or 304) — the anchor for
   * "your calendar changed since you last fetched it".
   */
  lastServed: { at: string; etag: string };
  /**
   * Per-client rolling state. `fetches` counts *recorded* fetches — writes are
   * throttled to about one per agent per hour, so it is a lower bound.
   */
  agents: Partial<Record<FeedAgent, { lastFetchAt: string; fetches: number }>>;
}

/** An append-only record of a change, keyed by who made it. */
export interface AuditEntry {
  /** ISO timestamp. */
  at: string;
  /** Display name of the acting viewer. */
  actor: string;
  action: string;
  /** Affected person id, when applicable. */
  targetId?: string;
  detail?: string;
  /** Coarse device a sign-in or sign-out came from ("" when unrecognized). Absent elsewhere. */
  device?: string;
  /**
   * Group keys the change touched (a person's affiliation, an event's tags).
   * Lets a future activity feed filter to "groups you follow" without joining
   * against people — which breaks for deletions. Absent on old entries.
   */
  groups?: string[];
}

/** Country codes used for holiday sets. */
export type Country = "NO" | "DK";

/** A normalized, render-ready calendar entry consumed by the iCal serializer. */
export interface CalEvent {
  uid: string;
  summary: string;
  description?: string;
  /** All-day anchor date. For recurring events this is the first occurrence. */
  start: CalDate;
  /** When true, emit `RRULE:FREQ=YEARLY`. */
  recurring: boolean;
  /** iCal `TRIGGER` values for embedded reminders, e.g. `"-PT15H"`. */
  reminders: string[];
  categories?: string[];
}

export interface CalDate {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
}
