import {
  createMember,
  feedUrl,
  followFromKeys,
  mailAddress,
  membersByEmail,
  replaceFeedToken,
  setFollow,
  viewerByFeedToken,
} from "../lib/members.ts";
import type { GroupInfo } from "../lib/model.ts";
import { randomToken } from "../lib/tokens.ts";
import { assert, assertEquals, assertRejects } from "./asserts.ts";
import { member, memoryStore, TEST_GROUPS } from "./fixtures.ts";

const PRIVATE: GroupInfo = {
  key: "list-1",
  label: "Kari sitt folk",
  color: "teal",
  kind: "personal",
  ownerId: "kari",
};

Deno.test("randomToken is URL-safe and different every time", () => {
  assert(/^[A-Za-z0-9_-]{32}$/.test(randomToken()));
  assert(randomToken() !== randomToken());
});

Deno.test("members can share a name or an address; an address is optional", async () => {
  const store = await memoryStore([], TEST_GROUPS);
  const odd = await createMember(store, { name: " Odd ", email: "Berg@example.com" }, "Admin");
  const kari = await createMember(store, { name: "Kari", email: "berg@example.com" }, "Admin");
  const namesake = await createMember(store, { name: "Odd", email: " " }, "Admin");

  assertEquals([odd.name, odd.follow, odd.isAdmin], ["Odd", "all", false]);
  assertEquals(namesake.email, undefined);
  assertEquals(new Set([odd, kari, namesake].map((viewer) => viewer.id)).size, 3);
  assertEquals((await store.listViewers()).length, 3);
  assertEquals((await membersByEmail(store, "berg@example.com")).length, 2);
  assertEquals((await store.listAudit()).length, 3);

  // Known to reach them only once a link sent there has been used.
  assertEquals(mailAddress(odd), null);
  assertEquals(mailAddress({ ...odd, emailVerifiedAt: "2026-01-01" }), "berg@example.com");

  await assertRejects(() => createMember(store, { name: " " }, "Admin"));
  await assertRejects(() => createMember(store, { name: "Emil", email: "nope" }, "Admin"));
  await assertRejects(() => createMember(store, { name: "Emil", follow: ["bogus"] }, "Admin"));
});

Deno.test("ticking every branch is the whole family; anything else is a list", () => {
  const groups = [...TEST_GROUPS, { ...PRIVATE, listed: true }];
  assertEquals(followFromKeys(["dk", "no"], groups), "all");
  assertEquals(followFromKeys(["dk"], groups), ["dk"]);
  assertEquals(followFromKeys([], groups), []);
  assertEquals(followFromKeys(["dk", "no", "list-1"], groups), ["dk", "no", "list-1"]);
});

Deno.test("setFollow tidies, checks and audits what a member follows", async () => {
  const kari = member("kari", "Kari");
  const store = await memoryStore([], [...TEST_GROUPS, { ...PRIVATE, ownerId: "odd" }], [kari]);
  assertEquals((await setFollow(store, kari, [" dk ", "no", "dk", ""])).follow, ["dk", "no"]);
  assertEquals((await setFollow(store, kari, [])).follow, []);
  assertEquals((await setFollow(store, kari, "all")).follow, "all");
  assertEquals((await store.listAudit())[0].detail, "Following: the whole family");
  await assertRejects(() => setFollow(store, kari, ["bogus"]));
  await assertRejects(() => setFollow(store, kari, ["list-1"])); // someone else's, not shared
});

Deno.test("a new calendar address replaces the old one", async () => {
  const store = await memoryStore([], [], [member("kari", "Kari"), member("odd", "Odd")]);
  const before = (await viewerByFeedToken(store, "feed-kari"))!;
  assertEquals(before.id, "kari");
  assertEquals(feedUrl(before, "https://fam.example/"), "https://fam.example/cal/feed-kari.ics");

  const after = await replaceFeedToken(store, before);
  assertEquals(await viewerByFeedToken(store, "feed-kari"), null);
  assertEquals((await viewerByFeedToken(store, after.feedToken))?.id, "kari");
  assertEquals((await viewerByFeedToken(store, "feed-odd"))?.id, "odd");
  assertEquals(await viewerByFeedToken(store, ""), null);
  // The address is a secret; the log only says that it changed.
  assert(!JSON.stringify(await store.listAudit()).includes(after.feedToken));
});
