import type { FamilyEvent, GroupInfo, Invite, Person, Viewer } from "../lib/model.ts";
import { Store } from "../lib/store.ts";
import { hashToken } from "../lib/tokens.ts";

// Fully synthetic, hermetic test data. Tests must never read from seed/ —
// that directory holds the operator's real (untracked) family data, so a
// fresh clone has no seed/people.csv at all.
export const TEST_GROUPS: GroupInfo[] = [
  { key: "no", label: "Family", color: "blue" },
  { key: "dk", label: "Danish family", color: "rose" },
];

export const TEST_PEOPLE: Person[] = [
  { id: "solveig", name: "Solveig", born: "1992-05-13", died: null, affiliation: "no", notes: "" },
  { id: "halvor", name: "Halvor", born: "1990-06-15", died: null, affiliation: "no", notes: "" },
  {
    id: "emil",
    name: "Emil",
    born: "2025-07-19",
    died: null,
    affiliation: "no",
    notes: "sønnen til [[Solveig]] og [[Halvor]]",
  },
  { id: "mette", name: "Mette", born: "1958-03-12", died: null, affiliation: "dk", notes: "" },
  {
    id: "bedstefar",
    name: "Henrik",
    born: "1950-11-02",
    died: "2020-01-15",
    affiliation: "dk",
    notes: "",
  },
  { id: "ukjent-aar", name: "Ukjent År", born: "06-20", died: null, affiliation: "no", notes: "" },
];
/** A member with the given id. Their calendar address is `feed-<id>`. */
export function member(id: string, name: string, fields: Partial<Viewer> = {}): Viewer {
  return { id, name, follow: "all", isAdmin: false, feedToken: `feed-${id}`, ...fields };
}

/** Their addresses are known to reach them. */
const SEEN = "2026-01-01T00:00:00.000Z";
export const TEST_VIEWERS: Viewer[] = [
  member("view-all", "Everyone", { email: "everyone@example.com", emailVerifiedAt: SEEN }),
  member("view-dk", "Danish family", {
    email: "dk@example.com",
    emailVerifiedAt: SEEN,
    follow: ["dk"],
  }),
  member("admin", "Family admin", {
    email: "admin@example.com",
    emailVerifiedAt: SEEN,
    isAdmin: true,
  }),
];

/** Store a member who is signed in on one device, with their id as the cookie's token. */
export async function addMember(store: Store, viewer: Viewer): Promise<void> {
  await store.upsertViewer(viewer);
  const at = "2026-01-01T00:00:00.000Z";
  await store.upsertSession({
    id: await hashToken(viewer.id),
    viewerId: viewer.id,
    epoch: viewer.signInEpoch ?? 0,
    method: "invite",
    device: "",
    createdAt: at,
    lastSeenAt: at,
    expiresAt: "2099-01-01T00:00:00.000Z",
  });
}

export async function populateTestStore(store: Store): Promise<void> {
  await store.setGroups(TEST_GROUPS);
  for (const person of TEST_PEOPLE) await store.upsertPerson(person);
  for (const viewer of TEST_VIEWERS) await addMember(store, viewer);
}

/** An isolated in-memory store holding the given records. */
export async function memoryStore(
  people: Person[] = [],
  groups: GroupInfo[] = [],
  viewers: Viewer[] = [],
  invites: Invite[] = [],
  events: FamilyEvent[] = [],
): Promise<Store> {
  const store = await Store.open(":memory:");
  await store.setGroups(groups);
  for (const person of people) await store.upsertPerson(person);
  for (const viewer of viewers) await addMember(store, viewer);
  for (const invite of invites) await store.upsertInvite(invite);
  for (const event of events) await store.upsertEvent(event);
  return store;
}

/** A page request carrying a `Set-Cookie` value the way a browser sends it back. */
export function withCookie(setCookie: string): Request {
  return new Request("http://localhost/", { headers: { cookie: setCookie.split(";")[0] } });
}
