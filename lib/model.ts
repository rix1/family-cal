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
  /** `+` and digits, see lib/phone.ts. Only for the pages: never in a feed, mail or print. */
  phone?: string;
  /** Id of their current `Photo`. Same rule as `phone`. */
  photo?: string;
  /**
   * Ids of their parents: two at most, unless people with different access
   * entered different ones. Change relations through lib/relations.ts, and
   * leave out those a viewer can't see with `visiblePeople`. An id may point to
   * someone who has been deleted; it is ignored, and works again if they return.
   */
  parents?: string[];
  /** Ids of their partner, stored on both. One, with the same exception. */
  partners?: string[];
}

/**
 * A small picture of a person, stored beside them under their id. A new upload
 * gets a new id and leaves the earlier ones, so an older version of the person
 * still finds its photo.
 */
export interface Photo {
  id: string;
  type: "image/jpeg" | "image/webp";
  bytes: Uint8Array;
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
  /** The member whose list it is. Personal groups only. */
  ownerId?: string;
  /** Personal groups only: shown in everyone's group picker. Default false. */
  listed?: boolean;
  /**
   * Set while a branch is being merged into another, or deleted (`into` is
   * null). Nothing new can be filed under it, so it can be emptied for good.
   */
  closing?: { into: string | null };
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

/** The records members edit together, which keep a history. */
export interface Records {
  person: Person;
  event: FamilyEvent;
}
export type RecordKind = keyof Records;

/** One change to a person or an event, with the whole record before and after it. */
export interface RecordChange<K extends RecordKind = RecordKind> {
  kind: K;
  id: string;
  /** Counts up from 1 for each record. */
  number: number;
  /** Counts up for every save. One save can change several people. */
  save: number;
  /** Place in the save. The one that was edited is 0; the others follow from it. */
  part: number;
  at: string;
  /** The member who made it, and their name at the time. */
  actorId: string;
  actor: string;
  /** Null when this change created the record. */
  before: Records[K] | null;
  /** Null when this change deleted the record. */
  after: Records[K] | null;
  /** The change this one took back. */
  undoes?: number;
  /**
   * On the last change of someone deleted, once an admin has begun to remove
   * them for good: it can't be undone, only finished.
   */
  erasing?: true;
}

/**
 * A viewer's opt-in to the monthly birthday email. Absence on the viewer means
 * unsubscribed. It goes to the viewer's own verified address and covers the
 * groups they have access to, so this only records the timing.
 */
export interface NewsletterPreference {
  subscribedAt: string;
  updatedAt: string;
}

/**
 * "all" is every family branch, including ones created later, and never
 * someone's personal list. Otherwise an explicit list of group keys; empty
 * follows nothing.
 */
export type Follow = "all" | string[];

/**
 * A family member with access. Everything that belongs to them refers to `id`,
 * which never changes; names and email addresses can change and be shared.
 */
export interface Viewer {
  id: string;
  name: string;
  /** Absent only on seeded/test records. */
  createdAt?: string;
  /** Normalized. Optional, and a couple may share one. */
  email?: string;
  /** Set when a link mailed to `email` was used. Cleared when the address changes. */
  emailVerifiedAt?: string;
  follow: Follow;
  /**
   * Shared lists followed besides the whole family. Only together with `"all"`;
   * in an explicit list they are among the other keys.
   */
  followLists?: string[];
  /**
   * Whether this member may administer the family: manage members and invites,
   * remove people for good, send the newsletter, read the audit log. Adding,
   * editing and deleting people and events is open to every active member.
   */
  isAdmin: boolean;
  /** Set when an admin removed this member's access. */
  expiredAt?: string;
  /**
   * Counts how many times every session and sign-in link was cut off. Those made
   * under an earlier number no longer work. Absent = 0.
   */
  signInEpoch?: number;
  /** The person in the calendar who is this member ("Dette er meg"). */
  personId?: string;
  /** The secret part of the calendar subscription address. Read-only access, replaceable. */
  feedToken: string;
  /** Hashes of older calendar addresses that still work, until the address is replaced. */
  oldFeedTokenHashes?: string[];
  /**
   * The language this member chose, for what reaches them outside the site (the
   * calendar feed). Absent until they pick one = Norwegian.
   */
  locale?: Locale;
  /** Monthly email opt-in. Absent = unsubscribed. */
  newsletter?: NewsletterPreference;
  /** When the "Bursdag i morgen" mail was switched on. Absent = off. */
  remindersSince?: string;
  /** Set once the welcome screen was closed; it never shows again. */
  welcomedAt?: string;
  /** Set when the passkey offer after an email sign-in was declined; it isn't made again. */
  passkeyOfferDeclinedAt?: string;
}

export function viewerIsActive(viewer: Viewer): boolean {
  return !viewer.expiredAt;
}

export type SignInMethod = "email" | "passkey" | "link" | "invite";

/** One signed-in device. The device holds the token; only its hash is stored. */
export interface Session {
  /** Hash of the token in the session cookie. */
  id: string;
  viewerId: string;
  /** The viewer's `signInEpoch` when this session started. */
  epoch: number;
  method: SignInMethod;
  /** Coarse device name ("iPhone"), or "" when unrecognized. */
  device: string;
  createdAt: string;
  lastSeenAt: string;
  /** Moves forward with each visit. */
  expiresAt: string;
  /**
   * Stands in for the one token a person's devices shared before each device
   * had its own session. A device that visits with it is given its own.
   */
  carriedOver?: true;
}

/**
 * A link that proves who opens it. Only the hash of its token is stored.
 * - "personal": handed out by an admin; signs in, any number of times, until it
 *   is replaced or the member signs out everywhere.
 * - "email": mailed on request; signs in once.
 * - "verify": mailed to confirm an address; confirms it once, signs nobody in.
 */
export interface SignInLink {
  /** Hash of the token in the link. */
  id: string;
  viewerId: string;
  kind: "personal" | "email" | "verify";
  /** The address it was mailed to. Dead once the member has another one. */
  email?: string;
  /** The viewer's `signInEpoch` when this link was made. */
  epoch: number;
  createdAt: string;
  expiresAt?: string;
  /** The page they were on their way to when they asked to sign in. Check it before use. */
  next?: string;
  /** Set the moment a mailed link is used; it can't be used again. */
  usedAt?: string;
}

/**
 * A WebAuthn credential (passkey) that signs its owner in without the email
 * round-trip.
 */
export interface Passkey {
  /** Credential ID, base64url. */
  id: string;
  viewerId: string;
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

/** A reusable link that lets people join as members until it expires. */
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
 * "draft" can be edited. "sending" is claimed: the text and the recipients are
 * frozen, and some may still be waiting or need another try. "sent" is done.
 * The status only ever moves in that direction.
 */
export type NewsletterStatus = "draft" | "sending" | "sent";

/** How far one mail to one member has come (`delivery.ts`). */
export interface Delivery {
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

/** What happened to one recipient's copy of an issue. */
export interface NewsletterDelivery extends Delivery {
  /** The member it is for. */
  viewerId: string;
  name: string;
  /** The address it goes to. */
  email: string;
}

/**
 * One member's "Bursdag i morgen" mail for one day, made when it is first tried
 * and forgotten after some days. It never says who the mail was about.
 */
export interface ReminderDelivery extends Delivery {
  viewerId: string;
  /** The day it goes out, `YYYY-MM-DD` in Oslo. The birthdays are the day after. */
  day: string;
  /** Hash of the finished mail, to tell whether a new try would be the same one. */
  contentHash: string;
}

/** When the server last looked for reminders to send. */
export interface ReminderCheck {
  at: string;
  /** Why nothing can be sent, for the admin page. */
  problem?: string;
}

/**
 * The newsletter for one month. Everything in it is the same for every reader;
 * the list of dates below the greeting is made for each of them when it is sent.
 */
export interface NewsletterIssue {
  /** The month, so there can only be one. */
  id: string;
  /** `YYYY-MM`. */
  month: string;
  subject: string;
  /** Heading in the email. Absent means the standard "Bursdager i <måned>". */
  title?: string;
  /** The greeting above the list, in Markdown. Must suit every reader: no names from a list some can't see. */
  intro: string;
  createdAt: string;
  updatedAt: string;
  status: NewsletterStatus;
  sentAt?: string;
  sentBy?: string;
  /** How many the mail provider accepted. */
  recipientCount?: number;
  /** Set when sending starts. */
  deliveries?: NewsletterDelivery[];
}

/**
 * One reader's finished email, kept from when sending starts until the issue is
 * done, so that trying again sends exactly the same. It holds that reader's own
 * list: never show it to an admin.
 */
export interface NewsletterMail {
  /** The groups the list was made from. */
  groups: string[];
  message: {
    to: string;
    subject: string;
    text: string;
    html: string;
    headers: Record<string, string>;
  };
}

/**
 * A draft from when there was one per combination of groups, with the list baked
 * into its text. Can be read, and deleted if it was never sent; nothing else.
 */
export interface OldNewsletterDraft {
  id: string;
  month: string;
  segment: string;
  subject: string;
  title?: string;
  body: string;
  status: NewsletterStatus;
  sentAt?: string;
  sentBy?: string;
  recipientCount?: number;
}

/** Client families that fetch the iCal feed, inferred from the User-Agent. */
export type FeedAgent = "google" | "apple" | "outlook" | "browser" | "other";

/**
 * Rolling sync record for one feed token — who fetches the iCal feed and what
 * they last got. One fixed-size record per token (the agent key set is closed),
 * so it never grows and needs no pruning. Keyed by `Viewer.feedToken`, so a
 * replaced calendar address starts a new record.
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
  /** The groups of the relatives, when all that changed was who is related to whom. */
  relativeGroups?: string[];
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
