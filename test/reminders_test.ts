import { RUN_LEASE_MS } from "../lib/delivery.ts";
import { setFlagStage, type Stage } from "../lib/flags.ts";
import type { GroupInfo, Person, Viewer } from "../lib/model.ts";
import { checkReminders, isLiveServer, startReminders } from "../lib/reminder_scheduler.ts";
import { RETRY_REFUSED_MS, sendReminders } from "../lib/reminder_send.ts";
import { setReminders } from "../lib/reminders.ts";
import { Store } from "../lib/store.ts";
import { assert, assertEquals, assertRejects, assertStringIncludes } from "./asserts.ts";
import { member as plainMember, memoryStore } from "./fixtures.ts";
import { Provider } from "./provider.ts";

Deno.env.set("BASE_URL", "https://cal.example.com");
Deno.env.set("LINK_SECRET", "only-for-tests-0123456789-abcdefghij");

const GROUPS: GroupInfo[] = [
  { key: "berg", label: "Berg", color: "blue" },
  { key: "dahl", label: "Dahl", color: "rose" },
  { key: "list-odd", label: "Odds folk", color: "slate", kind: "personal", ownerId: "id-Odd" },
];

function person(name: string, born: string | null, fields: Partial<Person> = {}): Person {
  const id = name.toLowerCase().replaceAll(" ", "-");
  return { id, name, born, died: null, affiliation: "berg", notes: "", ...fields };
}

/** Everyone here is about 10 June, except the last two. */
const PEOPLE: Person[] = [
  person("Emil", "2018-06-10", { phone: "+4712345678", photo: "photo-id", notes: "Liker kake" }),
  person("Åse", "06-10"),
  person("Halvor", "1950-06-10", { died: "2020-01-01" }),
  person("Solveig", "1984-06-10", { affiliation: "dahl" }),
  person("Odds venn", "1984-06-10", { affiliation: "list-odd" }),
  person("Per", "1990-06-09"),
  person("Liv", "1990-06-11"),
];

function member(name: string, fields: Partial<Viewer> = {}): Viewer {
  return plainMember(`id-${name}`, name, {
    email: `${name.toLowerCase()}@example.com`,
    emailVerifiedAt: "2026-01-01",
    follow: ["berg"],
    remindersSince: "2026-01-01",
    ...fields,
  });
}

/** 9 June in summer time: two hours ahead of UTC. */
const oslo = (time: string, day = "2026-06-09") => new Date(`${day}T${time}:00+02:00`);
const at = (time: string, day?: string) => () => oslo(time, day);

async function setup(viewers: Viewer[], stage: Stage = "everyone", people = PEOPLE) {
  const store = await memoryStore(people, GROUPS, viewers);
  await setFlagStage(store, "reminders", stage, "Kari");
  return { store, provider: new Provider() };
}

const statuses = async (store: Store) =>
  Object.fromEntries((await store.listReminders()).map((entry) => [entry.viewerId, entry.status]));

// --- What is in it ---

Deno.test("one mail names everyone the reader can see who has a birthday tomorrow", async () => {
  const { store, provider } = await setup([
    member("Astrid", { name: "Astrid Berg", follow: ["berg", "dahl", "list-odd"] }),
    member("Odd"),
    member("Kari", { follow: ["dahl"], locale: "en" }),
  ]);
  await sendReminders(store, provider, at("08:00"));
  const mail = (to: string) => provider.delivered.find((message) => message.to.startsWith(to))!;
  assertEquals(provider.to, ["astrid@example.com", "kari@example.com", "odd@example.com"]);

  // Not the dead, nobody from today or the day after, and not Odd's private list.
  const astrid = mail("astrid");
  assertEquals(
    astrid.subject,
    "Bursdag i morgen: Emil, Solveig og Åse",
  );
  assert(astrid.text.startsWith(
    "Hei Astrid,\n\nBursdag i morgen, onsdag 10. juni:\n\n" +
      "Emil fyller 8 år\n\nSolveig fyller 42 år\n\nÅse har bursdag\n\n",
  ));
  assertStringIncludes(mail("odd").subject, "Odds venn");

  const kari = mail("kari");
  assertEquals(kari.subject, "Birthday tomorrow: Solveig");
  assertStringIncludes(kari.text, "Birthday tomorrow, Wednesday 10 June:\n\nSolveig turns 42");

  for (const { headers, text, html } of provider.delivered) {
    assert(!/12345678|photo-id|kake/.test(text + html), "a name and an age, nothing more");
    const url = headers!["List-Unsubscribe"].slice(1, -1);
    assertEquals(headers!["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
    assert(url.startsWith("https://cal.example.com/reminders/unsubscribe?m=id-"));
    assertStringIncludes(text, url);
    assertStringIncludes(html!, url.replaceAll("&", "&amp;"));
  }
});

Deno.test("no mail when nobody has a birthday, and nothing is recorded", async () => {
  const { store, provider } = await setup([member("Astrid", { follow: ["dahl"] })]);
  await sendReminders(store, provider, at("08:00", "2026-06-08"));
  await sendReminders(store, provider, at("08:00", "2026-06-10"));
  assertEquals(provider.requests, []);
  assertEquals(await store.listReminders(), []);
});

Deno.test("29 February is told the day before the 28th in ordinary years", async () => {
  const people = [person("Emil", "2020-02-29"), person("Åse", "1980-02-28")];
  const subjects = async (day: string) => {
    const { store, provider } = await setup([member("Astrid")], "everyone", people);
    await sendReminders(store, provider, () => new Date(`${day}T09:00:00+01:00`));
    return provider.delivered.map((message) => message.subject);
  };
  assertEquals(await subjects("2027-02-27"), ["Bursdag i morgen: Emil og Åse"]);
  assertEquals(await subjects("2027-02-28"), []);
  assertEquals(await subjects("2028-02-27"), ["Bursdag i morgen: Åse"]);
  assertEquals(await subjects("2028-02-28"), ["Bursdag i morgen: Emil"]);
});

Deno.test("New Year's Day is told on New Year's Eve, with the age of the new year", async () => {
  const { store, provider } = await setup([member("Astrid")], "everyone", [
    person("Emil", "2020-01-01"),
  ]);
  await sendReminders(store, provider, () => new Date("2026-12-31T08:00:00+01:00"));
  assertStringIncludes(provider.delivered[0].text, "fredag 1. januar:\n\nEmil fyller 7 år");
});

// --- When ---

Deno.test("mail goes out from 08:00 until 20:00 in Oslo, whatever the season", async () => {
  const people = [
    person("A", "1990-01-15"),
    person("B", "1990-06-10"),
    // The clocks change in the night before 29 March and 25 October 2026.
    person("C", "1990-03-30"),
    person("D", "1990-10-26"),
  ];
  const cases: [string, number][] = [
    ["2026-01-14T06:59:00Z", 0],
    ["2026-01-14T07:00:00Z", 1],
    ["2026-01-14T18:59:00Z", 1],
    ["2026-01-14T19:00:00Z", 0],
    ["2026-06-09T05:59:00Z", 0],
    ["2026-06-09T06:00:00Z", 1],
    ["2026-06-09T17:59:00Z", 1],
    ["2026-06-09T18:00:00Z", 0],
    ["2026-03-29T05:59:00Z", 0],
    ["2026-03-29T06:00:00Z", 1],
    ["2026-10-25T06:59:00Z", 0],
    ["2026-10-25T07:00:00Z", 1],
    // Already the 9th in UTC terms, but still night in Oslo.
    ["2026-06-08T23:00:00Z", 0],
  ];
  for (const [now, mails] of cases) {
    const { store, provider } = await setup([member("Astrid")], "everyone", people);
    await sendReminders(store, provider, () => new Date(now));
    assertEquals(provider.delivered.length, mails, `at ${now}`);
  }
});

Deno.test("a day of checks sends one mail, and a server that slept catches up", async () => {
  const { store, provider } = await setup([member("Astrid")]);
  for (let minute = 0; minute < 24 * 60; minute += 5) {
    const now = new Date(oslo("00:00").getTime() + minute * 60_000);
    await sendReminders(store, provider, () => now);
  }
  assertEquals(provider.requests.length, 1);

  const late = await setup([member("Astrid")]);
  await sendReminders(late.store, late.provider, at("19:55"));
  assertEquals(late.provider.delivered.length, 1);
  // The whole day was missed, so nothing is said about it afterwards.
  const missed = await setup([member("Astrid")]);
  await sendReminders(missed.store, missed.provider, at("20:01"));
  await sendReminders(missed.store, missed.provider, at("08:00", "2026-06-10"));
  assertEquals(missed.provider.delivered.map((mail) => mail.subject), ["Bursdag i morgen: Liv"]);
});

Deno.test("a run that is overtaken by the evening, or by sleep, stops", async () => {
  for (const wake of [oslo("20:00"), oslo("09:00", "2026-06-10")]) {
    const { store, provider } = await setup([member("Astrid"), member("Odd")]);
    let now = oslo("19:59");
    provider.during = () => void (now = wake);
    await sendReminders(store, provider, () => now);
    assertEquals(provider.requests.length, 1);
  }
});

// --- Never twice ---

Deno.test("two processes checking at once send one mail each", async () => {
  const path = await Deno.makeTempFile({ suffix: ".sqlite3" });
  const [one, two] = [
    await Store.open(path, { upgrade: true }),
    await Store.open(path, { upgrade: true }),
  ];
  try {
    await one.setGroups(GROUPS);
    for (const entry of PEOPLE) await one.upsertPerson(entry);
    for (const name of ["Astrid", "Kari", "Emil"]) await one.upsertViewer(member(name));
    await setFlagStage(one, "reminders", "everyone", "Kari");
    const provider = new Provider();
    provider.during = () => new Promise((resolve) => setTimeout(resolve, 5));
    await Promise.all([one, two].map((store) => sendReminders(store, provider, at("08:00"))));
    assertEquals(provider.requests.length, 3);
    assertEquals(provider.to, ["astrid@example.com", "emil@example.com", "kari@example.com"]);
  } finally {
    one.close();
    two.close();
    for (const suffix of ["", "-shm", "-wal"]) await Deno.remove(path + suffix).catch(() => {});
  }
});

Deno.test("a restart in the middle: the claimed mail waits, then repeats under the same key", async () => {
  const { store, provider } = await setup([member("Astrid"), member("Odd")]);
  // The process dies while the first mail is on its way: no outcome is recorded.
  const crash = new Provider();
  crash.answer = () => "lost answer";
  await sendReminders(store, crash, at("08:00"));
  const day = "2026-06-09";
  const claimed = { status: "sending", error: undefined } as const;
  await store.updateReminder(day, "id-Astrid", (entry) => entry && { ...entry, ...claimed });
  await store.updateReminder(day, "id-Odd", (entry) => entry && { ...entry, status: "sent" });

  await sendReminders(store, provider, at("08:04"));
  assertEquals(provider.requests, [], "another process may still be at it");
  const afterLease = new Date(oslo("08:00").getTime() + RUN_LEASE_MS + 1);
  await sendReminders(store, provider, () => afterLease);
  assertEquals(provider.requests, [crash.requests[0]]);
  assertEquals(await statuses(store), { "id-Astrid": "sent", "id-Odd": "sent" });
});

Deno.test("an unclear mail is repeated only as it was", async () => {
  const { store, provider } = await setup([member("Astrid"), member("Odd")]);
  provider.answer = () => "lost answer";
  await sendReminders(store, provider, at("08:00"));
  assertEquals(await statuses(store), { "id-Astrid": "unclear", "id-Odd": "unclear" });

  // Odd's would now be another mail, and he may have had the first one.
  await store.updateViewer("id-Odd", (viewer) => ({ ...viewer, name: "Odd Berg", locale: "en" }));
  provider.answer = () => "ok";
  await sendReminders(store, provider, at("08:05"));
  assertEquals(provider.requests.length, 3);
  assertEquals(provider.requests[2], provider.requests[0]);
  assertEquals(provider.to, ["astrid@example.com", "odd@example.com"]);
  assertEquals(await statuses(store), { "id-Astrid": "sent", "id-Odd": "unclear" });
});

Deno.test("a refused mail stops nobody else, and is tried again now and then with what is right by then", async () => {
  const { store, provider } = await setup([member("Astrid"), member("Odd")]);
  provider.answer = (message) => message.to.startsWith("astrid") ? "refused" : "ok";
  await sendReminders(store, provider, at("08:00"));
  assertEquals(await statuses(store), { "id-Astrid": "failed", "id-Odd": "sent" });
  await sendReminders(store, provider, at("08:05"));
  assertEquals(provider.requests.length, 2);

  await store.updateViewer("id-Astrid", (viewer) => ({ ...viewer, email: "ny@example.com" }));
  const anHourOn = new Date(oslo("08:00").getTime() + RETRY_REFUSED_MS);
  await sendReminders(store, provider, () => anHourOn);
  assertEquals(provider.to, ["ny@example.com", "odd@example.com"]);
  assert(provider.requests[0].idempotencyKey !== provider.requests[2].idempotencyKey);
});

Deno.test("a member whose record can't be read stops nobody else", async () => {
  const { store, provider } = await setup([member("Astrid"), member("Odd")]);
  const getReminder = store.getReminder.bind(store);
  store.getReminder = (day, id) =>
    id === "id-Astrid" ? Promise.reject(new Error("disk")) : getReminder(day, id);
  await sendReminders(store, provider, at("08:00"));
  assertEquals(provider.to, ["odd@example.com"]);
});

Deno.test("what is stored never says who the mail was about", async () => {
  const { store, provider } = await setup([member("Odd")]);
  await sendReminders(store, provider, at("08:00"));
  const stored = JSON.stringify(await store.listReminders());
  for (const { name } of PEOPLE) assert(!stored.includes(name));
  assert(!stored.includes("example.com"));
});

// --- Who ---

Deno.test("only members who switched it on, have a confirmed address and are in the stage", async () => {
  const members = [
    member("Astrid"),
    member("Kari", { isAdmin: true }),
    member("Odd", { remindersSince: undefined }),
    member("Emil", { emailVerifiedAt: undefined }),
    member("Halvor", { expiredAt: "2026-02-01" }),
  ];
  const reached = async (stage: Stage) => {
    const { store, provider } = await setup(members, stage);
    await sendReminders(store, provider, at("08:00"));
    return provider.to;
  };
  assertEquals(await reached("everyone"), ["astrid@example.com", "kari@example.com"]);
  assertEquals(await reached("admins"), ["kari@example.com"]);
  assertEquals(await reached("off"), []);
});

Deno.test("two who share an address each get their own", async () => {
  const { store, provider } = await setup([
    member("Astrid"),
    member("Odd", { email: "astrid@example.com", follow: ["dahl"] }),
  ]);
  await sendReminders(store, provider, at("08:00"));
  assertEquals(provider.to, ["astrid@example.com", "astrid@example.com"]);
  assertEquals(provider.delivered.map((mail) => mail.text.split("\n")[0]).sort(), [
    "Hei Astrid,",
    "Hei Odd,",
  ]);
});

Deno.test("what changes during a run counts from the next mail on", async () => {
  const change: Record<string, (store: Store) => Promise<unknown>> = {
    "stage off": (store) => setFlagStage(store, "reminders", "off", "Kari"),
    "switched off": (store) => setReminders(store, member("Odd"), false),
    "no access": (store) =>
      store.updateViewer("id-Odd", (viewer) => ({ ...viewer, follow: ["list-odd"] })),
    "address not confirmed": (store) =>
      store.updateViewer("id-Odd", (viewer) => ({ ...viewer, emailVerifiedAt: undefined })),
  };
  for (const [name, apply] of Object.entries(change)) {
    // Without his own list Odd has only the branch he follows.
    const people = PEOPLE.filter((entry) => entry.affiliation !== "list-odd");
    const { store, provider } = await setup([member("Astrid"), member("Odd")], "everyone", people);
    provider.during = () => apply(store);
    await sendReminders(store, provider, at("08:00"));
    assertEquals(provider.to, ["astrid@example.com"], name);
  }
});

Deno.test("the switch needs a confirmed address, and can always be turned off", async () => {
  const unconfirmed = member("Astrid", { emailVerifiedAt: undefined, remindersSince: undefined });
  const odd = member("Odd", { remindersSince: undefined });
  const { store } = await setup([unconfirmed, odd, member("Kari", { emailVerifiedAt: undefined })]);
  await assertRejects(() => setReminders(store, unconfirmed, true));
  await setReminders(store, odd, true);
  await setReminders(store, odd, true);
  await setReminders(store, member("Kari"), false);
  const on = (await store.listViewers()).filter((viewer) => viewer.remindersSince);
  assertEquals(on.map((viewer) => viewer.id), ["id-Odd"]);
  assertEquals(
    (await store.listAudit()).map((entry) => entry.action).filter((action) =>
      action.startsWith("reminders")
    ),
    ["reminders_unsubscribe", "reminders_subscribe"],
  );
});

// --- The scheduler ---

/** Runs `fn` with these variables set, or unset when undefined. */
async function withEnv(values: Record<string, string | undefined>, fn: () => unknown) {
  const before = Object.keys(values).map((name) => [name, Deno.env.get(name)] as const);
  const apply = (entries: Iterable<readonly [string, string | undefined]>) => {
    for (const [name, value] of entries) {
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
    }
  };
  apply(Object.entries(values));
  try {
    await fn();
  } finally {
    apply(before);
  }
}

const MAIL_KEYS = { RESEND_API_KEY: "test", RESEND_FROM: "Kalender <cal@example.com>" };

Deno.test("it runs in the live server only: built, PROD, and on its own database", async () => {
  const live = { ENVIRONMENT: "PROD", KV_PATH: undefined };
  await withEnv(live, () => assertEquals([isLiveServer(true), isLiveServer()], [true, false]));
  await withEnv({ ...live, ENVIRONMENT: "DEV" }, () => assertEquals(isLiveServer(true), false));
  await withEnv({ ...live, KV_PATH: "/tmp/copy" }, () => assertEquals(isLiveServer(true), false));
  // Here it must leave no timer behind, which the test runner would report.
  await withEnv(live, () => startReminders());
});

Deno.test("a check records when it ran and why nothing can be sent", async () => {
  const { store, provider } = await setup([member("Astrid")]);
  const check = () => checkReminders(() => Promise.resolve(store), () => provider, at("08:00"));
  const missing: [Record<string, string | undefined>, string][] = [
    [{ ...MAIL_KEYS, RESEND_API_KEY: undefined }, "RESEND_API_KEY"],
    [{ ...MAIL_KEYS, LINK_SECRET: undefined }, "LINK_SECRET is not set"],
    [{ ...MAIL_KEYS, BASE_URL: undefined }, "BASE_URL is not set"],
  ];
  for (const [env, reason] of missing) {
    await withEnv(env, check);
    assertStringIncludes((await store.getReminderCheck())!.problem!, reason);
  }
  assertEquals(provider.requests, []);

  await withEnv(MAIL_KEYS, check);
  assertEquals(await store.getReminderCheck(), { at: oslo("08:00").toISOString() });
  assertEquals(provider.delivered.length, 1);
});

Deno.test("no error gets out of a check", async () => {
  await withEnv(MAIL_KEYS, async () => {
    const { store, provider } = await setup([member("Astrid")]);
    await checkReminders(() => Promise.reject(new Error("no database")), () => provider);
    store.listViewers = () => Promise.reject(new Error("disk"));
    await checkReminders(() => Promise.resolve(store), () => provider, at("08:00"));
    assertStringIncludes((await store.getReminderCheck())!.problem!, "failed");
    await checkReminders(() => Promise.resolve(store), () => {
      throw new Error("no sender");
    }, at("08:00"));
    store.close();
    await checkReminders(() => Promise.resolve(store), () => provider, at("08:00"));
  });
});
