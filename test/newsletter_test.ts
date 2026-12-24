import type { EmailMessage, EmailSender } from "../lib/email.ts";
import type { IntroWriter } from "../lib/intro_writer.ts";
import type { FamilyEvent, GroupInfo, Person, Viewer } from "../lib/model.ts";
import {
  addMonths,
  birthdaysForMonth,
  buildPrompt,
  buildTitlePrompt,
  clearNewsletterPreference,
  createIssue,
  datesForGroups,
  defaultIntro,
  defaultSubject,
  issueReaders,
  loadFamily,
  monthKey,
  monthOccasions,
  monthRemembrances,
  osloToday,
  parseMonthKey,
  readerDates,
  renderDates,
  renderPreview,
  rewriteIssue,
  setNewsletterPreference,
  unseenNames,
  updateIssue,
} from "../lib/newsletter.ts";
import { deleteIssue, sendIssue, sendTestIssue } from "../lib/newsletter_send.ts";
import { assert, assertEquals, assertRejects, assertStringIncludes } from "./asserts.ts";
import { member, memoryStore as closedStore } from "./fixtures.ts";

Deno.env.set("BASE_URL", "https://cal.example.com");
Deno.env.set("LINK_SECRET", "only-for-tests-0123456789-abcdefghij");

/** The newsletter as it works once it is open to all; stages are tested in newsletter_gate_test.ts. */
async function memoryStore(...records: Parameters<typeof closedStore>) {
  const store = await closedStore(...records);
  await store.updateStages((stages) => ({ ...stages, newsletter: "everyone" }));
  return store;
}

/** Captures every message instead of sending. */
class FakeEmailSender implements EmailSender {
  messages: EmailMessage[] = [];
  // deno-lint-ignore require-await
  async send(message: EmailMessage): Promise<void> {
    this.messages.push(message);
  }

  to(name: string): EmailMessage {
    return this.messages.find((message) => message.to.startsWith(name))!;
  }
}

const fixedIntro: IntroWriter = {
  // deno-lint-ignore require-await
  async write(prompt) {
    return prompt.includes("tittel") ? "«Lysere kvelder i vente.»" : "Skreddersydd tekst.";
  },
};

const GROUPS: GroupInfo[] = [
  { key: "berg-siden", label: "Norwegian side", color: "blue" },
  { key: "dahl-siden", label: "Danish side", color: "rose" },
];

const ALL = ["berg-siden", "dahl-siden"];

const PEOPLE: Person[] = [
  {
    id: "kari",
    name: "Kari",
    born: "1984-06-03",
    died: null,
    affiliation: "berg-siden",
    notes: "supersecret note",
  },
  { id: "ola", name: "Ola", born: "06-07", died: null, affiliation: "dahl-siden", notes: "" },
  {
    id: "bestemor",
    name: "Bestemor Anna",
    born: "1931-06-12",
    died: "2020-01-15",
    affiliation: "berg-siden",
    notes: "",
  },
  {
    id: "tante",
    name: "Tante Liv",
    born: "06-03",
    died: "2015-02-02",
    affiliation: "berg-siden",
    notes: "",
  },
  {
    id: "begge",
    name: "Astrid",
    born: "1992-06-20",
    died: null,
    affiliation: "dahl-siden",
    notes: "",
  },
  { id: "juli", name: "Per", born: "1990-07-01", died: null, affiliation: "berg-siden", notes: "" },
  { id: "ukjent", name: "Ukjent", born: null, died: null, affiliation: "berg-siden", notes: "" },
];

const JUNE = { year: 2026, month: 6 };

// A subscriber follows `groups` (their viewer groups) and has opted into the email.
function subscriber(id: string, name: string, email: string, groups: string[]): Viewer {
  return {
    id,
    name,
    email,
    emailVerifiedAt: "2026-01-01T00:00:00.000Z",
    follow: groups,
    isAdmin: false,
    feedToken: `feed-${id}`,
    newsletter: {
      subscribedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  };
}

Deno.test("oslo today crosses midnight at the right UTC offset", () => {
  assertEquals(osloToday(new Date("2026-06-23T21:59:59Z")), { year: 2026, month: 6, day: 23 });
  assertEquals(osloToday(new Date("2026-06-23T22:00:00Z")), { year: 2026, month: 6, day: 24 });
  assertEquals(osloToday(new Date("2026-12-24T22:59:59Z")), { year: 2026, month: 12, day: 24 });
  assertEquals(osloToday(new Date("2026-12-24T23:00:00Z")), { year: 2026, month: 12, day: 25 });
});

Deno.test("month keys parse, format and add across year boundaries", () => {
  assertEquals(monthKey({ year: 2026, month: 6 }), "2026-06");
  assertEquals(parseMonthKey("2026-06"), { year: 2026, month: 6 });
  assertEquals(parseMonthKey("2026-13"), null);
  assertEquals(parseMonthKey("2026-6"), null);
  assertEquals(parseMonthKey("junk"), null);
  assertEquals(addMonths({ year: 2026, month: 12 }, 1), { year: 2027, month: 1 });
  assertEquals(addMonths({ year: 2026, month: 1 }, -1), { year: 2025, month: 12 });
  assertEquals(addMonths({ year: 2026, month: 6 }, 12), { year: 2027, month: 6 });
});

Deno.test("birthdays for a month: filtering, order, ages, unknown years, deceased", () => {
  const all = birthdaysForMonth(PEOPLE, JUNE, ALL);
  assertEquals(all.map((b) => b.personId), ["kari", "tante", "ola", "bestemor", "begge"]);
  const kari = all[0];
  assertEquals(kari.age, 42);
  assertEquals(kari.deceased, false);
  assertEquals(all.find((b) => b.personId === "ola")?.age, null);
  assertEquals(all.find((b) => b.personId === "bestemor")?.age, 95);
  assertEquals(all.find((b) => b.personId === "bestemor")?.deceased, true);

  // Following only the Danish side shows just its members; an empty follow shows nobody.
  const dansk = birthdaysForMonth(PEOPLE, JUNE, ["dahl-siden"]);
  assertEquals(dansk.map((b) => b.personId), ["ola", "begge"]);
  assertEquals(birthdaysForMonth(PEOPLE, JUNE, []), []);
});

Deno.test("29 February is listed on the 28th in ordinary years, and only in February", () => {
  const FEB = { year: 2027, month: 2 };
  const base = { notes: "", affiliation: "berg-siden" };
  const people: Person[] = [
    { ...base, id: "a", name: "Astrid", born: "2000-02-29", died: null },
    { ...base, id: "b", name: "Odd", born: "02-29", died: "2020-02-29" },
  ];
  assertEquals(birthdaysForMonth(people, FEB, ALL).map((b) => [b.day, b.age]), [
    [28, 27],
    [28, null],
  ]);
  assertEquals(birthdaysForMonth(people, { year: 2028, month: 2 }, ALL).map((b) => b.day), [
    29,
    29,
  ]);
  // Exactly one issue a year has them.
  for (const year of [2027, 2028]) {
    const months = Array.from({ length: 12 }, (_, i) => i + 1)
      .flatMap((month) => birthdaysForMonth(people, { year, month }, ALL).map(() => month));
    assertEquals(months, [2, 2]);
  }

  const list = renderDates(FEB, datesForGroups({ groups: [], people, events: [] }, FEB, ALL), "nb");
  // The date of a death is history, not this year's calendar.
  assertStringIncludes(list, "7 år siden Odd forlot oss (29. februar 2020)");
  assertStringIncludes(list, "- **28. februar** – Astrid fyller 27 år");
  assertStringIncludes(list, "- **28. februar** – til minne om Odd");
});

Deno.test("a newborn has a birthday without turning zero, and isn't listed before birth", () => {
  const baby: Person = {
    id: "c",
    name: "Emil",
    born: "2026-06-10",
    died: null,
    affiliation: "berg-siden",
    notes: "",
  };
  assertStringIncludes(
    renderDates(JUNE, datesForGroups({ groups: [], people: [baby], events: [] }, JUNE, ALL), "nb"),
    "- **10. juni** – Emil har bursdag",
  );
  assertEquals(birthdaysForMonth([baby], { year: 2025, month: 6 }, ALL), []);
});

const REMEMBERED: Person[] = [
  {
    id: "farfar",
    name: "Farfar",
    born: null,
    died: "2023-06-20",
    affiliation: "berg-siden",
    notes: "",
  },
  {
    id: "nylig",
    name: "Nylig Gått",
    born: null,
    died: "2026-06-05",
    affiliation: "berg-siden",
    notes: "",
  },
  {
    id: "annen-mnd",
    name: "Vinterbarn",
    born: null,
    died: "2018-01-02",
    affiliation: "berg-siden",
    notes: "",
  },
];

const EVENTS: FamilyEvent[] = [
  {
    id: "w1",
    kind: "wedding",
    title: "Solveig & Halvor",
    date: "2018-06-04",
    groups: ["berg-siden"],
    notes: "",
  },
  {
    id: "b1",
    kind: "baptism",
    title: "Emils dåp",
    date: "06-15",
    groups: ["dahl-siden"],
    notes: "",
  },
];

Deno.test("monthRemembrances: anniversaries from the first year onward, by group", () => {
  const june = monthRemembrances(REMEMBERED, JUNE, ALL);
  assertEquals(june.map((r) => r.personId), ["farfar"]);
  assertEquals(june[0].yearsSince, 3);

  assertEquals(monthRemembrances(REMEMBERED, JUNE, ["dahl-siden"]), []);
});

Deno.test("monthOccasions: family events recurring in the month, year known or not", () => {
  const all = monthOccasions(EVENTS, JUNE, ALL);
  assertEquals(all.map((o) => o.id), ["w1", "b1"]);
  assertEquals(all[0].yearsSince, 8);
  assertEquals(all[1].year, null);
  assertEquals(all[1].yearsSince, null);

  assertEquals(monthOccasions(EVENTS, JUNE, ["berg-siden"]).map((o) => o.id), ["w1"]);
});

const FAMILY = { groups: GROUPS, people: [...PEOPLE, ...REMEMBERED], events: EVENTS };

Deno.test("an event planned for a later year first appears the year it happens", () => {
  const wedding: FamilyEvent = {
    id: "bryllup-2028",
    title: "Kari & Odd",
    kind: "wedding",
    date: "2028-06-10",
    groups: ["berg-siden"],
    notes: "",
  };
  const years = (year: number) =>
    monthOccasions([wedding], { year, month: 6 }, ALL).map((occasion) => occasion.yearsSince);
  assertEquals(years(2026), []);
  assertEquals(years(2027), []);
  assertEquals(years(2028), [null]);
  assertEquals(years(2029), [1]);
});

Deno.test("the list has every kind of date, with the right wording", () => {
  const list = renderDates(JUNE, datesForGroups(FAMILY, JUNE, ALL), "nb");
  assertEquals(
    list,
    [
      "## Bursdager i juni 2026",
      "",
      "- **3. juni** – Kari fyller 42 år",
      "- **3. juni** – til minne om Tante Liv",
      "- **7. juni** – Ola har bursdag",
      "- **12. juni** – Bestemor Anna ville ha fylt 95 år",
      "- **20. juni** – Astrid fyller 34 år",
      "",
      "Det er også 3 år siden Farfar forlot oss (20. juni 2023), " +
      "8 år siden Solveig & Halvor (bryllup) (4. juni 2018) og Emils dåp (dåp) (15. juni) " +
      "denne måneden.",
    ].join("\n"),
  );
});

Deno.test("the same list in English", () => {
  const list = renderDates(JUNE, datesForGroups(FAMILY, JUNE, ["berg-siden"]), "en");
  assertStringIncludes(list, "## Birthdays in June 2026");
  assertStringIncludes(list, "- **3 June** – Kari turns 42");
  assertStringIncludes(list, "- **12 June** – Bestemor Anna would have turned 95");
  assertStringIncludes(
    list,
    "This month it is also 3 years since Farfar passed away (20 June 2023) and " +
      "8 years since Solveig & Halvor (wedding) (4 June 2018).",
  );
});

Deno.test("a month without birthdays has no empty heading, and an empty month no list", () => {
  const family = { ...FAMILY, people: REMEMBERED, events: [] };
  assertEquals(
    renderDates(JUNE, datesForGroups(family, JUNE, ALL), "nb"),
    "Denne måneden er det 3 år siden Farfar forlot oss (20. juni 2023).",
  );
  assertEquals(renderDates(JUNE, datesForGroups(family, JUNE, []), "nb"), "");
});

Deno.test("the standard subject follows the language", () => {
  assertEquals(defaultSubject(JUNE), "Familiekalenderen: bursdager i juni 2026");
  assertEquals(defaultSubject(JUNE, "en"), "Family calendar: birthdays in June 2026");
});

// --- One issue a month ---

const ANNA = () => subscriber("a1", "Anna Berg", "anna@example.com", ["berg-siden"]);
const BO = () => subscriber("b1", "Bo", "bo@example.com", ["dahl-siden"]);

Deno.test("there is one issue a month, however many ask for it at once", async () => {
  const store = await memoryStore(PEOPLE, GROUPS, [ANNA(), BO()]);
  const results = await Promise.all(
    ["Kari", "Halvor", "Odd"].map((actor) => createIssue(store, JUNE, actor)),
  );
  assertEquals(results.filter((result) => result.created).length, 1);
  assertEquals((await store.listNewsletterIssues()).map((issue) => issue.id), ["2026-06"]);
  assertEquals((await store.listAudit()).length, 1);

  // Asking again never replaces what somebody has edited.
  await updateIssue(store, "2026-06", { subject: "Vår egen", intro: "Hei" }, "Kari");
  const again = await createIssue(store, JUNE, "Odd", fixedIntro);
  assertEquals([again.created, again.issue.subject], [false, "Vår egen"]);
});

Deno.test("only subscribers with something on their list get it", async () => {
  const store = await memoryStore(PEOPLE, GROUPS, [
    ANNA(),
    BO(),
    member("c1", "Not signed up", { email: "c@example.com", emailVerifiedAt: "2026-01-01" }),
    { ...subscriber("d1", "Unconfirmed", "d@example.com", ALL), emailVerifiedAt: undefined },
    { ...subscriber("e1", "Gone", "e@example.com", ALL), expiredAt: "2026-01-02" },
  ]);
  const names = async (month: { year: number; month: number }) =>
    issueReaders(await store.listViewers(), await loadFamily(store), month, "everyone")
      .map((reader) => reader.name);
  assertEquals(await names(JUNE), ["Anna Berg", "Bo"]);
  assertEquals(await names({ year: 2026, month: 7 }), ["Anna Berg"]); // only Per, in berg-siden
  assertEquals(await names({ year: 2026, month: 9 }), []);
});

Deno.test("everyone gets the same text, a hello by name, and their own list", async () => {
  const store = await memoryStore(PEOPLE, GROUPS, [ANNA(), BO()]);
  await createIssue(store, JUNE, "Admin", fixedIntro);
  const sender = new FakeEmailSender();
  const sent = await sendIssue(store, "2026-06", "Admin", sender);
  assertEquals([sent.status, sent.recipientCount, sent.sentBy], ["sent", 2, "Admin"]);

  const [anna, bo] = [sender.to("anna"), sender.to("bo")];
  assert(anna.text!.startsWith("Hei Anna,\n\nSkreddersydd tekst.\n\n## Bursdager i juni 2026"));
  assert(bo.text!.startsWith("Hei Bo,\n\nSkreddersydd tekst.\n\n## Bursdager i juni 2026"));
  for (const part of [anna.text!, anna.html!]) {
    assert(part.includes("Kari") && !part.includes("Astrid") && !part.includes("Ola"));
  }
  for (const part of [bo.text!, bo.html!]) {
    assert(part.includes("Astrid") && !part.includes("Kari") && !part.includes("Bestemor"));
  }
  assertStringIncludes(anna.text!, "Ha en fin måned!");
  assert(!anna.html!.includes("supersecret"), "notes stay out of the newsletter");

  assertStringIncludes(anna.html!, "FAMILIEKALENDEREN");
  assertStringIncludes(anna.html!, "Lysere kvelder i vente"); // the model's title, tidied
  assertStringIncludes(anna.html!, "Utgave #6 · juni 2026");
  assertStringIncludes(anna.html!, "Meld deg av</a>");
  assert(!anna.html!.includes('class="anchor"'), "no heading anchors in mail");
  assert(!anna.html!.includes("{{"), "all placeholders are filled");
});

Deno.test("a couple sharing an address each get their own", async () => {
  const store = await memoryStore(PEOPLE, GROUPS, [
    ANNA(),
    { ...BO(), email: "anna@example.com" },
  ]);
  await createIssue(store, JUNE, "Admin");
  const sender = new FakeEmailSender();
  assertEquals((await sendIssue(store, "2026-06", "Admin", sender)).recipientCount, 2);
  assertEquals(sender.messages.map((message) => message.to), [
    "anna@example.com",
    "anna@example.com",
  ]);
  assertEquals(sender.messages.map((message) => message.text!.split("\n")[0]), [
    "Hei Anna,",
    "Hei Bo,",
  ]);
  assert(sender.messages[0].idempotencyKey !== sender.messages[1].idempotencyKey);
});

Deno.test("mail follows the reader's language; the shared text stays as written", async () => {
  const store = await memoryStore(PEOPLE, GROUPS, [ANNA(), { ...BO(), locale: "en" }]);
  await createIssue(store, JUNE, "Admin");
  await updateIssue(store, "2026-06", {
    subject: "Sommer!",
    title: "Jordbærtid",
    intro: "En hilsen til alle.",
  }, "Admin");
  const sender = new FakeEmailSender();
  await sendIssue(store, "2026-06", "Admin", sender);
  assertEquals(sender.to("anna").subject, "Sommer!");
  assertStringIncludes(sender.to("anna").html!, "Jordbærtid");
  const bo = sender.to("bo");
  assertEquals(bo.subject, "Family calendar: birthdays in June 2026");
  assert(bo.text!.startsWith("Hi Bo,\n\nEn hilsen til alle.\n\n## Birthdays in June 2026"));
  assertStringIncludes(bo.html!, '<html dir="ltr" lang="en">');
  assertStringIncludes(bo.html!, "Unsubscribe</a>");
  assert(!bo.html!.includes("Jordbærtid"));
});

Deno.test("what an admin writes in the title cannot break the mail", async () => {
  const store = await memoryStore(PEOPLE, GROUPS, [ANNA()]);
  await createIssue(store, JUNE, "Admin");
  const issue = await updateIssue(store, "2026-06", {
    subject: "S",
    title: "Kaker & <b>lys</b>",
    intro: "",
  }, "Admin");
  const html = renderPreview(issue, ANNA(), await loadFamily(store));
  assertStringIncludes(html, "Kaker &amp; &lt;b&gt;lys&lt;/b&gt;");
});

// --- What the shared text may hold ---

/** Halvor's own list, seen by nobody else, and one that Kari shares. */
const LISTS: GroupInfo[] = [
  ...GROUPS,
  { key: "list-h", label: "Halvors folk", color: "slate", kind: "personal", ownerId: "h" },
  {
    key: "list-k",
    label: "Karis folk",
    color: "slate",
    kind: "personal",
    ownerId: "k",
    listed: true,
  },
];
const FRIENDS: Person[] = [
  { ...PEOPLE[0], id: "hemmelig", name: "Hemmelig Venn", affiliation: "list-h", notes: "" },
  { ...PEOPLE[0], id: "delt", name: "Delt Venn", affiliation: "list-k", notes: "" },
];

Deno.test("the intro writer is told the month and nothing about the family", async () => {
  const everyone = [...PEOPLE, ...FRIENDS, ...REMEMBERED];
  const store = await memoryStore(everyone, LISTS, [ANNA()], [], EVENTS);
  const prompts: string[] = [];
  const spy: IntroWriter = {
    // deno-lint-ignore require-await
    async write(prompt) {
      prompts.push(prompt);
      return "Noe";
    },
  };
  await createIssue(store, JUNE, "Admin", spy);
  await rewriteIssue(store, "2026-06", "Admin", spy);
  // Exactly what the month alone gives, so nothing stored can have reached it.
  const [text, title] = [buildPrompt(JUNE), buildTitlePrompt(JUNE)];
  assertEquals(prompts, [text, title, text, title]);
  assertStringIncludes(text, "juni 2026");
  for (const prompt of [text, title]) {
    for (const { name } of everyone) {
      // "Per" and the like are also parts of ordinary words.
      const word = new RegExp(`(?<!\\p{L})${name}(?!\\p{L})`, "u");
      assert(!word.test(prompt), `${name} must not reach the writer`);
    }
    for (const { label, key } of LISTS) assert(!prompt.includes(label) && !prompt.includes(key));
  }
});

Deno.test("nobody from a list, or any branch, ends up in the shared text", async () => {
  const store = await memoryStore([...PEOPLE, ...FRIENDS], LISTS, [ANNA()]);
  const { issue } = await createIssue(store, JUNE, "Halvor");
  assertEquals(issue.intro, defaultIntro(JUNE));
  const stored = JSON.stringify(await store.getNewsletterIssue("2026-06"));
  for (const { name } of [...PEOPLE, ...FRIENDS]) assert(!stored.includes(name));
});

Deno.test("a list reaches its owner, and others only while it is shared and followed", async () => {
  const store = await memoryStore([...PEOPLE, ...FRIENDS], LISTS, [
    subscriber("h", "Halvor", "halvor@example.com", ["berg-siden"]),
    subscriber("k", "Kari", "kari@example.com", ["berg-siden"]),
    subscriber("f", "Følger", "folger@example.com", ["berg-siden", "list-k", "list-h"]),
    { ...ANNA(), follow: "all" },
  ]);
  await createIssue(store, JUNE, "Admin");
  const sender = new FakeEmailSender();
  await sendIssue(store, "2026-06", "Admin", sender);
  const sees = (name: string) =>
    ["Hemmelig Venn", "Delt Venn"].filter((friend) => sender.to(name).text!.includes(friend));
  assertEquals(sees("halvor"), ["Hemmelig Venn"]);
  assertEquals(sees("kari"), ["Delt Venn"]);
  assertEquals(sees("folger"), ["Delt Venn"]);
  assertEquals(sees("anna"), []);
});

Deno.test("an admin is warned about names some reader can't see", () => {
  const halvor = subscriber("h", "Halvor", "halvor@example.com", ALL);
  const readers = [halvor, ANNA(), BO()];
  const family = { groups: LISTS, people: [...PEOPLE, ...FRIENDS], events: [] };
  const warn = (intro: string, admin: Viewer) =>
    unseenNames({ subject: "Juni", intro }, family, readers, admin);
  assertEquals(warn("Vi gleder oss til sommeren.", halvor), []);
  assertEquals(warn("Husk Karis store dag!", halvor), [{ name: "Kari", readers: 1 }]);
  assertEquals(warn("Astrid og Kari", halvor).map((entry) => entry.name), ["Kari", "Astrid"]);
  // The owner hears about their own list. Another admin must not learn who is on it.
  assertEquals(warn("Hemmelig", halvor), [{ name: "Hemmelig Venn", readers: 2 }]);
  assertEquals(warn("Hemmelig", ANNA()), []);
});

// --- Editing ---

Deno.test("edits are kept until the model rewrites the text", async () => {
  const store = await memoryStore(PEOPLE, GROUPS, [ANNA()]);
  await createIssue(store, JUNE, "Admin");
  const edited = await updateIssue(store, "2026-06", {
    subject: " Sommerhilsen ",
    title: "  Egen tittel ",
    intro: "Hei alle sammen!\n",
  }, "Admin");
  assertEquals([edited.subject, edited.title, edited.intro], [
    "Sommerhilsen",
    "Egen tittel",
    "Hei alle sammen!",
  ]);
  const save = (input: { subject: string; intro: string }) =>
    updateIssue(store, "2026-06", input, "Admin");
  await assertRejects(() => save({ subject: " ", intro: "x" }));
  await assertRejects(() => save({ subject: "x".repeat(201), intro: "x" }));
  await assertRejects(() => save({ subject: "x", intro: "x".repeat(6001) }));
  assertEquals((await save({ subject: "x", intro: "y" })).title, undefined);

  const steps: string[] = [];
  const rewritten = await rewriteIssue(
    store,
    "2026-06",
    "Admin",
    fixedIntro,
    (step) => steps.push(step),
  );
  assertEquals(steps, ["written", "titled", "saved"]);
  assertEquals([rewritten.subject, rewritten.title, rewritten.intro], [
    defaultSubject(JUNE),
    "Lysere kvelder i vente",
    "Skreddersydd tekst.",
  ]);
});

Deno.test("without a working model the text is a plain one that can be sent as it is", async () => {
  const failing: IntroWriter = { write: () => Promise.reject(new Error("boom")) };
  const store = await memoryStore(PEOPLE, GROUPS, [ANNA()]);
  const { issue } = await createIssue(store, JUNE, "Admin", failing);
  assertEquals(issue.intro, "Her er dagene det er verdt å huske i juni.");
  assertEquals(issue.title, undefined);
});

Deno.test("a sent issue can't be changed, sent again or deleted; a draft can be deleted", async () => {
  const store = await memoryStore(PEOPLE, GROUPS, [ANNA()]);
  const sender = new FakeEmailSender();
  await createIssue(store, JUNE, "Admin");
  await deleteIssue(store, "2026-06", "Admin");
  await assertRejects(() => deleteIssue(store, "2026-06", "Admin"));

  await createIssue(store, JUNE, "Admin");
  await sendIssue(store, "2026-06", "Admin", sender);
  await assertRejects(() => updateIssue(store, "2026-06", { subject: "x", intro: "y" }, "Admin"));
  await assertRejects(() => rewriteIssue(store, "2026-06", "Admin"));
  await assertRejects(() => sendIssue(store, "2026-06", "Admin", sender));
  await assertRejects(() => deleteIssue(store, "2026-06", "Admin"));
  // Making the month again gives back the sent one, so nobody can be mailed twice.
  const again = await createIssue(store, JUNE, "Admin");
  assertEquals([again.created, again.issue.status], [false, "sent"]);
  assertEquals(sender.messages.length, 1);
});

Deno.test("a test goes to the admin who asks, with their own list", async () => {
  const store = await memoryStore([...PEOPLE, ...FRIENDS], LISTS, [ANNA()]);
  await createIssue(store, JUNE, "Admin");
  const sender = new FakeEmailSender();
  const admin = member("h", "Halvor", { email: "halvor@example.com", isAdmin: true });
  // Until the address is known to be theirs, not even a test goes there.
  await assertRejects(() => sendTestIssue(store, "2026-06", admin, sender));
  admin.emailVerifiedAt = "2026-01-01";
  assertEquals(await sendTestIssue(store, "2026-06", admin, sender), "halvor@example.com");
  assertEquals(sender.messages.map((message) => message.to), ["halvor@example.com"]);
  assertEquals(sender.messages[0].subject, "[Test] Familiekalenderen: bursdager i juni 2026");
  assertStringIncludes(sender.messages[0].text!, "Hemmelig Venn");
  assertEquals(readerDates(admin, await loadFamily(store), JUNE).birthdays.length, 6);
  assertEquals((await store.getNewsletterIssue("2026-06"))?.status, "draft");
});

Deno.test("subscribing uses the profile email, toggles, and audits", async () => {
  const anna = member("a1", "Anna", { email: "anna@example.com" });
  const noEmail = member("n1", "No Email");
  const store = await memoryStore(PEOPLE, GROUPS, [anna, noEmail]);

  // Cannot subscribe without a profile email.
  await assertRejects(() => setNewsletterPreference(store, noEmail));

  const subscribed = await setNewsletterPreference(store, anna);
  assert(subscribed.newsletter);

  // Re-subscribing keeps subscribedAt (it's an update, not a fresh opt-in).
  const updated = await setNewsletterPreference(store, subscribed);
  assertEquals(updated.newsletter?.subscribedAt, subscribed.newsletter?.subscribedAt);

  const cleared = await clearNewsletterPreference(store, updated);
  assertEquals(cleared.newsletter, undefined);
  assertEquals((await store.getViewer("a1"))?.newsletter, undefined);

  const actions = (await store.listAudit()).map((entry) => entry.action);
  assertEquals(actions.includes("newsletter_subscribe"), true);
  assertEquals(actions.includes("newsletter_update"), true);
  assertEquals(actions.includes("newsletter_unsubscribe"), true);
});
