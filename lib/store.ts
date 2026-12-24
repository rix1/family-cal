/**
 * The one storage class, backed by Deno KV. Tests open it on ":memory:".
 *
 * Reading a record, changing it and writing it back must go through an
 * `update…` method: the write only lands if the record is still the one that
 * was read, and otherwise the change is applied again to the newer record. So a
 * change function may run more than once; give it no side effects beyond
 * assigning a result for the caller. `upsert…` overwrites blindly and is for
 * records the caller just created.
 */

import type { StoredStages } from "./flags.ts";
import type {
  AuditEntry,
  FamilyEvent,
  FeedActivity,
  GroupInfo,
  Invite,
  LoginToken,
  NewsletterDraft,
  Passkey,
  Person,
  Viewer,
} from "./model.ts";

const PEOPLE = "people";
const GROUPS = "groups";
const VIEWERS = "viewers";
const INVITES = "invites";
const LOGIN_TOKENS = "login_tokens";
const PASSKEYS = "passkeys";
const EVENTS = "events";
const AUDIT = "audit";
const NEWSLETTER_DRAFTS = "newsletter_drafts";
const FEED_ACTIVITY = "feed_activity";
const FEATURE_STAGES = "feature_stages";

/** Returns the record to store, or null to leave it as it is. */
export type Change<T> = (current: T) => T | null;

/** Far more than a family can collide; a bound so a bug can't spin forever. */
const MAX_ATTEMPTS = 100;

export class Store {
  #kv: Deno.Kv;
  #auditCount = 0;

  constructor(kv: Deno.Kv) {
    this.#kv = kv;
  }

  /** Open a database file, or ":memory:" for an isolated, empty one. */
  static async open(path: string): Promise<Store> {
    return new Store(await Deno.openKv(path));
  }

  close(): void {
    this.#kv.close();
  }

  async #get<T>(key: Deno.KvKey): Promise<T | null> {
    return (await this.#kv.get<T>(key)).value;
  }

  async #list<T>(prefix: string, options?: Deno.KvListOptions): Promise<T[]> {
    const out: T[] = [];
    for await (const entry of this.#kv.list<T>({ prefix: [prefix] }, options)) {
      out.push(entry.value);
    }
    return out;
  }

  /**
   * Apply `change` to the current value and commit only if nobody wrote in
   * between, retrying on the newer value otherwise. Returns what was written,
   * or null when `change` declined. `also` adds writes to the same commit.
   */
  async #update<T>(
    key: Deno.KvKey,
    change: (current: T | null) => T | null,
    also?: (operation: Deno.AtomicOperation) => void,
  ): Promise<T | null> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const current = await this.#kv.get<T>(key);
      const next = change(current.value);
      if (next === null) return null;
      const operation = this.#kv.atomic().check(current).set(key, next);
      also?.(operation);
      if ((await operation.commit()).ok) return next;
      // Jitter, so writers that collided don't collide again in lockstep.
      await new Promise((resolve) => setTimeout(resolve, Math.random() * Math.min(attempt, 20)));
    }
    throw new Error(`Gave up updating ${String(key[0])}: too many concurrent writes`);
  }

  /** `#update` for a record that must exist: a missing one is left missing. */
  #updateExisting<T>(
    key: Deno.KvKey,
    change: Change<T>,
    also?: (operation: Deno.AtomicOperation) => void,
  ): Promise<T | null> {
    return this.#update<T>(key, (current) => current === null ? null : change(current), also);
  }

  listPeople(): Promise<Person[]> {
    return this.#list(PEOPLE);
  }

  getPerson(id: string): Promise<Person | null> {
    return this.#get([PEOPLE, id]);
  }

  async upsertPerson(person: Person): Promise<Person> {
    await this.#kv.set([PEOPLE, person.id], person);
    return person;
  }

  updatePerson(id: string, change: Change<Person>): Promise<Person | null> {
    return this.#updateExisting([PEOPLE, id], change);
  }

  async deletePerson(id: string): Promise<void> {
    await this.#kv.delete([PEOPLE, id]);
  }

  async listGroups(): Promise<GroupInfo[]> {
    return await this.#get<GroupInfo[]>([GROUPS]) ?? [];
  }

  async setGroups(groups: GroupInfo[]): Promise<void> {
    await this.#kv.set([GROUPS], groups);
  }

  /** All groups live in one record, so any change to one of them goes through here. */
  updateGroups(change: Change<GroupInfo[]>): Promise<GroupInfo[] | null> {
    return this.#update<GroupInfo[]>([GROUPS], (current) => change(current ?? []));
  }

  listEvents(): Promise<FamilyEvent[]> {
    return this.#list(EVENTS);
  }

  getEvent(id: string): Promise<FamilyEvent | null> {
    return this.#get([EVENTS, id]);
  }

  async upsertEvent(event: FamilyEvent): Promise<FamilyEvent> {
    await this.#kv.set([EVENTS, event.id], event);
    return event;
  }

  updateEvent(id: string, change: Change<FamilyEvent>): Promise<FamilyEvent | null> {
    return this.#updateExisting([EVENTS, id], change);
  }

  async deleteEvent(id: string): Promise<void> {
    await this.#kv.delete([EVENTS, id]);
  }

  getViewer(token: string): Promise<Viewer | null> {
    return this.#get([VIEWERS, token]);
  }

  listViewers(): Promise<Viewer[]> {
    return this.#list(VIEWERS);
  }

  async upsertViewer(viewer: Viewer): Promise<Viewer> {
    await this.#kv.set([VIEWERS, viewer.token], viewer);
    return viewer;
  }

  updateViewer(token: string, change: Change<Viewer>): Promise<Viewer | null> {
    return this.#updateExisting([VIEWERS, token], change);
  }

  async deleteViewer(token: string): Promise<void> {
    await this.#kv.delete([VIEWERS, token]);
  }

  getInvite(token: string): Promise<Invite | null> {
    return this.#get([INVITES, token]);
  }

  listInvites(): Promise<Invite[]> {
    return this.#list(INVITES);
  }

  async upsertInvite(invite: Invite): Promise<Invite> {
    await this.#kv.set([INVITES, invite.token], invite);
    return invite;
  }

  /** `joining` is stored in the same commit, so a counted signup always has its viewer. */
  updateInvite(
    token: string,
    change: Change<Invite>,
    joining?: Viewer,
  ): Promise<Invite | null> {
    return this.#updateExisting([INVITES, token], change, (operation) => {
      if (joining) operation.set([VIEWERS, joining.token], joining);
    });
  }

  async deleteInvite(token: string): Promise<void> {
    await this.#kv.delete([INVITES, token]);
  }

  getLoginToken(token: string): Promise<LoginToken | null> {
    return this.#get([LOGIN_TOKENS, token]);
  }

  async upsertLoginToken(loginToken: LoginToken): Promise<LoginToken> {
    await this.#kv.set([LOGIN_TOKENS, loginToken.token], loginToken);
    return loginToken;
  }

  updateLoginToken(token: string, change: Change<LoginToken>): Promise<LoginToken | null> {
    return this.#updateExisting([LOGIN_TOKENS, token], change);
  }

  getPasskey(id: string): Promise<Passkey | null> {
    return this.#get([PASSKEYS, id]);
  }

  listPasskeys(): Promise<Passkey[]> {
    return this.#list(PASSKEYS);
  }

  async upsertPasskey(passkey: Passkey): Promise<Passkey> {
    await this.#kv.set([PASSKEYS, passkey.id], passkey);
    return passkey;
  }

  updatePasskey(id: string, change: Change<Passkey>): Promise<Passkey | null> {
    return this.#updateExisting([PASSKEYS, id], change);
  }

  async deletePasskey(id: string): Promise<void> {
    await this.#kv.delete([PASSKEYS, id]);
  }

  getNewsletterDraft(id: string): Promise<NewsletterDraft | null> {
    return this.#get([NEWSLETTER_DRAFTS, id]);
  }

  listNewsletterDrafts(): Promise<NewsletterDraft[]> {
    return this.#list(NEWSLETTER_DRAFTS);
  }

  async upsertNewsletterDraft(draft: NewsletterDraft): Promise<NewsletterDraft> {
    await this.#kv.set([NEWSLETTER_DRAFTS, draft.id], draft);
    return draft;
  }

  updateNewsletterDraft(
    id: string,
    change: Change<NewsletterDraft>,
  ): Promise<NewsletterDraft | null> {
    return this.#updateExisting([NEWSLETTER_DRAFTS, id], change);
  }

  /** Deletes only a draft that `mayDelete` accepts, and returns it; null when it did not. */
  async deleteNewsletterDraft(
    id: string,
    mayDelete: (draft: NewsletterDraft) => boolean = () => true,
  ): Promise<NewsletterDraft | null> {
    const key = [NEWSLETTER_DRAFTS, id];
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const current = await this.#kv.get<NewsletterDraft>(key);
      if (current.value === null || !mayDelete(current.value)) return null;
      if ((await this.#kv.atomic().check(current).delete(key).commit()).ok) return current.value;
    }
    throw new Error("Gave up deleting a newsletter: too many concurrent writes");
  }

  /** Launch stages of the features in `flags.ts`, which holds the defaults. */
  async getStages(): Promise<StoredStages> {
    return await this.#get<StoredStages>([FEATURE_STAGES]) ?? {};
  }

  updateStages(change: Change<StoredStages>): Promise<StoredStages | null> {
    return this.#update<StoredStages>([FEATURE_STAGES], (current) => change(current ?? {}));
  }

  async appendAudit(entry: AuditEntry): Promise<void> {
    // Time-ordered key so list({ reverse }) yields most-recent-first. The
    // counter keeps entries from the same millisecond in the order they came.
    await this.#kv.set([AUDIT, entry.at, this.#auditCount++, crypto.randomUUID()], entry);
  }

  /** Most recent first. */
  listAudit(limit = 100): Promise<AuditEntry[]> {
    return this.#list(AUDIT, { reverse: true, limit });
  }

  getFeedActivity(feedToken: string): Promise<FeedActivity | null> {
    return this.#get([FEED_ACTIVITY, feedToken]);
  }

  /** `change` gets null on the first fetch. */
  updateFeedActivity(
    feedToken: string,
    change: (current: FeedActivity | null) => FeedActivity | null,
  ): Promise<FeedActivity | null> {
    return this.#update([FEED_ACTIVITY, feedToken], change);
  }

  listFeedActivities(): Promise<FeedActivity[]> {
    return this.#list(FEED_ACTIVITY);
  }
}
