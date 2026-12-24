import { canText, normalizePhone, readablePhone } from "../lib/phone.ts";
import { assertEquals } from "./asserts.ts";

Deno.test("normalizePhone: Norwegian numbers however they are written", () => {
  for (
    const text of [
      "91234567",
      "912 34 567",
      " 91 23 45 67 ",
      "+47 912 34 567",
      "0047 91234567",
      "+47 912-34-567",
      "47 912 34 567",
      "912.34.567",
      "912\u00a034\u00a0567",
    ]
  ) assertEquals(normalizePhone(text), "+4791234567", text);
  assertEquals(normalizePhone("22 12 34 56"), "+4722123456");
});

Deno.test("normalizePhone: other countries need their code", () => {
  assertEquals(normalizePhone("+45 20 12 34 56"), "+4520123456");
  assertEquals(normalizePhone("0045 20123456"), "+4520123456");
  assertEquals(normalizePhone("+46 (0)70-123 45 67"), "+46701234567");
  assertEquals(normalizePhone("+46 070 123 45 67"), "+46701234567");
  assertEquals(normalizePhone("+44 (0)20 7946 0958"), "+442079460958");
  assertEquals(normalizePhone("+1 (202) 555-0123"), "+12025550123");
  assertEquals(normalizePhone("+39 06 1234 5678"), "+390612345678", "Italy keeps its zero");
});

Deno.test("normalizePhone: empty is none, and doubtful numbers are refused", () => {
  assertEquals(normalizePhone("  "), null);
  for (
    const text of [
      "9123456",
      "912345678",
      "070-123 45 67",
      "01234567",
      "+47 9123456",
      "+45",
      "+0 1234567",
      "+1234567890123456",
      "91234567 (jobb)",
      "ring meg",
      "91234567;ext=1",
      "+47+91234567",
    ]
  ) assertEquals(normalizePhone(text), undefined, text);
});

Deno.test("readablePhone: grouped for reading, and reads back as the same number", () => {
  const cases: [string, string][] = [
    ["+4791234567", "912 34 567"],
    ["+4722123456", "22 12 34 56"],
    ["+4520123456", "+45 20 12 34 56"],
    ["+46701234567", "+46 701 234 567"],
    ["+12025550123", "+1 202 555 0123"],
    ["+35840123456", "+358 401 234 56"],
    ["+390612345678", "+39 061 234 5678"],
  ];
  for (const [phone, text] of cases) {
    assertEquals(readablePhone(phone), text);
    assertEquals(normalizePhone(text), phone);
  }
});

Deno.test("canText: not for Norwegian landlines", () => {
  assertEquals(["+4791234567", "+4741234567", "+4520123456"].map(canText), [true, true, true]);
  assertEquals(canText("+4722123456"), false);
});
