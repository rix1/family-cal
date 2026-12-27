import { nextSort, type PeopleSort, sortPeople } from "@/lib/calendar/people_sort.ts";
import type { ViewPerson } from "@/lib/view_data.ts";
import { assertEquals } from "./asserts.ts";

function person(name: string, date: string): ViewPerson {
  return { id: name, name, date, type: "birthday", affiliation: "no", notes: "", died: "" };
}

const people = [
  person("Åse", "1950-12-24"),
  person("Kari", "1980-04-02"),
  person("Emil", "2015-04-02"),
  person("Odd", ""),
  person("Berit", "01-15"),
];

const order = (by: PeopleSort["by"], reversed = false) =>
  sortPeople(people, { by, reversed }).map(({ name }) => name);

Deno.test("sortPeople: by name, A to Å and back", () => {
  assertEquals(order("name"), ["Berit", "Emil", "Kari", "Odd", "Åse"]);
  assertEquals(order("name", true), ["Åse", "Odd", "Kari", "Emil", "Berit"]);
});

Deno.test("sortPeople: by day of the year, with unknown birthdays last either way", () => {
  assertEquals(order("date"), ["Berit", "Emil", "Kari", "Åse", "Odd"]);
  assertEquals(order("date", true), ["Åse", "Emil", "Kari", "Berit", "Odd"]);
});

Deno.test("sortPeople: by age, with unknown birth years last either way", () => {
  assertEquals(order("age"), ["Emil", "Kari", "Åse", "Berit", "Odd"]);
  assertEquals(order("age", true), ["Åse", "Kari", "Emil", "Berit", "Odd"]);
});

Deno.test("nextSort turns the same order around, and starts a new one the usual way", () => {
  const reversed = nextSort({ by: "name", reversed: false }, "name");
  assertEquals(reversed, { by: "name", reversed: true });
  assertEquals(nextSort(reversed, "name"), { by: "name", reversed: false });
  assertEquals(nextSort(reversed, "age"), { by: "age", reversed: false });
});
