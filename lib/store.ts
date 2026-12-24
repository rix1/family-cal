/**
 * The one storage class, backed by Deno KV. Tests open it on ":memory:".
 *
 * Reading a record, changing it and writing it back must go through an
 * `update…` method: the write only lands if the record is still the one that
 * was read, and otherwise the change is applied again to the newer record. So a
 * change function may run more than once; give it no side effects beyond
 * assigning a result for the caller. `upsert…` overwrites blindly and is for
 * records the caller just created.
 *
 * People are changed with `updatePeople` and events with `updateEvent`, which
 * also keep their history. `upsertPerson` and `upsertEvent` don't; they are for
 * seeding.
 */

import type { StoredStages } from "./flags.ts";
import type {
  AuditEntry,
  FamilyEvent,
  FeedActivity,
  GroupInfo,
  Invite,
  NewsletterIssue,
  NewsletterMail,
  OldNewsletterDraft,
  Passkey,
  Person,
  Photo,
  RecordChange,
  RecordKind,
  Records,
  ReminderCheck,
  ReminderDelivery,
  Session,
  SignInLink,
  Viewer,
} from "./model.ts";
import type { NewGroup } from "./groups.ts";
import { recordGroups, sameRecord } from "./records.ts";
import { requireCurrentSchema, upgradeSchema } from "./upgrade.ts";
import { ValidationError } from "./validation.ts";

const PEOPLE = "people";
/** Counts saves of people and events, which are made one at a time. */
const SAVES = "saves";
const PHOTOS = "photos";
const GROUPS = "groups";
const MEMBERS = "members";
/** Counts changes of who is an administrator or has access, so two can't be made at once. */
const MEMBERSHIP_TURN = "membership_turn";
const SESSIONS = "sessions";
const SIGN_IN_LINKS = "sign_in_links";
const INVITES = "invites";
const PASSKEYS = "passkeys";
const EVENTS = "events";
const CHANGES = "changes";
const AUDIT = "audit";
const NEWSLETTER_ISSUES = "newsletter_issues";
const NEWSLETTER_MAILS = "newsletter_mails";
const OLD_NEWSLETTER_DRAFTS = "newsletter_drafts";
const REMINDERS = "reminders";
const REMINDER_CHECK = "reminder_check";
const FEED_ACTIVITY = "feed_activity";
const FEATURE_STAGES = "feature_stages";

const RECORDS: Record<RecordKind, string> = { person: PEOPLE, event: EVENTS };

/** Who makes a change and, for an undo, which change of each record it takes back. */
export interface ChangedBy {
  actorId: string;
  actor: string;
  undoes?: ReadonlyMap<string, number>;
  /** A group to make in the same commit. Only when there is something to put in it. */
  newGroup?: NewGroup;
}

/** Returns the record to store, or null to leave it as it is. */
export type Change<T> = (current: T) => T | null;

/** Long after anything could send the same reminder again, and enough for the admin page. */
const KEEP_REMINDERS_MS = 8 * 24 * 60 * 60_000;

/** How long to wait for another process, such as a script, to finish what it is writing. */
const MAX_LOCKED_MS = 3000;

/**
 * Do a write again for as long as another process is in the middle of one.
 *
 * Repeating it can't store anything twice. SQLite lets one process write at a
 * time, and "database is locked" is its answer to asking for a turn, which Deno
 * KV does before the first change of a write: nothing of it has been stored. A
 * lock met later, while committing, never gets here, because Deno KV then starts
 * the whole transaction over by itself. Any other error may mean that the write
 * went through, so it is passed on.
 */
async function whenUnlocked<T>(write: () => Promise<T>): Promise<T> {
  const giveUpAt = Date.now() + MAX_LOCKED_MS;
  while (true) {
    try {
      return await write();
    } catch (error) {
      const locked = error instanceof TypeError && error.message === "database is locked";
      if (!locked || Date.now() >= giveUpAt) throw error;
      await new Promise((resolve) => setTimeout(resolve, 5 + Math.random() * 20));
    }
  }
}

/** As many as Deno KV reads at a time. */
const MAX_KEYS_READ = 10;

/** Far more than a family can collide; a bound so a bug can't spin forever. */
const MAX_ATTEMPTS = 100;

/**
 * Lets the database drop records that have run out (`expiresAt`) by itself, a
 * day late. Whoever reads one still checks the time; this is only tidying.
 */
function forgetAfter({ expiresAt }: { expiresAt?: string }): { expireIn?: number } {
  if (!expiresAt) return {};
  return { expireIn: Math.max(1, new Date(expiresAt).getTime() - Date.now() + 24 * 60 * 60_000) };
}

export class Store {
  #kv: Deno.Kv;
  #auditCount = 0;

  constructor(kv: Deno.Kv) {
    this.#kv = kv;
  }

  /**
   * Open a database file, or ":memory:" for an isolated, empty one. Only the
   * server passes `upgrade`; everyone else is refused a database whose records
   * are in an older format (see upgrade.ts).
   */
  static async open(path: string, options: { upgrade?: boolean } = {}): Promise<Store> {
    const kv = await Deno.openKv(path);
    try {
      await (options.upgrade ? upgradeSchema(kv) : requireCurrentSchema(kv));
    } catch (error) {
      kv.close();
      throw error;
    }
    return new Store(kv);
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

  // Every write goes through one of these three.

  /** False when something `operation` checked has changed, and nothing is stored. */
  async #commit(operation: Deno.AtomicOperation): Promise<boolean> {
    return (await whenUnlocked(() => operation.commit())).ok;
  }

  async #set(key: Deno.KvKey, value: unknown, options?: { expireIn?: number }): Promise<void> {
    await whenUnlocked(() => this.#kv.set(key, value, options));
  }

  async #delete(key: Deno.KvKey): Promise<void> {
    await whenUnlocked(() => this.#kv.delete(key));
  }

  /**
   * Apply `change` to the current value and commit only if nobody wrote in
   * between, retrying on the newer value otherwise. Returns what was written,
   * or null when `change` declined. `also` adds writes to the same commit;
   * `options` sets how long the record is kept.
   */
  async #update<T>(
    key: Deno.KvKey,
    change: (current: T | null) => T | null,
    also?: (operation: Deno.AtomicOperation) => void,
    options?: (next: T) => { expireIn?: number },
  ): Promise<T | null> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const current = await this.#kv.get<T>(key);
      const next = change(current.value);
      if (next === null) return null;
      const operation = this.#kv.atomic().check(current).set(key, next, options?.(next));
      also?.(operation);
      if (await this.#commit(operation)) return next;
      // Jitter, so writers that collided don't collide again in lockstep.
      await new Promise((resolve) => setTimeout(resolve, Math.random() * Math.min(attempt, 20)));
    }
    throw new Error(`Gave up updating ${String(key[0])}: too many concurrent writes`);
  }

  /** Writes a record that isn't there yet; false when it is. */
  async #create(key: Deno.KvKey, value: unknown): Promise<boolean> {
    return await this.#commit(this.#kv.atomic().check({ key, versionstamp: null }).set(key, value));
  }

  async #deleteIf<T>(key: Deno.KvKey, mayDelete: (value: T) => boolean): Promise<T | null> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const current = await this.#kv.get<T>(key);
      if (current.value === null || !mayDelete(current.value)) return null;
      if (await this.#commit(this.#kv.atomic().check(current).delete(key))) return current.value;
    }
    throw new Error(`Gave up deleting from ${String(key[0])}: too many concurrent writes`);
  }

  /** `#update` for a record that must exist: a missing one is left missing. */
  #updateExisting<T>(
    key: Deno.KvKey,
    change: Change<T>,
    also?: (operation: Deno.AtomicOperation) => void,
    options?: (next: T) => { expireIn?: number },
  ): Promise<T | null> {
    return this.#update<T>(
      key,
      (current) => current === null ? null : change(current),
      also,
      options,
    );
  }

  listPeople(): Promise<Person[]> {
    return this.#list(PEOPLE);
  }

  getPerson(id: string): Promise<Person | null> {
    return this.#get([PEOPLE, id]);
  }

  async upsertPerson(person: Person): Promise<Person> {
    await this.#set([PEOPLE, person.id], person);
    return person;
  }

  /**
   * Change people, all of them or none, together with their history. `change`
   * gets everyone and returns what to write, null for someone to delete, with
   * the person being edited first; or null to leave everybody alone. Every
   * change of a person goes through here, one at a time, so what `change`
   * checked about the others still holds when it is stored. `by.photo` is stored
   * along with the person who refers to it. Returns what was different from before.
   */
  async updatePeople(
    change: (people: Map<string, Person>) => Map<string, Person | null> | null,
    by: ChangedBy & { photo?: Photo },
  ): Promise<RecordChange<"person">[]> {
    return await this.#oneAtATime(async (operation, save) => {
      const people = new Map((await this.listPeople()).map((person) => [person.id, person]));
      const next = change(new Map(people));
      const writes = [...next ?? []]
        .map(([id, after]) => ({ id, before: people.get(id) ?? null, after }))
        .filter(({ before, after }) => !sameRecord(before, after));
      if (writes.length === 0) return [];
      const { photo } = by;
      for (const { id, after } of writes) {
        if (photo && after?.photo === photo.id) operation.set([PHOTOS, id, photo.id], photo);
      }
      return await this.#writeWithHistory(operation, save, "person", writes, by);
    });
  }

  /** For replacing the seed data: everyone goes, with their photos and history. */
  async deleteAllPeople(): Promise<void> {
    for (const prefix of [[PEOPLE], [PHOTOS], [CHANGES, "person"]]) {
      for await (const { key } of this.#kv.list({ prefix })) await this.#delete(key);
    }
  }

  getPhoto(personId: string, photoId: string): Promise<Photo | null> {
    return this.#get([PHOTOS, personId, photoId]);
  }

  /**
   * Delete every photo a person has had. Only for erasing them for good: until
   * then an undo may need an earlier one.
   */
  async deletePhotosOf(personId: string): Promise<void> {
    for await (const { key } of this.#kv.list({ prefix: [PHOTOS, personId] })) {
      await this.#delete(key);
    }
  }

  async listGroups(): Promise<GroupInfo[]> {
    return await this.#get<GroupInfo[]>([GROUPS]) ?? [];
  }

  async setGroups(groups: GroupInfo[]): Promise<void> {
    await this.#set([GROUPS], groups);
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
    await this.#set([EVENTS, event.id], event);
    return event;
  }

  async #latestChange(kind: RecordKind, id: string): Promise<RecordChange | null> {
    const prefix = [CHANGES, kind, id];
    const latest = this.#kv.list<RecordChange>({ prefix }, { reverse: true, limit: 1 });
    for await (const { value } of latest) return value;
    return null;
  }

  /**
   * Commit what `prepare` puts in the operation, unless another save came in
   * between; then start over. Everything that changes people, events or their
   * history goes through here, so nothing `prepare` read needs its own check.
   */
  async #oneAtATime<T>(
    prepare: (operation: Deno.AtomicOperation, save: number) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const saves = await this.#kv.get<number>([SAVES]);
      const save = (saves.value ?? 0) + 1;
      const operation = this.#kv.atomic().check(saves).set([SAVES], save);
      const result = await prepare(operation, save);
      if (await this.#commit(operation)) return result;
      await new Promise((resolve) => setTimeout(resolve, Math.random() * Math.min(attempt, 20)));
    }
    throw new Error("Gave up saving: too many concurrent writes");
  }

  /**
   * Add records and the changes made to them to the same commit, so they never
   * disagree. Throws `ValidationError` when something would be filed under a
   * group that is gone or closing; nothing may end up where nobody can see it.
   * Nor does it bring back someone who is being erased, or has been since the
   * undo looked at their history.
   */
  async #writeWithHistory<K extends RecordKind>(
    operation: Deno.AtomicOperation,
    save: number,
    kind: K,
    writes: Pick<RecordChange<K>, "id" | "before" | "after">[],
    { actorId, actor, undoes, newGroup }: ChangedBy,
  ): Promise<RecordChange<K>[]> {
    const stored = await this.#kv.get<GroupInfo[]>([GROUPS]);
    const groups = newGroup ? newGroup.addTo(stored.value ?? []) : stored.value ?? [];
    operation.check(stored);
    if (newGroup) operation.set([GROUPS], groups);
    for (const { before, after } of writes) {
      const already = before ? recordGroups(before) : [];
      for (const key of after ? recordGroups(after) : []) {
        const group = groups.find((candidate) => candidate.key === key);
        if (!already.includes(key) && (!group || group.closing)) {
          throw new ValidationError(`group "${key}" is gone`, { key: "validation.branchUnknown" });
        }
      }
    }
    const at = new Date().toISOString();
    const latest = await Promise.all(writes.map(({ id }) => this.#latestChange(kind, id)));
    for (const [part, { id, before, after }] of writes.entries()) {
      if (before || !after) continue;
      if (latest[part] ? latest[part].erasing : undoes?.has(id)) {
        throw new ValidationError("removed for good", { key: "changes.error.notFound" });
      }
    }
    return writes.map(({ id, before, after }, part) => {
      const change: RecordChange<K> = {
        kind,
        id,
        number: (latest[part]?.number ?? 0) + 1,
        save,
        part,
        at,
        actorId,
        actor,
        before,
        after,
        ...(undoes?.has(id) ? { undoes: undoes.get(id) } : {}),
      };
      operation.set([CHANGES, kind, id, change.number], change);
      if (after) operation.set([RECORDS[kind], id], after);
      else operation.delete([RECORDS[kind], id]);
      return change;
    });
  }

  /**
   * Change one event together with its history. `change` gets the event, or null
   * when there is none, and returns the new one, null to delete it, or
   * undefined to leave it alone; then the result is null.
   */
  async updateEvent(
    id: string,
    change: (current: FamilyEvent | null) => FamilyEvent | null | undefined,
    by: ChangedBy,
  ): Promise<RecordChange<"event"> | null> {
    return await this.#oneAtATime(async (operation, save) => {
      const before = await this.getEvent(id);
      const after = change(before);
      if (after === undefined || sameRecord(before, after)) return null;
      const writes = [{ id, before, after }];
      return (await this.#writeWithHistory(operation, save, "event", writes, by))[0];
    });
  }

  /**
   * Who added each of these people, by the member's id. Leaves out those who
   * were here before there was a history.
   */
  async addedBy(personIds: string[]): Promise<Map<string, string>> {
    const adders = new Map<string, string>();
    for (let start = 0; start < personIds.length; start += MAX_KEYS_READ) {
      const keys = personIds.slice(start, start + MAX_KEYS_READ)
        .map((id) => [CHANGES, "person", id, 1]);
      for (const { value } of await this.#kv.getMany<RecordChange<"person">[]>(keys)) {
        if (value && !value.before) adders.set(value.id, value.actorId);
      }
    }
    return adders;
  }

  /** The history of one record, of one kind, or of everything, in the order it was saved. */
  async listChanges<K extends RecordKind = RecordKind>(
    of: { kind?: K; id?: string } = {},
  ): Promise<RecordChange<K>[]> {
    const prefix = [CHANGES, of.kind, of.id].filter((part) => part !== undefined);
    const changes = await Array.fromAsync(
      this.#kv.list<RecordChange<K>>({ prefix }),
      ({ value }) => value,
    );
    return changes.sort((a, b) => a.save - b.save || a.part - b.part);
  }

  /**
   * From here on a deleted record can't be brought back, only erased. False when
   * it exists after all, or nothing is known about it. Safe to run again.
   */
  async beginErasing(kind: RecordKind, id: string): Promise<boolean> {
    return await this.#oneAtATime(async (operation) => {
      if ((await this.#kv.get([RECORDS[kind], id])).value !== null) return false;
      const latest = await this.#latestChange(kind, id);
      if (!latest) return false;
      operation.set([CHANGES, kind, id, latest.number], { ...latest, erasing: true });
      return true;
    });
  }

  /** Remove the history of a deleted record for good. False when the record exists after all. */
  async eraseDeleted(kind: RecordKind, id: string): Promise<boolean> {
    return await this.#oneAtATime(async (operation) => {
      if ((await this.#kv.get([RECORDS[kind], id])).value !== null) return false;
      for await (const { key } of this.#kv.list({ prefix: [CHANGES, kind, id] })) {
        operation.delete(key);
      }
      return true;
    });
  }

  /**
   * Go through everyone, and every kept version of everyone, without adding to
   * the history. For leaving no trace of someone who is erased, and for moving
   * everything out of a branch that goes away. Safe to run again.
   */
  rewritePeople(
    person: (current: Person) => Person,
    change: (current: RecordChange<"person">) => RecordChange<"person">,
  ): Promise<void> {
    return this.#rewrite("person", person, change);
  }

  /** `rewritePeople` for events. */
  rewriteEvents(
    event: (current: FamilyEvent) => FamilyEvent,
    change: (current: RecordChange<"event">) => RecordChange<"event">,
  ): Promise<void> {
    return this.#rewrite("event", event, change);
  }

  async #rewrite<K extends RecordKind>(
    kind: K,
    record: (current: Records[K]) => Records[K],
    change: (current: RecordChange<K>) => RecordChange<K>,
  ): Promise<void> {
    const rewrite = async <T>(prefix: string[], rewritten: (current: T) => T) => {
      for await (const { key, value } of this.#kv.list<T>({ prefix })) {
        if (sameRecord(value, rewritten(value))) continue;
        await this.#oneAtATime(async (operation) => {
          const current = await this.#kv.get<T>(key);
          if (current.value !== null) operation.set(key, rewritten(current.value));
        });
      }
    };
    await rewrite([RECORDS[kind]], record);
    await rewrite([CHANGES, kind], change);
  }

  getViewer(id: string): Promise<Viewer | null> {
    return this.#get([MEMBERS, id]);
  }

  listViewers(): Promise<Viewer[]> {
    return this.#list(MEMBERS);
  }

  async upsertViewer(viewer: Viewer): Promise<Viewer> {
    await this.#set([MEMBERS, viewer.id], viewer);
    return viewer;
  }

  updateViewer(id: string, change: Change<Viewer>): Promise<Viewer | null> {
    return this.#updateExisting([MEMBERS, id], change);
  }

  /**
   * Store what `prepare` puts in the operation, starting over when something it
   * checked has changed. Null, and nothing stored, when `prepare` returns null.
   */
  async #whenSettled<T>(
    prepare: (operation: Deno.AtomicOperation) => Promise<T | null>,
  ): Promise<T | null> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const operation = this.#kv.atomic();
      const result = await prepare(operation);
      if (result === null || await this.#commit(operation)) return result;
      await new Promise((resolve) => setTimeout(resolve, Math.random() * Math.min(attempt, 20)));
    }
    throw new Error("Gave up updating members: too many concurrent writes");
  }

  /** The groups as they still are when `operation` is stored. */
  async #settledGroups(operation: Deno.AtomicOperation): Promise<GroupInfo[]> {
    const groups = await this.#kv.get<GroupInfo[]>([GROUPS]);
    operation.check(groups);
    return groups.value ?? [];
  }

  /**
   * `updateViewer` for what a member follows. `change` also gets the groups, and
   * what it saw still holds when it is stored, so nobody ends up following a
   * branch that has just been merged or deleted.
   */
  updateFollow(
    id: string,
    change: (current: Viewer, groups: GroupInfo[]) => Viewer | null,
  ): Promise<Viewer | null> {
    return this.#whenSettled(async (operation) => {
      const groups = await this.#settledGroups(operation);
      const current = await this.#kv.get<Viewer>([MEMBERS, id]);
      const next = current.value && change(current.value, groups);
      if (next) operation.check(current).set([MEMBERS, id], next);
      return next;
    });
  }

  /** Store a new member. `build` gets the groups, as in `updateFollow`. */
  async createViewer(build: (groups: GroupInfo[]) => Viewer): Promise<Viewer> {
    const created = await this.#whenSettled(async (operation) => {
      const viewer = build(await this.#settledGroups(operation));
      operation.set([MEMBERS, viewer.id], viewer);
      return viewer;
    });
    return created!;
  }

  /**
   * Change an invite and store the member who joins through it in one commit, so a
   * counted signup always has its member. Null when the invite is gone or `change`
   * declines.
   */
  createViewerThroughInvite(
    token: string,
    change: Change<Invite>,
    build: (invite: Invite, groups: GroupInfo[]) => Viewer,
  ): Promise<Viewer | null> {
    return this.#whenSettled(async (operation) => {
      const groups = await this.#settledGroups(operation);
      const invite = await this.#kv.get<Invite>([INVITES, token]);
      const next = invite.value && change(invite.value);
      if (!next) return null;
      const viewer = build(next, groups);
      operation.check(invite).set([INVITES, token], next).set([MEMBERS, viewer.id], viewer);
      return viewer;
    });
  }

  /**
   * Change who is an administrator or has access. `change` also gets every
   * member, to see who is left. These changes are made one at a time, so what it
   * saw still holds when it is stored.
   */
  updateMembership(
    id: string,
    change: (current: Viewer, members: Viewer[]) => Viewer | null,
  ): Promise<Viewer | null> {
    return this.#whenSettled(async (operation) => {
      const turn = await this.#kv.get<number>([MEMBERSHIP_TURN]);
      const members = await this.listViewers();
      const current = await this.#kv.get<Viewer>([MEMBERS, id]);
      const next = current.value && change(current.value, members);
      if (next) {
        operation.check(turn, current)
          .set([MEMBERSHIP_TURN], (turn.value ?? 0) + 1)
          .set([MEMBERS, id], next);
      }
      return next;
    });
  }

  async deleteViewer(id: string): Promise<void> {
    await this.#delete([MEMBERS, id]);
  }

  getInvite(token: string): Promise<Invite | null> {
    return this.#get([INVITES, token]);
  }

  listInvites(): Promise<Invite[]> {
    return this.#list(INVITES);
  }

  async upsertInvite(invite: Invite): Promise<Invite> {
    await this.#set([INVITES, invite.token], invite);
    return invite;
  }

  updateInvite(token: string, change: Change<Invite>): Promise<Invite | null> {
    return this.#updateExisting([INVITES, token], change);
  }

  async deleteInvite(token: string): Promise<void> {
    await this.#delete([INVITES, token]);
  }

  getSession(id: string): Promise<Session | null> {
    return this.#get([SESSIONS, id]);
  }

  listSessions(): Promise<Session[]> {
    return this.#list(SESSIONS);
  }

  async upsertSession(session: Session): Promise<Session> {
    await this.#set([SESSIONS, session.id], session, forgetAfter(session));
    return session;
  }

  updateSession(id: string, change: Change<Session>): Promise<Session | null> {
    return this.#updateExisting([SESSIONS, id], change, undefined, forgetAfter);
  }

  async deleteSession(id: string): Promise<void> {
    await this.#delete([SESSIONS, id]);
  }

  getSignInLink(id: string): Promise<SignInLink | null> {
    return this.#get([SIGN_IN_LINKS, id]);
  }

  listSignInLinks(): Promise<SignInLink[]> {
    return this.#list(SIGN_IN_LINKS);
  }

  async upsertSignInLink(link: SignInLink): Promise<SignInLink> {
    await this.#set([SIGN_IN_LINKS, link.id], link, forgetAfter(link));
    return link;
  }

  updateSignInLink(id: string, change: Change<SignInLink>): Promise<SignInLink | null> {
    return this.#updateExisting([SIGN_IN_LINKS, id], change, undefined, forgetAfter);
  }

  async deleteSignInLink(id: string): Promise<void> {
    await this.#delete([SIGN_IN_LINKS, id]);
  }

  getPasskey(id: string): Promise<Passkey | null> {
    return this.#get([PASSKEYS, id]);
  }

  listPasskeys(): Promise<Passkey[]> {
    return this.#list(PASSKEYS);
  }

  async upsertPasskey(passkey: Passkey): Promise<Passkey> {
    await this.#set([PASSKEYS, passkey.id], passkey);
    return passkey;
  }

  updatePasskey(id: string, change: Change<Passkey>): Promise<Passkey | null> {
    return this.#updateExisting([PASSKEYS, id], change);
  }

  /** Delete a member's passkeys, all of them or none. */
  async deletePasskeysOf(viewerId: string): Promise<number> {
    const own = (await this.listPasskeys()).filter((passkey) => passkey.viewerId === viewerId);
    const operation = this.#kv.atomic();
    for (const passkey of own) operation.delete([PASSKEYS, passkey.id]);
    await this.#commit(operation);
    return own.length;
  }

  async deletePasskey(id: string): Promise<void> {
    await this.#delete([PASSKEYS, id]);
  }

  getNewsletterIssue(id: string): Promise<NewsletterIssue | null> {
    return this.#get([NEWSLETTER_ISSUES, id]);
  }

  listNewsletterIssues(): Promise<NewsletterIssue[]> {
    return this.#list(NEWSLETTER_ISSUES);
  }

  /** False, and nothing written, when there already is one with this id. */
  createNewsletterIssue(issue: NewsletterIssue): Promise<boolean> {
    return this.#create([NEWSLETTER_ISSUES, issue.id], issue);
  }

  updateNewsletterIssue(
    id: string,
    change: Change<NewsletterIssue>,
  ): Promise<NewsletterIssue | null> {
    return this.#updateExisting([NEWSLETTER_ISSUES, id], change);
  }

  /** Deletes only an issue that `mayDelete` accepts, and returns it; null when it did not. */
  deleteNewsletterIssue(
    id: string,
    mayDelete: (issue: NewsletterIssue) => boolean,
  ): Promise<NewsletterIssue | null> {
    return this.#deleteIf([NEWSLETTER_ISSUES, id], mayDelete);
  }

  getNewsletterMail(issueId: string, viewerId: string): Promise<NewsletterMail | null> {
    return this.#get([NEWSLETTER_MAILS, issueId, viewerId]);
  }

  /** Keeps the mail that is there already: false, and nothing written. */
  createNewsletterMail(
    issueId: string,
    viewerId: string,
    mail: NewsletterMail,
  ): Promise<boolean> {
    return this.#create([NEWSLETTER_MAILS, issueId, viewerId], mail);
  }

  async replaceNewsletterMail(
    issueId: string,
    viewerId: string,
    mail: NewsletterMail,
  ): Promise<void> {
    await this.#set([NEWSLETTER_MAILS, issueId, viewerId], mail);
  }

  async deleteNewsletterMails(issueId: string): Promise<void> {
    for await (const { key } of this.#kv.list({ prefix: [NEWSLETTER_MAILS, issueId] })) {
      await this.#delete(key);
    }
  }

  getOldNewsletterDraft(id: string): Promise<OldNewsletterDraft | null> {
    return this.#get([OLD_NEWSLETTER_DRAFTS, id]);
  }

  listOldNewsletterDrafts(): Promise<OldNewsletterDraft[]> {
    return this.#list(OLD_NEWSLETTER_DRAFTS);
  }

  deleteOldNewsletterDraft(
    id: string,
    mayDelete: (draft: OldNewsletterDraft) => boolean,
  ): Promise<OldNewsletterDraft | null> {
    return this.#deleteIf([OLD_NEWSLETTER_DRAFTS, id], mayDelete);
  }

  getReminder(day: string, viewerId: string): Promise<ReminderDelivery | null> {
    return this.#get([REMINDERS, day, viewerId]);
  }

  /** By day, for the days that are still kept. */
  listReminders(): Promise<ReminderDelivery[]> {
    return this.#list(REMINDERS);
  }

  /** `change` gets null the first time that member is mailed that day. */
  updateReminder(
    day: string,
    viewerId: string,
    change: (current: ReminderDelivery | null) => ReminderDelivery | null,
  ): Promise<ReminderDelivery | null> {
    return this.#update([REMINDERS, day, viewerId], change, undefined, () => ({
      expireIn: KEEP_REMINDERS_MS,
    }));
  }

  getReminderCheck(): Promise<ReminderCheck | null> {
    return this.#get([REMINDER_CHECK]);
  }

  async setReminderCheck(check: ReminderCheck): Promise<void> {
    await this.#set([REMINDER_CHECK], check);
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
    await this.#set([AUDIT, entry.at, this.#auditCount++, crypto.randomUUID()], entry);
  }

  /** Remove the entries about one person, when that person is erased. */
  async deleteAuditAbout(targetId: string): Promise<void> {
    for await (const { key, value } of this.#kv.list<AuditEntry>({ prefix: [AUDIT] })) {
      if (value.targetId === targetId) await this.#delete(key);
    }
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

  async deleteFeedActivity(feedToken: string): Promise<void> {
    await this.#delete([FEED_ACTIVITY, feedToken]);
  }

  listFeedActivities(): Promise<FeedActivity[]> {
    return this.#list(FEED_ACTIVITY);
  }
}
