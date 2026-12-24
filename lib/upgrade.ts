/**
 * Brings a database written by an older version up to the current record
 * formats. The server runs it once, before it answers its first request.
 * Scripts never do: they are refused an old database, so starting the server
 * (after a backup) stays the one way to upgrade.
 *
 * A step collects its writes in a single atomic commit together with the new
 * version number, so a crash leaves the old data and version in place and the
 * next start simply runs it again. Anything a step has to do outside that
 * commit must be safe to repeat.
 *
 * To change a record format: add a step at the end of STEPS, and a test in
 * test/upgrade_test.ts that starts from old records. Describe the old format
 * in the step itself; the types in model.ts move on.
 */

import type { Locale } from "./i18n.ts";
import type { FeedActivity, GroupInfo, Passkey, Session, SignInLink, Viewer } from "./model.ts";
import { hashToken, randomToken } from "./tokens.ts";

const SCHEMA_VERSION: Deno.KvKey = ["schema_version"];

/** `commit` already carries the version change; the step adds its writes to it. */
type Step = (kv: Deno.Kv, commit: Deno.AtomicOperation) => Promise<void>;

const STEPS: Step[] = [stableMembers];

export const CURRENT_SCHEMA = STEPS.length;

/** The database is from another version of the app; the message says what to do. */
export class SchemaError extends Error {}

/** The stored version. An empty database is new, and is marked current right away. */
async function schemaVersion(kv: Deno.Kv): Promise<number> {
  const stored = await kv.get<number>(SCHEMA_VERSION);
  if (stored.value !== null) return stored.value;
  for await (const _ of kv.list({ prefix: [] }, { limit: 1 })) return 0;
  await kv.atomic().check(stored).set(SCHEMA_VERSION, CURRENT_SCHEMA).commit();
  return CURRENT_SCHEMA;
}

function refuseNewer(version: number): void {
  if (version > CURRENT_SCHEMA) {
    throw new SchemaError(
      `This database was written by a newer version of the app (format ${version}, this version ` +
        `knows ${CURRENT_SCHEMA}). Run the newer version, or restore a backup from before it.`,
    );
  }
}

/** For everything that isn't the server: refuse a database in another format. */
export async function requireCurrentSchema(kv: Deno.Kv): Promise<void> {
  const version = await schemaVersion(kv);
  refuseNewer(version);
  if (version < CURRENT_SCHEMA) {
    throw new SchemaError(
      `This database is in an older format (${version}, current is ${CURRENT_SCHEMA}). ` +
        "Back it up, then start the server once: it upgrades the database, scripts never do.",
    );
  }
}

/** For the server: run whichever steps the database hasn't had. */
export async function upgradeSchema(kv: Deno.Kv): Promise<void> {
  while (true) {
    const version = await schemaVersion(kv);
    refuseNewer(version);
    if (version === CURRENT_SCHEMA) return;
    const stored = await kv.get<number>(SCHEMA_VERSION);
    // Another process upgraded it since; never run a step on newer records.
    if ((stored.value ?? 0) !== version) continue;
    const commit = kv.atomic().check(stored).set(SCHEMA_VERSION, version + 1);
    await STEPS[version](kv, commit);
    // Not ok means another process got there first; look at the version again.
    if ((await commit.commit()).ok) console.log(`Upgraded the database to format ${version + 1}.`);
  }
}

async function list<T>(kv: Deno.Kv, prefix: string): Promise<Deno.KvEntry<T>[]> {
  return await Array.fromAsync(kv.list<T>({ prefix: [prefix] }));
}

// --- 0 → 1: members get a stable id, devices get sessions --------------------

/** A member used to be the secret token all their devices shared, and could be several records. */
interface TokenViewer {
  token: string;
  name: string;
  email?: string;
  groups?: string[];
  isAdmin?: boolean;
  createdAt?: string;
  expiredAt?: string;
  feedToken?: string;
  newsletter?: { email: string; subscribedAt: string; updatedAt: string };
  welcomedAt?: string;
  checklistDismissedAt?: string;
  passkeyOfferDeclinedAt?: string;
  locale?: Locale;
}

interface TokenLogin {
  token: string;
  email: string;
  usedAt?: string;
}

/** The cookies of old lasted this long, so no device can come back with one later. */
const CARRIED_OVER_MS = 90 * 24 * 60 * 60_000;

/** Audit actions whose target or text named a secret token. */
const TOKEN_ACTIONS = new Set([
  "accept_invite",
  "expire_invite",
  "expire_viewer",
  "login_complete",
  "login_link",
  "login_passkey",
  "login_request",
  "logout",
  "logout_everywhere",
  "passkey_add",
  "passkey_remove",
]);

function sameEmail(a: string | undefined, b: string | undefined): boolean {
  const normalized = (a ?? "").trim().toLowerCase();
  return normalized !== "" && normalized === (b ?? "").trim().toLowerCase();
}

async function stableMembers(kv: Deno.Kv, commit: Deno.AtomicOperation): Promise<void> {
  const now = Date.now();
  const old = (await list<TokenViewer>(kv, "viewers")).map(({ value }) => ({
    ...value,
    email: (value.email || value.newsletter?.email || "").trim().toLowerCase() || undefined,
  }));

  // Replacing a token left an expired copy of the member behind. Those copies
  // go; a member whose every record is expired keeps the latest one.
  const isActive = (viewer: TokenViewer) => !viewer.expiredAt;
  const successor = (viewer: TokenViewer): TokenViewer => {
    if (isActive(viewer)) return viewer;
    const same = old.filter((other) => sameEmail(other.email, viewer.email));
    return same.find(isActive) ??
      same.sort((a, b) => b.expiredAt!.localeCompare(a.expiredAt!))[0] ?? viewer;
  };
  const kept = old.filter((viewer) => successor(viewer) === viewer);
  // Addresses used to say whose a list or passkey is. When two members share
  // one, it is the member who could sign in with it: the first active one.
  const byEmail = (email: string | undefined) =>
    kept.find((viewer) => isActive(viewer) && sameEmail(viewer.email, email)) ??
      kept.find((viewer) => sameEmail(viewer.email, email));

  // Derived from the random token, so a rerun arrives at the same ids.
  const ids = new Map<string, string>();
  for (const { token } of kept) ids.set(token, (await hashToken(`member:${token}`)).slice(0, 24));
  for (const viewer of old) ids.set(viewer.token, ids.get(successor(viewer).token)!);

  await removeTokensFromAudit(kv, ids);

  // A used sign-in link shows that its address reaches the member. Keep one
  // such record per address until the commit; the rest are of no more use.
  const verifiedAt = new Map<string, string>();
  for (const { key, value } of await list<TokenLogin>(kv, "login_tokens")) {
    const email = value.email.trim().toLowerCase();
    if (value.usedAt && !verifiedAt.has(email)) {
      verifiedAt.set(email, value.usedAt);
      commit.delete(key);
    } else {
      await kv.delete(key);
    }
  }

  for (const viewer of old) commit.delete(["viewers", viewer.token]);
  for (const viewer of kept) {
    const { token, groups, newsletter, feedToken: oldFeedToken, email, isAdmin, ...rest } = viewer;
    const id = ids.get(token)!;
    const hash = await hashToken(token);
    const feedToken = oldFeedToken ?? randomToken();
    const member: Viewer = {
      ...rest,
      id,
      email,
      emailVerifiedAt: email ? verifiedAt.get(email) : undefined,
      follow: groups ?? [],
      isAdmin: isAdmin ?? false,
      feedToken,
      // The token itself also worked as a calendar address.
      oldFeedTokenHashes: [hash],
      newsletter: newsletter &&
        { subscribedAt: newsletter.subscribedAt, updatedAt: newsletter.updatedAt },
    };
    commit.set(["members", id], member);

    if (!oldFeedToken) {
      const activity = await kv.get<FeedActivity>(["feed_activity", token]);
      if (activity.value) {
        commit.set(["feed_activity", feedToken], { ...activity.value, feedToken });
        commit.delete(activity.key);
      }
    }

    if (!isActive(viewer)) continue;
    const createdAt = new Date(now).toISOString();
    const expiresAt = new Date(now + CARRIED_OVER_MS).toISOString();
    const session: Session = {
      id: hash,
      viewerId: id,
      epoch: 0,
      method: "link",
      device: "",
      createdAt,
      lastSeenAt: createdAt,
      expiresAt,
      carriedOver: true,
    };
    const link: SignInLink = {
      id: hash,
      viewerId: id,
      kind: "personal",
      epoch: 0,
      createdAt,
      expiresAt,
    };
    commit.set(["sessions", hash], session, { expireIn: CARRIED_OVER_MS });
    commit.set(["sign_in_links", hash], link, { expireIn: CARRIED_OVER_MS });
  }

  for (const { key, value } of await list<Passkey & { email?: string }>(kv, "passkeys")) {
    const { email, ...passkey } = value;
    const owner = byEmail(email);
    if (owner) commit.set(key, { ...passkey, viewerId: ids.get(owner.token)! });
    else commit.delete(key); // Couldn't sign anyone in before either.
  }

  const groups = await kv.get<(GroupInfo & { owner?: string })[]>(["groups"]);
  if (groups.value) {
    commit.check(groups).set(
      ["groups"],
      groups.value.map(({ owner, ...group }) => {
        if (!owner) return group;
        const member = byEmail(owner);
        if (!member) console.warn(`No member owns the list "${group.label}" any more.`);
        return { ...group, ownerId: member && ids.get(member.token) };
      }),
    );
  }
}

/** Point old audit entries at member ids. Safe to repeat: the ids come out the same. */
async function removeTokensFromAudit(kv: Deno.Kv, ids: Map<string, string>): Promise<void> {
  const known = new Set(ids.values());
  for (
    const { key, value } of await list<{ action: string; targetId?: string; detail?: string }>(
      kv,
      "audit",
    )
  ) {
    const next = { ...value };
    if (next.targetId && ids.has(next.targetId)) {
      next.targetId = ids.get(next.targetId);
    } else if (TOKEN_ACTIONS.has(next.action) && next.targetId && !known.has(next.targetId)) {
      delete next.targetId; // The token of a deleted member, or of an invite.
    }
    if (next.action === "accept_invite") next.detail = "Joined through an invite";
    if (next.action === "expire_invite") next.detail = "Expired an invite";
    if (next.targetId !== value.targetId || next.detail !== value.detail) await kv.set(key, next);
  }
}
