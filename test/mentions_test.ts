import { activeMention, insertMention, readableNotes } from "../lib/mentions.ts";
import { assertEquals } from "./asserts.ts";

Deno.test("activeMention finds a handle being typed at the cursor", () => {
  assertEquals(activeMention("Son of @te", 10), { query: "te", start: 7, end: 10 });
  assertEquals(activeMention("@aase", 5), { query: "aase", start: 0, end: 5 });
  assertEquals(activeMention("email@example.com", 17), null);
});

Deno.test("insertMention replaces the active query and preserves remaining text", () => {
  assertEquals(
    insertMention("Son of @te today", { query: "te", start: 7, end: 10 }, "viggo"),
    { text: "Son of @viggo today", cursor: 14 },
  );
});

Deno.test("notes read with names for ids, and addresses stay addresses", () => {
  const names = new Map([["emil", "Emil"], ["ase-berg-1a2b3c4d", "Åse Berg"]]);
  const read = (notes: string) => readableNotes(notes, (id) => names.get(id), "Ukjent");
  assertEquals(
    read("Sønn av @ase-berg-1a2b3c4d, bror til @Emil."),
    "Sønn av Åse Berg, bror til Emil.",
  );
  assertEquals(read("(@emil)"), "(Emil)");
  assertEquals(read("kari@example.com"), "kari@example.com");
  assertEquals(read("Bor hos @halvor-moen-5e6f7a8b"), "Bor hos Ukjent");
  assertEquals(read("På nett som @astrid"), "På nett som @astrid");
  assertEquals(read(""), "");
});
