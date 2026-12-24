import { buildFeed, feedEtag } from "../lib/feed.ts";
import { assert, assertEquals, assertStringIncludes } from "./asserts.ts";
import { memoryStore, TEST_GROUPS, TEST_PEOPLE, TEST_VIEWERS } from "./fixtures.ts";

const fixedNow = new Date(Date.UTC(2026, 5, 1));
const fixedStamp = new Date(Date.UTC(2026, 5, 1, 0, 0, 0));

Deno.test("buildFeed produces a well-formed calendar from the seed store", async () => {
  const ics = await buildFeed(await memoryStore(TEST_PEOPLE, TEST_GROUPS, TEST_VIEWERS), {
    now: fixedNow,
    dtstamp: fixedStamp,
  });

  assertStringIncludes(ics, "BEGIN:VCALENDAR");
  assertStringIncludes(ics, "X-WR-CALNAME:Family Calendar");
  assert(!/[^\r]\n/.test(ics), "all newlines must be CRLF");

  // One recurring birthday per dated person, plus one recurring death
  // anniversary per remembered person.
  const datedPeople = TEST_PEOPLE.filter((p) => p.born).length;
  const remembered = TEST_PEOPLE.filter((p) => p.died).length;
  const rrules = (ics.match(/RRULE:FREQ=YEARLY/g) ?? []).length;
  assertEquals(rrules, datedPeople + remembered);

  // Balanced VEVENT blocks.
  const begin = (ics.match(/BEGIN:VEVENT/g) ?? []).length;
  const end = (ics.match(/END:VEVENT/g) ?? []).length;
  assertEquals(begin, end);

  // A known seeded birthday and a computed holiday are both present.
  assertStringIncludes(ics, "🎂 Solveig");
  assertStringIncludes(ics, "Constitution Day"); // May 17, computed
});

Deno.test("buildFeed group filter subsets people (the per-viewer seam)", async () => {
  const dkOnly = await buildFeed(await memoryStore(TEST_PEOPLE, TEST_GROUPS, TEST_VIEWERS), {
    groups: ["dk"],
    now: fixedNow,
    dtstamp: fixedStamp,
  });
  assertStringIncludes(dkOnly, "🎂 Mette"); // DK person present
  assert(!dkOnly.includes("🎂 Solveig"), "NO person should be excluded");

  // Holidays are independent of the people filter.
  assertStringIncludes(dkOnly, "Christmas Day");
});

Deno.test("feedEtag is deterministic and tracks content, not timestamps", async () => {
  const store = await memoryStore(TEST_PEOPLE, TEST_GROUPS, TEST_VIEWERS);
  const first = await feedEtag(store, { now: fixedNow });
  assert(/^"[0-9a-f]{32}"$/.test(first), "quoted hex etag for HTTP headers");
  assertEquals(await feedEtag(store, { now: fixedNow }), first, "same content, same tag");

  const dkOnly = await feedEtag(store, { groups: ["dk"], now: fixedNow });
  assert(dkOnly !== first, "group subsets fingerprint differently");

  await store.upsertPerson({
    id: "nyfødt",
    name: "Nyfødt",
    born: "2026-05-30",
    died: null,
    affiliation: "no",
    notes: "",
  });
  assert(await feedEtag(store, { now: fixedNow }) !== first, "content change moves the tag");
});

Deno.test("buildFeed holiday window scales with past/future years", async () => {
  const wide = await buildFeed(await memoryStore(TEST_PEOPLE, TEST_GROUPS, TEST_VIEWERS), {
    now: fixedNow,
    dtstamp: fixedStamp,
    pastYears: 0,
    futureYears: 0,
  });
  // Only 2026 holidays in a single-year window: New Year's Day appears once.
  assertEquals((wide.match(/New Year's Day/g) ?? []).length, 1);
});

Deno.test("the ETag moves when the 29 February window does, at new year in Oslo", async () => {
  const person = (born: string) => ({ ...TEST_PEOPLE[0], id: "kari", name: "Kari", born });
  // An empty holiday window, so only the birthday can move the tag.
  const at = (now: string) => ({ now: new Date(now), pastYears: 0, futureYears: -1 });
  const before = at("2026-12-31T22:30:00Z");
  const after = at("2026-12-31T23:30:00Z");

  const leap = await memoryStore([person("2000-02-29")], TEST_GROUPS, []);
  assert(!(await buildFeed(leap, before)).includes("UID:bday-kari.2037@"));
  assertStringIncludes(await buildFeed(leap, after), "UID:bday-kari.2037@");
  assert(await feedEtag(leap, before) !== await feedEtag(leap, after), "the tag must change");

  const ordinary = await memoryStore([person("2000-02-28")], TEST_GROUPS, []);
  assertEquals(await feedEtag(ordinary, before), await feedEtag(ordinary, after));
});
