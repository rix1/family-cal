import {
  addPerson,
  normalizePerson,
  updatePerson,
  ValidationError,
  validationMessage,
} from "../lib/people.ts";
import { osloToday } from "../lib/dates.ts";
import { assert, assertEquals } from "./asserts.ts";
import { memoryStore, TEST_GROUPS, TEST_PEOPLE, TEST_VIEWERS } from "./fixtures.ts";

const groups = new Set(["no", "dk"]);

Deno.test("normalizePerson trims, keeps the affiliation, assigns an id", () => {
  const p = normalizePerson(
    { name: "  Bob ", born: "1990-01-02", affiliation: "no", notes: " hey " },
    groups,
  );
  assertEquals(p.name, "Bob");
  assertEquals(p.born, "1990-01-02");
  assertEquals(p.affiliation, "no");
  assertEquals(p.notes, "hey");
  assert(p.id.startsWith("bob-"));
});

Deno.test("normalizePerson requires a known affiliation", () => {
  let threw = false;
  try {
    normalizePerson({ name: "X", born: "1990-01-02" }, groups);
  } catch (e) {
    threw = e instanceof ValidationError;
  }
  assert(threw, "expected ValidationError for a missing affiliation");

  threw = false;
  try {
    normalizePerson({ name: "X", born: "1990-01-02", affiliation: "bogus" }, groups);
  } catch (e) {
    threw = e instanceof ValidationError;
  }
  assert(threw, "expected ValidationError for an unknown affiliation");
});

/** The translation key a rejected input points the reader to. */
function problemWith(input: Record<string, unknown>): string | undefined {
  try {
    normalizePerson({ name: "Astrid", affiliation: "no", ...input }, groups);
  } catch (error) {
    if (error instanceof ValidationError) return error.key;
    throw error;
  }
  return undefined;
}

Deno.test("normalizePerson accepts empty dates and a birthday without a year", () => {
  assertEquals(normalizePerson({ name: "B", born: "", affiliation: "no" }, groups).born, null);
  assertEquals(normalizePerson({ name: "C", affiliation: "no" }, groups).born, null);
  assertEquals(
    normalizePerson({ name: "A", born: "03-30", affiliation: "no" }, groups).born,
    "03-30",
  );
  assertEquals(problemWith({ born: "02-29" }), undefined);
});

Deno.test("normalizePerson only accepts days on the calendar, in a sensible order", () => {
  assertEquals(problemWith({ born: "1950-31-12" }), "validation.date.unreal");
  assertEquals(problemWith({ born: "2023-02-31" }), "validation.date.unreal");
  assertEquals(problemWith({ born: "2023-02-29" }), "validation.date.unreal");
  assertEquals(problemWith({ born: "02-30" }), "validation.date.unreal");
  assertEquals(problemWith({ born: "0019-05-05" }), "validation.date.yearRange");
  assertEquals(problemWith({ born: "1950-5-1" }), "validation.date.incomplete");
  assertEquals(problemWith({ born: 1950 }), "validation.date.incomplete");
  assertEquals(problemWith({ born: `${osloToday().year + 1}-01-01` }), "validation.date.future");
  assertEquals(problemWith({ died: `${osloToday().year + 1}-01-01` }), "validation.date.future");
  assertEquals(problemWith({ died: "01-02" }), "validation.date.yearMissing");
  assertEquals(
    problemWith({ born: "1950-05-01", died: "1949-05-01" }),
    "validation.date.beforeBirth",
  );
  assertEquals(problemWith({ born: "1950-05-01", died: "1950-05-01" }), undefined);
  assertEquals(problemWith({ born: "05-01", died: "1950-01-01" }), undefined);
});

Deno.test("a rejected input is explained in the reader's language", () => {
  const error = new ValidationError("name is required", { key: "validation.nameRequired" });
  assertEquals(validationMessage(error, "nb"), "Skriv et navn.");
  assertEquals(validationMessage(error, "en"), "Enter a name.");
  // Without wording of its own it still never shows the technical message.
  assert(!validationMessage(new ValidationError("raw detail"), "nb").includes("raw detail"));
});

Deno.test("normalizePerson rejects bad dates and empty names", () => {
  let threw = false;
  try {
    normalizePerson({ name: "X", born: "not-a-date", affiliation: "no" }, groups);
  } catch (e) {
    threw = e instanceof ValidationError;
  }
  assert(threw, "expected ValidationError for bad born date");

  threw = false;
  try {
    normalizePerson({ name: "  ", born: "1990-01-01", affiliation: "no" }, groups);
  } catch (e) {
    threw = e instanceof ValidationError;
  }
  assert(threw, "expected ValidationError for empty name");
});

const [EVERYONE] = TEST_VIEWERS;

Deno.test("addPerson creates one person, assigns an id, and audits a create", async () => {
  const store = await memoryStore(TEST_PEOPLE, TEST_GROUPS, TEST_VIEWERS);
  const before = (await store.listPeople()).length;

  const { record: created } = await addPerson(
    store,
    { name: "Fresh Face", born: "2003-04-05", affiliation: "no", notes: "@solveig" },
    EVERYONE,
  );

  assert(created.id.startsWith("fresh-face-"));
  assertEquals(created.affiliation, "no");
  assertEquals((await store.listPeople()).length, before + 1);
  assert(
    (await store.listAudit()).some((a) =>
      a.action === "create" && a.targetId === created.id && a.actor === "Everyone"
    ),
  );
});

Deno.test("new people always get an id made on the server", async () => {
  const store = await memoryStore(TEST_PEOPLE, TEST_GROUPS, TEST_VIEWERS);
  const input = { id: "solveig", name: "Åse", affiliation: "no" };
  const { record: added } = await addPerson(store, input, EVERYONE);
  assert(/^aase-[0-9a-f]{8}$/.test(added.id), added.id);
  assertEquals((await store.getPerson("solveig"))?.name, "Solveig");
});

Deno.test("addPerson rejects an empty name", async () => {
  const store = await memoryStore(TEST_PEOPLE, TEST_GROUPS, TEST_VIEWERS);
  let threw = false;
  try {
    await addPerson(store, { name: "  ", affiliation: "no" }, EVERYONE);
  } catch (e) {
    threw = e instanceof ValidationError;
  }
  assert(threw, "expected ValidationError for an empty name");
});

Deno.test("updatePerson changes one person and audits the editor", async () => {
  const store = await memoryStore(TEST_PEOPLE, TEST_GROUPS, TEST_VIEWERS);
  const before = (await store.listPeople()).length;
  const { record: updated } = await updatePerson(
    store,
    "solveig",
    {
      name: "Solveig Updated",
      born: "1992-05-13",
      died: null,
      affiliation: "dk",
      notes: "Mother of @emil",
    },
    EVERYONE,
  );
  assertEquals(updated.name, "Solveig Updated");
  assertEquals((await store.listPeople()).length, before);
  assertEquals((await store.getPerson("solveig"))?.affiliation, "dk");
  assert((await store.listAudit()).some((entry) => entry.targetId === "solveig"));
});
