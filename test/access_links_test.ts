import {
  accessUrls,
  createViewer,
  ensureFeedToken,
  expirePreviousViewerLinks,
  randomToken,
  setViewerGroups,
  viewerByFeedToken,
} from "../lib/access_links.ts";
import type { GroupInfo, Viewer } from "../lib/model.ts";
import { assert, assertEquals, assertRejects } from "./asserts.ts";
import { memoryStore } from "./fixtures.ts";

const GROUPS: GroupInfo[] = [
  { key: "no", label: "Family", color: "blue" },
  { key: "dk", label: "Danish family", color: "rose" },
];

Deno.test("setViewerGroups normalizes, validates and audits the follow-list", async () => {
  const viewer = createViewer({
    name: "Solveig",
    email: "solveig@example.com",
    groups: ["no"],
    isAdmin: false,
    token: "solveig",
  });
  const store = await memoryStore([], GROUPS, [viewer]);

  const updated = await setViewerGroups(store, viewer, [" dk ", "no", "dk", ""]);
  assertEquals(updated.groups, ["dk", "no"]); // deduped, trimmed, sorted
  assertEquals((await store.getViewer("solveig"))?.groups, ["dk", "no"]);
  assert((await store.listAudit()).some((entry) => entry.action === "viewer_groups"));

  // Empty is allowed (follow nothing); unknown groups are rejected.
  assertEquals((await setViewerGroups(store, viewer, [])).groups, []);
  await assertRejects(() => setViewerGroups(store, viewer, ["bogus"]));
});

Deno.test("randomToken creates URL-safe high-entropy capabilities", () => {
  const first = randomToken();
  const second = randomToken();
  assert(/^[A-Za-z0-9_-]{32}$/.test(first));
  assert(first !== second);
});

Deno.test("issuing a replacement expires active links for the same viewer name", async () => {
  const oldViewer = createViewer({
    name: "Solveig",
    email: "solveig@example.com",
    groups: ["no"],
    isAdmin: false,
    token: "old-token",
  });
  const alreadyExpired = { ...oldViewer, token: "older-token", expiredAt: "2025-01-01T00:00:00Z" };
  const otherViewer = { ...oldViewer, token: "other-token", name: "Åse" };
  const replacement = { ...oldViewer, token: "new-token", name: " solveig " };
  const store = await memoryStore([], [], [oldViewer, alreadyExpired, otherViewer]);

  const expired = await expirePreviousViewerLinks(
    store,
    replacement,
    "2026-06-06T12:00:00Z",
  );

  assertEquals(expired.map((viewer) => viewer.token), ["old-token"]);
  assertEquals((await store.getViewer("old-token"))?.expiredAt, "2026-06-06T12:00:00Z");
  assertEquals((await store.getViewer("older-token"))?.expiredAt, "2025-01-01T00:00:00Z");
  assertEquals((await store.getViewer("other-token"))?.expiredAt, undefined);
});

Deno.test("accessUrls returns viewer URLs and admin URL only for admins", () => {
  const member = createViewer({
    name: "Solveig",
    email: "solveig@example.com",
    groups: ["no"],
    isAdmin: false,
    token: "test-token",
  });
  assertEquals(accessUrls(member, "https://family.example/"), {
    calendar: "https://family.example/view/test-token",
    admin: null,
    // iCal uses the stable feed token, not the rotating session token.
    ical: `https://family.example/cal/${member.feedToken}.ics`,
  });

  assertEquals(
    accessUrls({ ...member, isAdmin: true }, "https://family.example").admin,
    "https://family.example/admin/?token=test-token",
  );
});

Deno.test("createViewer assigns a distinct, stable feed token", () => {
  const a = createViewer({
    name: "A",
    email: "a@example.com",
    groups: [],
    isAdmin: false,
    token: "a",
  });
  const b = createViewer({
    name: "B",
    email: "b@example.com",
    groups: [],
    isAdmin: false,
    token: "b",
  });
  assert(a.feedToken && /^[A-Za-z0-9_-]{32}$/.test(a.feedToken));
  assert(a.feedToken !== a.token);
  assert(a.feedToken !== b.feedToken);
});

Deno.test("ensureFeedToken backfills a legacy viewer once, then is stable", async () => {
  const legacy: Viewer = {
    token: "legacy",
    name: "Old",
    email: "old@example.com",
    groups: [],
    isAdmin: false,
  };
  const store = await memoryStore([], [], [legacy]);

  const first = await ensureFeedToken(store, legacy);
  assert(/^[A-Za-z0-9_-]{32}$/.test(first));
  const stored = await store.getViewer("legacy");
  assertEquals(stored?.feedToken, first);

  // A viewer that already has one is returned untouched.
  assertEquals(await ensureFeedToken(store, stored!), first);
});

Deno.test("viewerByFeedToken resolves only the active owner", async () => {
  const active = createViewer({
    name: "A",
    email: "a@example.com",
    groups: [],
    isAdmin: false,
    token: "a",
  });
  const expired: Viewer = {
    ...createViewer({ name: "B", email: "b@example.com", groups: [], isAdmin: false, token: "b" }),
    expiredAt: "2025-01-01T00:00:00Z",
  };
  const store = await memoryStore([], [], [active, expired]);

  assertEquals((await viewerByFeedToken(store, active.feedToken!))?.token, "a");
  assertEquals(await viewerByFeedToken(store, expired.feedToken!), null);
  assertEquals(await viewerByFeedToken(store, "nope"), null);
});

Deno.test("re-issuing a link carries the feed token forward", async () => {
  const old = createViewer({
    name: "Solveig",
    email: "solveig@example.com",
    groups: ["no"],
    isAdmin: false,
    token: "old",
  });
  const store = await memoryStore([], [], [old]);
  const replacement = createViewer({
    name: "Solveig",
    email: "solveig@example.com",
    groups: ["no"],
    isAdmin: false,
    token: "new",
  });

  await expirePreviousViewerLinks(store, replacement);

  // Same feed token => an existing calendar subscription keeps working.
  assertEquals(replacement.feedToken, old.feedToken);
});
