import {
  addPerson,
  applyPeople,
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

const [EVERYONE, , ADMIN] = TEST_VIEWERS;

Deno.test("applyPeople performs a full replace with audit", async () => {
  const store = await memoryStore(TEST_PEOPLE, TEST_GROUPS, TEST_VIEWERS);
  const before = (await store.listPeople()).length;
  assert(before > 2);

  const result = await applyPeople(
    store,
    [
      { id: "solveig", name: "Solveig", born: "1992-05-13", affiliation: "no" },
      { name: "New Person", born: "2001-02-03", affiliation: "dk" },
    ],
    ADMIN,
  );
  assertEquals(result.length, 2);

  const audit = await store.listAudit();
  // deletes for everyone removed + create for the new person.
  assert(audit.some((a) => a.action === "create" && a.detail === "New Person"));
  assert(audit.filter((a) => a.action === "delete").length === before - 1);
  assert(audit.every((a) => a.actor === "Family admin"));
});

Deno.test("applyPeople rejects duplicate ids", async () => {
  const store = await memoryStore(TEST_PEOPLE, TEST_GROUPS, TEST_VIEWERS);
  let threw = false;
  try {
    await applyPeople(
      store,
      [
        { id: "solveig", name: "A", affiliation: "no" },
        { id: "solveig", name: "B", affiliation: "no" },
      ],
      ADMIN,
    );
  } catch (e) {
    threw = e instanceof ValidationError;
  }
  assert(threw, "expected ValidationError for duplicate ids");
});

Deno.test("addPerson creates one person, assigns an id, and audits a create", async () => {
  const store = await memoryStore(TEST_PEOPLE, TEST_GROUPS, TEST_VIEWERS);
  const before = (await store.listPeople()).length;

  const created = await addPerson(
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
  const added = await addPerson(store, { id: "solveig", name: "Åse", affiliation: "no" }, EVERYONE);
  assert(/^aase-[0-9a-f]{8}$/.test(added.id), added.id);
  assertEquals((await store.getPerson("solveig"))?.name, "Solveig");

  const [replaced] = await applyPeople(
    store,
    [{ id: "my-own-id", name: "Odd", affiliation: "no" }],
    ADMIN,
  );
  assert(/^odd-[0-9a-f]{8}$/.test(replaced.id), replaced.id);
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
  const updated = await updatePerson(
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
