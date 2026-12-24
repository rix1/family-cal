import { familyOf, kinship } from "@/lib/calendar/family.ts";
import type { ViewPerson } from "@/lib/view_data.ts";
import { assertEquals } from "./asserts.ts";

function person(
  id: string,
  parents: string[] = [],
  partners: string[] = [],
  date = "",
): ViewPerson {
  return {
    id,
    name: id,
    date,
    type: "birthday",
    affiliation: "no",
    notes: "",
    died: "",
    parents,
    partners,
  };
}

// Astrid and Odd have Kari and Tor. Kari and Halvor have Emil and Liv; Tor and
// Åse have Nils. Liv has Pia, and Pia has Una. Gerd is Halvor's mother.
const PEOPLE = [
  person("olga"),
  person("astrid", ["olga"], ["odd"]),
  person("odd", [], ["astrid"]),
  person("kari", ["astrid", "odd"], ["halvor"], "1960-04-01"),
  person("tor", ["astrid", "odd"], ["ase"], "03-30"),
  person("gerd"),
  person("halvor", ["gerd"], ["kari"]),
  person("ase", [], ["tor"]),
  person("emil", ["kari", "halvor"], [], "1990-01-01"),
  person("liv", ["kari", "halvor"], ["per"], "1985-01-01"),
  person("per", [], ["liv"]),
  person("nils", ["tor", "ase"]),
  person("pia", ["liv"]),
  person("una", ["pia"]),
  person("vera", ["una"]),
];

const kin = (me: string, them: string, people = PEOPLE) => kinship(me, them, people);

Deno.test("familyOf: parents, partner, siblings and children, oldest first", () => {
  const ids = (list: ViewPerson[]) => list.map((one) => one.id);
  const family = familyOf("kari", PEOPLE);
  assertEquals(ids(family.parents), ["astrid", "odd"]);
  assertEquals(ids(family.partners), ["halvor"]);
  assertEquals(ids(family.siblings), ["tor"]);
  assertEquals(ids(family.children), ["liv", "emil"]);
  // Sharing one parent is enough.
  const half = [...PEOPLE, person("lise", ["halvor"], [], "2001-01-01")];
  assertEquals(ids(familyOf("lise", half).siblings), ["liv", "emil"]);
  assertEquals(ids(familyOf("astrid", PEOPLE).siblings), []);
});

Deno.test("kinship: blood relatives, both ways", () => {
  assertEquals(kin("emil", "emil"), "self");
  assertEquals([kin("emil", "kari"), kin("kari", "emil")], ["parent", "child"]);
  assertEquals([kin("emil", "odd"), kin("odd", "emil")], ["grandparent", "grandchild"]);
  assertEquals([kin("emil", "olga"), kin("olga", "emil")], ["greatGrandparent", "greatGrandchild"]);
  assertEquals([kin("emil", "liv"), kin("liv", "emil")], ["sibling", "sibling"]);
  assertEquals([kin("emil", "tor"), kin("tor", "emil")], ["auntUncle", "nieceNephew"]);
  assertEquals([kin("emil", "nils"), kin("nils", "emil")], ["cousin", "cousin"]);
  // Further out there is no plain word everyone agrees on.
  assertEquals([kin("nils", "pia"), kin("vera", "olga")], ["relative", "relative"]);
});

Deno.test("kinship: partner and in-laws", () => {
  assertEquals([kin("kari", "halvor"), kin("halvor", "kari")], ["partner", "partner"]);
  assertEquals([kin("kari", "gerd"), kin("gerd", "kari")], ["parentInLaw", "childInLaw"]);
  assertEquals([kin("halvor", "tor"), kin("tor", "halvor")], ["siblingInLaw", "siblingInLaw"]);
});

Deno.test("kinship: says nothing when it isn't clear", () => {
  assertEquals(kin("emil", "ase"), null, "an aunt's partner");
  assertEquals(kin("halvor", "ase"), null, "both married in");
  assertEquals(kin("gerd", "odd"), null, "the parents of a couple");
  assertEquals(kin("emil", "nobody"), null);
  // A parent's new partner is only a parent once someone says so.
  assertEquals(kin("nils", "bo", [...PEOPLE, person("bo", [], ["tor"])]), null);
  assertEquals(kin("a", "b", [person("a", ["b"], ["b"]), person("b", [], ["a"])]), null);
});

Deno.test("kinship: related in two ways that differ is just «i slekt»", () => {
  // B is A's aunt through one grandparent and A's niece through the other line.
  const people = [
    person("x"),
    person("y"),
    person("p", ["x"]),
    person("a", ["p", "y"]),
    person("q", ["y"]),
    person("b", ["x", "q"]),
  ];
  assertEquals(kin("a", "b", people), "relative");
});

Deno.test("kinship: a missing link gives no answer, and old loops don't hang", () => {
  const without = PEOPLE.filter((one) => one.id !== "kari");
  assertEquals(kin("emil", "astrid", without), null);
  assertEquals(kin("a", "c", [person("a", ["b"]), person("b", ["a"]), person("c")]), null);
});
