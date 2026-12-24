import { accessibleKeys } from "../lib/access.ts";
import { viewerByFeedToken } from "../lib/members.ts";
import { Store } from "../lib/store.ts";
import { CURRENT_SCHEMA, requireCurrentSchema, upgradeSchema } from "../lib/upgrade.ts";
import { sessionViewer } from "../lib/viewer_auth.ts";
import { READERS, rehearse } from "../scripts/rehearse_upgrade.ts";
import { assert, assertEquals, assertStringIncludes } from "./asserts.ts";
import { withCookie } from "./fixtures.ts";

type Fields = Record<string, unknown>;

/** What a database held before members had ids. Tokens are `<name>-token` unless given. */
interface OldFamily {
  viewers?: (Fields & { name: string })[];
  groups?: Fields[];
  people?: Fields[];
  events?: Fields[];
  passkeys?: { id: string; email?: string }[];
  audit?: number;
}

const BRANCH = { key: "no", label: "Norsk gren", color: "blue" };
const EXPIRED = "2026-05-01T00:00:00.000Z";

function list(key: string, owner: string | undefined): Fields {
  return { key, label: `Liste ${key}`, color: "teal", kind: "personal", owner, listed: false };
}

function person(id: string, affiliation: string, fields: Fields = {}): Fields {
  return { id, name: id, born: "1990-06-15", died: null, affiliation, notes: "", ...fields };
}

async function fill(kv: Deno.Kv, family: OldFamily): Promise<void> {
  await kv.set(["events", "party"], {
    id: "party",
    kind: "other",
    title: "Sommerfest",
    date: "2020-07-01",
    groups: ["no"],
    notes: "",
  });
  for (const viewer of family.viewers ?? []) {
    const token = (viewer.token as string) ?? `${viewer.name.toLowerCase()}-token`;
    await kv.set(["viewers", token], { groups: ["no"], isAdmin: false, ...viewer, token });
  }
  if (family.groups) await kv.set(["groups"], family.groups);
  for (const entry of family.people ?? []) await kv.set(["people", entry.id as string], entry);
  for (const entry of family.events ?? []) await kv.set(["events", entry.id as string], entry);
  for (const entry of family.passkeys ?? []) {
    await kv.set(["passkeys", entry.id], {
      userHandle: "handle",
      publicKey: "k".repeat(200),
      counter: 0,
      label: "iPhone",
      transports: ["internal"],
      createdAt: EXPIRED,
      ...entry,
    });
  }
  for (let i = 0; i < (family.audit ?? 0); i++) {
    const at = new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString();
    const viewers = family.viewers!;
    await kv.set(["audit", at, String(i)], {
      at,
      actor: viewers[i % viewers.length].name,
      action: i % 2 ? "update" : "login_link",
      targetId: i % 2 ? "halvor" : `${viewers[i % viewers.length].name.toLowerCase()}-token`,
      detail: "Something was done",
    });
  }
}

/** Rehearses on a file with `family` in it. */
async function rehearsal(family: OldFamily) {
  const dir = await Deno.makeTempDir();
  const lines: string[] = [];
  try {
    const kv = await Deno.openKv(`${dir}/kv.sqlite3`);
    await fill(kv, family);
    kv.close();
    const ready = await rehearse(`${dir}/kv.sqlite3`, (line) => lines.push(line));
    return { ready, lines, report: lines.join("\n") };
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

/** Upgrades `family` in memory. */
async function upgraded(family: OldFamily) {
  const kv = await Deno.openKv(":memory:");
  await fill(kv, family);
  const notes: string[] = [];
  await upgradeSchema(kv, (line) => notes.push(line));
  const store = new Store(kv);
  const signedIn = async (token: string) =>
    (await sessionViewer(withCookie(`family_viewer=${token}`), store))!;
  return { store, notes, signedIn };
}

Deno.test("there is a rehearsal reader for every database format", () => {
  assertEquals(READERS.length, CURRENT_SCHEMA + 1);
});

Deno.test("rehearsal: an ordinary old database is ready, and nobody is named", async () => {
  const { ready, lines, report } = await rehearsal({
    viewers: [
      { name: "Kari", email: "kari@example.com", groups: ["no", "p-kari"], isAdmin: true },
      { name: "Kari", token: "kari-old", email: "kari@example.com", expiredAt: EXPIRED },
      { name: "Odd", email: "odd@example.com", feedToken: "odd-feed" },
    ],
    groups: [BRANCH, list("p-kari", "kari@example.com")],
    people: [person("halvor", "p-kari"), person("astrid", "no")],
    passkeys: [{ id: "credential", email: "kari@example.com" }],
  });
  assert(ready, report);
  assertEquals(lines.at(-1), "READY: this version can take over the database.");
  assertStringIncludes(report, "Active members who reach the same people and events: 2 of 2");
  assertStringIncludes(report, "Expired copies of a member, merged with that member: 1");
  assertStringIncludes(report, "A second start leaves everything as it is: yes");
  assertStringIncludes(report, "A person can be edited, and the edit undone: yes");
  assert(/^Members without access +1 +0$/m.test(report), report);
  for (const secret of ["kari", "odd", "halvor", "astrid", "liste", "norsk", "example.com"]) {
    assert(!report.toLowerCase().includes(secret), `the report mentions ${secret}`);
  }
});

Deno.test("rehearsal: awkward but harmless records are reported and do not stop a deploy", async () => {
  const { ready, report } = await rehearsal({
    viewers: [
      { name: "Kari", email: "kari@example.com", groups: ["no", "p-gone"] },
      { name: "Emil", email: "", groups: [] },
    ],
    groups: [BRANCH, list("p-gone", "gone@example.com"), list("p-kari", "kari@example.com")],
    people: [
      person("astrid", "no", { born: "1990-02-30" }),
      person("halvor", "no"),
      person("solveig", "p-kari"),
    ],
    events: [{
      id: "bad",
      kind: "other",
      title: "x",
      date: "2020-13-01",
      groups: ["no"],
      notes: "",
    }],
    passkeys: [{ id: "orphan", email: "nobody@example.com" }, { id: "older" }],
  });
  assert(ready, report);
  assertStringIncludes(report, "date that does not exist, not shown until corrected: 2");
  assertStringIncludes(report, "no member has the address they belong to: 2");
  assertStringIncludes(report, "no member has the address of the owner: 1");
  assertStringIncludes(report, "see their own list without having to follow it: 1");
  assertStringIncludes(report, "follow nothing, so their calendar is empty: 1");
});

Deno.test("rehearsal: a private list stays with its owner", async () => {
  const { ready, report } = await rehearsal({
    viewers: [
      { name: "Kari", email: "kari@example.com", groups: ["no", "p-kari"] },
      { name: "Odd", email: "odd@example.com", groups: ["no", "p-kari"] },
    ],
    groups: [BRANCH, list("p-kari", "kari@example.com")],
    people: [person("halvor", "p-kari")],
  });
  assert(ready, report);
  assertStringIncludes(report, "same people and events: 1 of 2");
  assertStringIncludes(report, "private list that belongs to somebody else: 1");
});

Deno.test("rehearsal: people that a member would lose make it not ready", async () => {
  const kari = { name: "Kari", email: "kari@example.com", groups: ["no", "p-x"] };
  const cases: [OldFamily, string][] = [
    [
      { viewers: [kari], groups: [BRANCH, list("p-x", "gone@example.com")] },
      "lose people on a personal list without an owner: 1",
    ],
    [
      {
        viewers: [kari, { ...kari, name: "Odd" }],
        groups: [BRANCH, list("p-x", "kari@example.com")],
      },
      "lose their own list to another member with the same address: 1",
    ],
    // No groups were ever stored.
    [{ viewers: [kari] }, "lose people in a branch or list that does not exist: 1"],
  ];
  for (const [family, problem] of cases) {
    const { ready, lines, report } = await rehearsal({ ...family, people: [person("h", "p-x")] });
    assert(!ready, report);
    assertStringIncludes(report, `PROBLEM: Members who ${problem}`);
    assert(lines.at(-1)!.startsWith("NOT READY"), report);
  }
});

Deno.test("rehearsal: no groups and no people at all is fine", async () => {
  const { ready, report } = await rehearsal({ viewers: [{ name: "Kari", groups: [] }] });
  assert(ready, report);
  assertStringIncludes(report, "editing was not tried");
});

Deno.test("rehearsal: a current database is ready, one from a newer version is not", async () => {
  const dir = await Deno.makeTempDir();
  try {
    const path = `${dir}/kv.sqlite3`;
    (await Store.open(path)).close();
    assert(await rehearse(path, () => {}));

    const kv = await Deno.openKv(path);
    await kv.set(["schema_version"], 999);
    kv.close();
    const lines: string[] = [];
    assertEquals(await rehearse(path, (line) => lines.push(line)), false);
    assertStringIncludes(lines.join("\n"), "newer version");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("rehearsal: the script reads the source, says how it went and leaves no copy", async () => {
  const dir = await Deno.realPath(await Deno.makeTempDir());
  const repo = Deno.cwd();
  const source = `${dir}/.data/kv.sqlite3`;
  const run = async (...args: string[]) => {
    const { code, stdout, stderr } = await new Deno.Command(Deno.execPath(), {
      args: [
        ...["run", `--config=${repo}/deno.json`, "-A", `${repo}/scripts/rehearse_upgrade.ts`],
        ...args,
      ],
      cwd: dir,
      env: { TMPDIR: `${dir}/tmp`, KV_PATH: "", ENVIRONMENT: "DEV", NO_COLOR: "1" },
    }).output();
    const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
    return { code, out: decode(stdout), err: decode(stderr) };
  };
  const files = async (path: string) => (await Array.fromAsync(Deno.readDir(path))).length;
  try {
    await Deno.mkdir(`${dir}/.data`);
    await Deno.mkdir(`${dir}/tmp`);
    const kv = await Deno.openKv(source);
    await fill(kv, { viewers: [{ name: "Kari" }], groups: [BRANCH], people: [person("h", "no")] });
    kv.close();
    const before = await Deno.readFile(source);

    const prod = ["--prod", "--confirm=production"];
    const good = await run(...prod);
    assertEquals(good.code, 0, good.out + good.err);
    assertStringIncludes(good.out, "\nREADY:");
    assertEquals(await Deno.readFile(source), before);
    assertEquals(await files(`${dir}/.data`), 1);
    assertEquals(await files(`${dir}/tmp`), 0);

    const unconfirmed = await run("--prod");
    assertEquals(unconfirmed.code, 1);
    assertStringIncludes(unconfirmed.err, "Not confirmed");

    // While the server has it open.
    const open = await Deno.openKv(source);
    await open.set(["people", "x"], person("x", "gone"));
    const kept = await run(...prod, "--keep");
    assertEquals((await open.get(["schema_version"])).value, null);
    open.close();
    assertEquals(kept.code, 0, kept.out + kept.err);
    assertEquals(await files(`${dir}/tmp`), 1);

    const later = await Deno.openKv(source);
    await later.set(["schema_version"], 999);
    later.close();
    const newer = await run(...prod);
    assertEquals(newer.code, 1);
    assertStringIncludes(newer.out, "\nNOT READY:");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

// --- The upgrade itself, on the same awkward records ---

Deno.test("upgrade: two members sharing an address stay two, also when one has no access", async () => {
  const shared = "hjemme@example.com";
  const { store, notes, signedIn } = await upgraded({
    viewers: [
      { name: "Astrid", email: shared, expiredAt: EXPIRED },
      { name: "Kari", email: shared },
      { name: "Odd", email: shared, groups: ["no", "p-odd"] },
      { name: "Odd", token: "odd-old", email: shared, expiredAt: EXPIRED },
    ],
    groups: [BRANCH, list("p-odd", shared)],
    people: [person("halvor", "p-odd")],
  });
  const viewers = await store.listViewers();
  assertEquals(viewers.map(({ name }) => name).sort(), ["Astrid", "Kari", "Odd"]);
  assertEquals(viewers.filter(({ expiredAt }) => expiredAt).map(({ name }) => name), ["Astrid"]);
  // The list goes to the one who used it, not the first one with the address.
  const odd = await signedIn("odd-token");
  assertEquals((await store.listGroups())[1].ownerId, odd.id);
  assertEquals(notes, [
    "Upgraded the database to format 1.",
    "Expired copies of a member, merged with that member: 1",
  ]);
});

Deno.test("upgrade: someone given a new address keeps their calendar and their list", async () => {
  // Replacing a link carried the calendar address over, whatever the email was.
  const { store, signedIn } = await upgraded({
    viewers: [
      { name: "Kari", token: "a", email: "old@example.com", feedToken: "f", expiredAt: EXPIRED },
      { name: "Kari", token: "b", email: "new@example.com", feedToken: "f" },
      { name: "Odd", token: "c", feedToken: "g", expiredAt: EXPIRED },
      { name: "Odd", token: "d", email: "odd@example.com", feedToken: "g" },
    ],
    groups: [BRANCH, list("p-kari", "old@example.com")],
  });
  const [kari, odd] = [await signedIn("b"), await signedIn("d")];
  assertEquals((await store.listViewers()).length, 2);
  assertEquals((await viewerByFeedToken(store, "f"))?.id, kari.id);
  assertEquals((await viewerByFeedToken(store, "g"))?.id, odd.id);
  assertEquals((await store.listGroups())[1].ownerId, kari.id);
});

Deno.test("upgrade: members without an address are kept apart, with their lists", async () => {
  const { store, signedIn } = await upgraded({
    viewers: [
      { name: "Emil", email: "" },
      { name: "Åse", token: "ase", groups: ["no", "list-"] },
      { name: "Emil", token: "emil-old", expiredAt: EXPIRED },
    ],
    groups: [BRANCH, list("list-", "")],
  });
  assertEquals((await store.listViewers()).length, 3);
  assertEquals((await store.listGroups())[1].ownerId, (await signedIn("ase")).id);
  assertEquals((await signedIn("emil-token")).email, undefined);
});

Deno.test("upgrade: a member from before the follow list still sees the whole family", async () => {
  const { store, signedIn } = await upgraded({
    viewers: [{ name: "Kari", groups: undefined }, { name: "Odd", groups: [] }],
    groups: [BRANCH, list("p-x", "x@example.com")],
  });
  const groups = await store.listGroups();
  assertEquals([...accessibleKeys(await signedIn("kari-token"), groups)], ["no"]);
  assertEquals([...accessibleKeys(await signedIn("odd-token"), groups)], []);
});

Deno.test("upgrade: a large family fits in one commit, and is ready", async () => {
  const names = Array.from({ length: 60 }, (_, i) => `Medlem ${i}`);
  const email = (i: number) => `medlem${i}@example.com`;
  const viewers = names.flatMap((name, i) => [
    {
      name,
      token: `${name.toLowerCase()}-token`,
      email: email(i),
      groups: ["no", `p-${i}`],
      feedToken: `feed-${i}`,
      newsletter: { email: email(i), subscribedAt: EXPIRED, updatedAt: EXPIRED },
    },
    { name, token: `old-${i}`, email: email(i), feedToken: `feed-${i}`, expiredAt: EXPIRED },
    { name, token: `older-${i}`, email: email(i), expiredAt: EXPIRED },
  ]);
  const { ready, report } = await rehearsal({
    viewers,
    groups: [BRANCH, ...names.map((_, i) => list(`p-${i}`, email(i)))],
    people: Array.from({ length: 300 }, (_, i) => person(`p${i}`, i % 5 ? "no" : `p-${i % 60}`)),
    passkeys: names.flatMap((_, i) => [1, 2, 3].map((n) => ({ id: `${i}-${n}`, email: email(i) }))),
    audit: 5000,
  });
  assert(ready, report);
  assertStringIncludes(report, "same people and events: 60 of 60");
  assertStringIncludes(report, "merged with that member: 120");
});

Deno.test("upgrade: one that fails leaves the members as the older version wrote them", async () => {
  const kv = await Deno.openKv(":memory:");
  // Far more members than fit in one commit.
  const viewers = Array.from({ length: 400 }, (_, i) => ({ name: `M${i}` }));
  await fill(kv, { viewers, groups: [BRANCH] });
  const stored = async () =>
    (await Array.fromAsync(kv.list({ prefix: [] }))).map(({ versionstamp }) => versionstamp);
  const before = await stored();
  const failure = await upgradeSchema(kv, () => {}).then(() => null, (error) => error);
  assert(failure instanceof Error);
  assertEquals(await stored(), before);
  assert(await requireCurrentSchema(kv).then(() => false, () => true));
  kv.close();
});
