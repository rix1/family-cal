import { accessibleKeys } from "../lib/access.ts";
import { createBranch, mergeBranch } from "../lib/branches.ts";
import {
  createMember,
  feedUrl,
  followFromForm,
  mailAddress,
  membersByEmail,
  removeAccess,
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

Deno.test("a form says whether it is the whole family or some of it", () => {
  const form = (...fields: [string, string][]) => {
    const data = new FormData();
    for (const [name, value] of fields) data.append(name, value);
    return followFromForm(data);
  };
  const ticked: [string, string][] = [["groups", "dk"], ["groups", "no"], ["lists", "list-1"]];
  assertEquals(form(["family", "all"], ...ticked), { follow: "all", followLists: ["list-1"] });
  // Every branch by name is not the same: it leaves out those that come later.
  assertEquals(form(["family", "some"], ...ticked), {
    follow: ["dk", "no"],
    followLists: ["list-1"],
  });
  assertEquals(form(["family", "some"]), { follow: [], followLists: [] });
});

Deno.test("the whole family and a shared list, also when things change", async () => {
  const list = { ...PRIVATE, ownerId: "odd", listed: true };
  const odd = member("odd", "Odd");
  const store = await memoryStore([], [...TEST_GROUPS, list], [
    member("kari", "Kari"),
    odd,
    member("astrid", "Astrid", { isAdmin: true }),
  ]);
  const kari = async () => (await store.getViewer("kari"))!;
  const sees = async () => [...accessibleKeys(await kari(), await store.listGroups())].sort();
  const lists = async () => [(await kari()).follow, (await kari()).followLists];

  await setFollow(store, await kari(), "all", ["list-1", "list-1"]);
  assertEquals(await lists(), ["all", ["list-1"]]);
  assertEquals(await sees(), ["dk", "list-1", "no"]);
  assertEquals((await store.listAudit())[0].detail, "Following: the whole family, 1 personal list");

  // A new branch comes along by itself, and one that is merged leaves no trace.
  const astrid = (await store.getViewer("astrid"))!;
  const branch = await createBranch(store, { label: "Ny", description: "", color: "" }, astrid);
  assertEquals(await sees(), ["dk", "list-1", "no", branch.key].sort());
  await mergeBranch(store, "dk", branch.key, astrid);
  assertEquals(await lists(), ["all", ["list-1"]]);

  // Kept to themselves again, it is nobody else's, and can't be chosen.
  const share = (listed: boolean) =>
    store.updateGroups((all) => all.map((one) => one.key === "list-1" ? { ...one, listed } : one));
  await share(false);
  assertEquals(await sees(), ["no", branch.key].sort());
  await assertRejects(() => setFollow(store, odd, "all", ["bogus"]));
  const before = await kari();
  await assertRejects(async () => await setFollow(store, before, "all", ["list-1"]));
  await share(true);
  // The owner losing access doesn't take it from the others.
  await removeAccess(store, "odd", astrid);
  assert((await sees()).includes("list-1"));

  // By name instead, and back: never kept in two places.
  await setFollow(store, await kari(), ["no"], ["list-1"]);
  assertEquals(await lists(), [["list-1", "no"], undefined]);
  await setFollow(store, await kari(), "all");
  assertEquals(await lists(), ["all", undefined]);
  assertEquals(await sees(), ["no", branch.key].sort());

  const solveig = await createMember(
    store,
    { name: "Solveig", follow: "all", followLists: ["list-1"] },
    "Astrid",
  );
  assertEquals([solveig.follow, solveig.followLists], ["all", ["list-1"]]);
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
