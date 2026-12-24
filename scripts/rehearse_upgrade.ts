/**
 * Tries the database upgrade on a copy, before `deno task deploy` runs it for real.
 *
 *   deno task rehearse-upgrade --prod     # a copy of the production database
 *   deno task rehearse-upgrade            # a copy of the dev database
 *   ... --keep                            # leave the upgraded copy behind
 *
 * The database itself is only read. The copy goes in a new temporary folder, is
 * upgraded by the same code the server runs, and is compared with what was
 * there before. The report holds counts and no names, addresses or tokens. The
 * exit code is 0 only when it ends with READY.
 */

import { accessibleKeys } from "@/lib/access.ts";
import { splitDate } from "@/lib/dates.ts";
import { buildFeed, feedOptionsForViewer } from "@/lib/feed.ts";
import { undoChange } from "@/lib/history.ts";
import { viewerByFeedToken } from "@/lib/members.ts";
import {
  type FamilyEvent,
  type GroupInfo,
  isPersonalGroup,
  type Passkey,
  type Person,
  type Viewer,
  viewerIsActive,
} from "@/lib/model.ts";
import { updatePerson, ValidationError } from "@/lib/people.ts";
import { sameRecord } from "@/lib/records.ts";
import { Store } from "@/lib/store.ts";
import { hashToken } from "@/lib/tokens.ts";
import { schemaVersion, upgradeSchema } from "@/lib/upgrade.ts";
import { calendarViewData } from "@/lib/view_data.ts";
import { backupDatabase } from "./backup.ts";
import { runScript, writableDatabase } from "./target.ts";

/** One active member, as one format of the database describes them. */
interface MemberSnapshot {
  /** Null in the format from before members had ids; `session` finds them then. */
  id: string | null;
  /** The stored form of a sign-in that has to keep working. */
  session?: string;
  calendarAddress: string;
  isAdmin: boolean;
  /** People and events they reach, each with the groups that lead there. */
  reaches: Map<string, string[]>;
  /** Keys of the personal lists that are theirs. */
  lists: string[];
}

interface Count {
  name: string;
  value: number;
  /** Whether having fewer of these after the upgrade is a fault. */
  keep: boolean;
}

export interface Snapshot {
  counts: Count[];
  members: MemberSnapshot[];
}

/**
 * How to read each format, oldest first. A new upgrade step comes with a reader
 * for the format it produces. The reader before it must then stop using the
 * types and the access rule of the app, which move on, and describe its own.
 */
export const READERS: ((kv: Deno.Kv) => Promise<Snapshot>)[] = [readTokenViewers, readMembers];

async function values<T>(kv: Deno.Kv, prefix: string): Promise<T[]> {
  return (await Array.fromAsync(kv.list<T>({ prefix: [prefix] }))).map(({ value }) => value);
}

async function storedGroups<T>(kv: Deno.Kv): Promise<T[]> {
  return (await kv.get<T[]>(["groups"])).value ?? [];
}

/** Format 0: a member was the secret token they signed in with, and owned things by address. */
async function readTokenViewers(kv: Deno.Kv): Promise<Snapshot> {
  interface TokenViewer {
    token: string;
    email?: string;
    groups?: string[];
    isAdmin?: boolean;
    expiredAt?: string;
    feedToken?: string;
    newsletter?: unknown;
  }
  const viewers = await values<TokenViewer>(kv, "viewers");
  const active = viewers.filter((viewer) => !viewer.expiredAt);
  const groups = await storedGroups<GroupInfo & { owner?: string }>(kv);
  const address = (email: string | undefined) => (email ?? "").trim().toLowerCase();
  // Without an address on either side it belonged to whoever followed it.
  const owns = (viewer: TokenViewer, list: { key: string; owner?: string }) =>
    address(viewer.email) === address(list.owner) &&
    Boolean(list.owner || viewer.groups?.includes(list.key));
  const reachable = await reachableRecords(kv);

  return {
    counts: [
      ...memberCounts(active, viewers.length - active.length),
      ...await contentCounts(kv, groups),
      ...listCounts(groups, (list) => viewers.some((viewer) => owns(viewer, list))),
      ...passkeyCounts(
        await values<{ email?: string }>(kv, "passkeys"),
        ({ email }) => active.some((viewer) => email && address(viewer.email) === address(email)),
      ),
    ],
    members: await Promise.all(active.map(async (viewer) => ({
      id: null,
      session: await hashToken(viewer.token),
      calendarAddress: viewer.feedToken ?? viewer.token,
      isAdmin: viewer.isAdmin ?? false,
      // What they followed was what they saw, and no list of it meant everything.
      reaches: reachable((key) => !viewer.groups || viewer.groups.includes(key)),
      lists: groups.filter((group) => isPersonalGroup(group) && owns(viewer, group))
        .map((group) => group.key),
    }))),
  };
}

/** Format 1, the current one: members have ids. */
async function readMembers(kv: Deno.Kv): Promise<Snapshot> {
  const viewers = await values<Viewer>(kv, "members");
  const active = viewers.filter(viewerIsActive);
  const groups = await storedGroups<GroupInfo>(kv);
  const reachable = await reachableRecords(kv);
  return {
    counts: [
      ...memberCounts(active, viewers.length - active.length),
      ...await contentCounts(kv, groups),
      ...listCounts(groups, (list) => viewers.some((viewer) => viewer.id === list.ownerId)),
      ...passkeyCounts(
        await values<Passkey>(kv, "passkeys"),
        ({ viewerId }) => active.some((viewer) => viewer.id === viewerId),
      ),
    ],
    members: active.map((viewer) => {
      const accessible = accessibleKeys(viewer, groups);
      return {
        id: viewer.id,
        calendarAddress: viewer.feedToken,
        isAdmin: viewer.isAdmin,
        reaches: reachable((key) => accessible.has(key)),
        lists: groups.filter((group) => group.ownerId === viewer.id).map((group) => group.key),
      };
    }),
  };
}

/** Finds the people and events in the groups that `canSee` lets through. */
async function reachableRecords(kv: Deno.Kv) {
  const records: [string, string[]][] = [];
  for (const { id, affiliation } of await values<Person>(kv, "people")) {
    records.push([`people/${id}`, [affiliation]]);
  }
  for (const { id, groups } of await values<FamilyEvent>(kv, "events")) {
    records.push([`events/${id}`, groups]);
  }
  return (canSee: (group: string) => boolean) => {
    const reached = new Map<string, string[]>();
    for (const [record, groups] of records) {
      const via = groups.filter(canSee);
      if (via.length > 0) reached.set(record, via);
    }
    return reached;
  };
}

function memberCounts(
  active: { isAdmin?: boolean; newsletter?: unknown }[],
  withoutAccess: number,
): Count[] {
  const some = (has: (viewer: typeof active[number]) => unknown) => active.filter(has).length;
  return [
    { name: "Active members", value: active.length, keep: true },
    { name: "Admins among them", value: some((viewer) => viewer.isAdmin), keep: true },
    { name: "Newsletter readers among them", value: some((v) => v.newsletter), keep: true },
    { name: "Members without access", value: withoutAccess, keep: false },
  ];
}

async function contentCounts(kv: Deno.Kv, groups: GroupInfo[]): Promise<Count[]> {
  const count = async (prefix: string) => (await values(kv, prefix)).length;
  const newsletters = await count("newsletter_drafts") + await count("newsletter_issues");
  const branches = groups.filter((group) => !isPersonalGroup(group)).length;
  return [
    { name: "People", value: await count("people"), keep: true },
    { name: "Events", value: await count("events"), keep: true },
    { name: "Branches", value: branches, keep: true },
    { name: "Invites", value: await count("invites"), keep: true },
    { name: "Newsletters", value: newsletters, keep: true },
  ];
}

function listCounts<T extends GroupInfo>(groups: T[], hasOwner: (list: T) => boolean): Count[] {
  const lists = groups.filter(isPersonalGroup);
  const owned = lists.filter(hasOwner).length;
  return [
    { name: "Personal lists with an owner", value: owned, keep: true },
    { name: "Personal lists without an owner", value: lists.length - owned, keep: false },
  ];
}

function passkeyCounts<T>(passkeys: T[], signsIn: (passkey: T) => boolean): Count[] {
  const working = passkeys.filter(signsIn).length;
  return [
    { name: "Passkeys that sign a member in", value: working, keep: true },
    { name: "Passkeys that sign nobody in", value: passkeys.length - working, keep: false },
  ];
}

function table(before: Snapshot, after: Snapshot): string[] {
  const row = (name: string, was: unknown, is: unknown) =>
    `${name.padEnd(34)}${String(was).padStart(7)}${String(is).padStart(7)}`;
  const was = new Map(before.counts.map(({ name, value }) => [name, value]));
  return [
    row("", "before", "after"),
    ...after.counts.map(({ name, value }) => row(name, was.get(name) ?? "-", value)),
  ];
}

// --- What has to hold afterwards --------------------------------------------

class Report {
  /** Worth knowing, but as it should be. */
  readonly notes: string[] = [];
  /** Reasons not to deploy. */
  readonly problems: string[] = [];
}

/** Every member is still there, with the same rights, and reaches the same people. */
async function compare(
  before: Snapshot,
  after: Snapshot,
  store: Store,
  report: Report,
): Promise<void> {
  for (const { name, value, keep } of before.counts) {
    const left = after.counts.find((count) => count.name === name)?.value ?? 0;
    if (keep && left < value) report.problems.push(`${name}, fewer than before: ${value - left}`);
  }

  const groups = new Map((await store.listGroups()).map((group) => [group.key, group]));
  const notes: string[] = [];
  const problems: string[] = [];
  let same = 0;
  for (const was of before.members) {
    const id = was.id ?? (await store.getSession(was.session!))?.viewerId;
    const is = after.members.find((member) => member.id === id);
    if (!is) {
      problems.push("Active members who can no longer sign in");
      continue;
    }
    if (is.isAdmin !== was.isAdmin) problems.push("Members whose admin role changed");
    if ((await viewerByFeedToken(store, was.calendarAddress))?.id !== id) {
      problems.push("Members whose calendar subscription stopped working");
    }

    // One reason counts once per member, however many people it is about.
    const intended = new Set<string>();
    const wrong = new Set<string>();
    for (const [record, via] of was.reaches) {
      if (is.reaches.has(record)) continue;
      const known = via.map((key) => groups.get(key)).filter((group) => group !== undefined);
      if (known.length < via.length) {
        wrong.add("Members who lose people in a branch or list that does not exist");
      } else if (via.some((key) => was.lists.includes(key))) {
        wrong.add("Members who lose their own list to another member with the same address");
      } else if (!known.every(isPersonalGroup)) {
        wrong.add("Members who lose people for an unknown reason");
      } else if (known.some((group) => !group.ownerId)) {
        wrong.add("Members who lose people on a personal list without an owner");
      } else {
        intended.add("Members who no longer see a private list that belongs to somebody else");
      }
    }
    for (const [record, via] of is.reaches) {
      if (was.reaches.has(record)) continue;
      if (via.some((key) => is.lists.includes(key))) {
        intended.add("Members who now see their own list without having to follow it");
      } else {
        wrong.add("Members who see people they did not see before");
      }
    }
    if (intended.size + wrong.size === 0) same++;
    notes.push(...intended);
    problems.push(...wrong);
  }
  report.notes.push(
    `Active members who reach the same people and events: ${same} of ${before.members.length}`,
    ...tally(notes),
  );
  report.problems.push(...tally(problems));
}

/** Each line once, with how many times it was there. */
function tally(lines: string[]): string[] {
  return [...Map.groupBy(lines, (line) => line)].map(([line, all]) => `${line}: ${all.length}`);
}

/** The calendar and the subscription of every member can be made. */
async function openForEveryone(store: Store, report: Report): Promise<void> {
  const active = (await store.listViewers()).filter(viewerIsActive);
  const groups = await store.listGroups();
  let failed = 0;
  for (const viewer of active) {
    try {
      await calendarViewData(store, viewer);
      await buildFeed(store, feedOptionsForViewer(viewer, groups));
    } catch {
      failed++; // The message could quote a record. --keep leaves a copy to look into.
    }
  }
  const opened = active.length - failed;
  report.notes.push(`Members whose calendar and subscription open: ${opened} of ${active.length}`);
  if (failed > 0) report.problems.push(`Members whose calendar does not open: ${failed}`);

  const dates = [
    ...(await store.listPeople()).map(({ born, died }) => [born, died]),
    ...(await store.listEvents()).map(({ date }) => [date]),
  ];
  const impossible = dates.filter((all) => all.some((date) => date && !splitDate(date))).length;
  if (impossible > 0) {
    report.notes.push(
      `People and events with a date that does not exist, not shown until corrected: ${impossible}`,
    );
  }
  const follow = active.filter((viewer) => viewer.follow.length === 0).length;
  if (follow > 0) {
    report.notes.push(`Active members who follow nothing, so their calendar is empty: ${follow}`);
  }
}

/** Someone can be edited, and the edit taken back. */
async function editAndUndo(store: Store, report: Report): Promise<void> {
  const groups = await store.listGroups();
  const people = await store.listPeople();
  let tried = false;
  for (const viewer of (await store.listViewers()).filter(viewerIsActive)) {
    const accessible = accessibleKeys(viewer, groups);
    for (const person of people.filter(({ affiliation }) => accessible.has(affiliation))) {
      tried = true;
      try {
        const notes = `${person.notes} (rehearsal)`.trim();
        const { change } = await updatePerson(store, person.id, { notes }, viewer);
        const edited = await store.getPerson(person.id);
        await undoChange(store, { kind: "person", id: person.id, number: change! }, viewer);
        const undone = await store.getPerson(person.id);
        const works = edited?.notes === notes && sameRecord(undone, person);
        report.notes.push(`A person can be edited, and the edit undone: ${works ? "yes" : "no"}`);
        if (!works) report.problems.push("Undoing an edit did not bring back what was there");
        return;
      } catch (error) {
        // Something about this one has to be corrected first, such as the date.
        if (!(error instanceof ValidationError)) throw error;
      }
    }
  }
  if (tried) report.problems.push("None of the people can be edited");
  else report.notes.push("No member reaches any people, so editing was not tried");
}

async function fingerprint(kv: Deno.Kv): Promise<string> {
  const entries = await Array.fromAsync(kv.list({ prefix: [] }));
  return entries.map(({ key, versionstamp }) => `${key.join("/")} ${versionstamp}`).join("\n");
}

/** Upgrades the database file at `copy`, reports, and returns whether all is well. */
export async function rehearse(
  copy: string,
  print: (line: string) => void = console.log,
): Promise<boolean> {
  const report = new Report();
  const kv = await Deno.openKv(copy);
  try {
    const format = await schemaVersion(kv);
    print(`Format of the database: ${format}`);
    const before = await READERS[format]?.(kv);

    const started = performance.now();
    await upgradeSchema(kv, print); // refuses a format from a newer version
    print(`Time the upgrade took: ${((performance.now() - started) / 1000).toFixed(1)} seconds`);

    const after = await READERS[READERS.length - 1](kv);
    print("");
    for (const line of table(before, after)) print(line);
    print("");

    // The next start of the server, which has to find nothing left to do.
    const once = await fingerprint(kv);
    (await Store.open(copy, { upgrade: true })).close();
    const settled = await fingerprint(kv) === once;
    report.notes.push(`A second start leaves everything as it is: ${settled ? "yes" : "no"}`);
    if (!settled) report.problems.push("A second start changes records again");

    const store = new Store(kv);
    await compare(before, after, store, report);
    await openForEveryone(store, report);
    await editAndUndo(store, report); // last, since it writes
  } catch (error) {
    report.problems.push(`It stopped: ${error instanceof Error ? error.message : error}`);
  } finally {
    kv.close();
  }

  for (const note of report.notes) print(note);
  print("");
  for (const problem of report.problems) print(`PROBLEM: ${problem}`);
  const ready = report.problems.length === 0;
  print(
    ready
      ? "READY: this version can take over the database."
      : "NOT READY: find out about the problems above before you deploy.",
  );
  return ready;
}

if (import.meta.main) {
  await runScript(async () => {
    const source = await writableDatabase({ action: "read and copy everything" });
    const keep = Deno.args.includes("--keep");
    const dir = await Deno.makeTempDir({ prefix: "family-cal-rehearsal-" });
    const tidy = () => {
      if (!keep) Deno.removeSync(dir, { recursive: true });
    };
    // Nor may stopping it halfway leave the family's data lying around.
    Deno.addSignalListener("SIGINT", () => {
      tidy();
      Deno.exit(130);
    });
    let ready: boolean;
    try {
      const copy = await backupDatabase(source, { label: "rehearsal", dir });
      ready = await rehearse(copy);
      if (keep) console.log(`The upgraded copy, yours to delete: ${copy}`);
    } finally {
      tidy();
    }
    Deno.exit(ready ? 0 : 1);
  });
}
