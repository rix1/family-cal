import { returnPath, signInUrl, withNext } from "../lib/return_path.ts";
import { assertEquals } from "./asserts.ts";

const SITE = "https://fam.example";

Deno.test("returnPath keeps a path on our own site, with its query", () => {
  for (
    const path of [
      "/calendar/",
      "/calendar/print?year=2027&remembrances=1",
      "/admin/viewers/?q=k%C3%A5re",
      "/profile/?saved=groups",
    ]
  ) {
    assertEquals(returnPath(path, SITE), path);
  }
  assertEquals(returnPath("/calendar/#day", SITE), "/calendar/");
  assertEquals(returnPath("/recall/", `${SITE}/`), "/recall/");
});

Deno.test("returnPath rejects everything that isn't plainly a path here", () => {
  for (
    const value of [
      null,
      undefined,
      7,
      "",
      "calendar/",
      "?next=/",
      "https://other.example/",
      "https://fam.example/calendar/",
      "//other.example",
      "///other.example",
      "/\\other.example",
      "/\\/other.example",
      "\\/other.example",
      "/\t/other.example",
      "/\n/other.example",
      " //other.example",
      "/.//other.example",
      "/calendar/..//other.example",
      "/%2Fother.example",
      "/%2f%2fother.example",
      "/%5Cother.example",
      "%2F%2Fother.example",
      "https:other.example",
      "javascript:alert(1)",
      "data:text/html,hi",
      `/${"a".repeat(600)}`,
    ]
  ) {
    assertEquals(returnPath(value, SITE), null, `accepted ${JSON.stringify(value)}`);
  }
});

Deno.test("the address is encoded once, and left out when it is the calendar", () => {
  assertEquals(signInUrl("/calendar/"), "/login");
  assertEquals(signInUrl(null), "/login");
  const url = new URL(signInUrl("/calendar/print?year=2027&remembrances=1"), SITE);
  assertEquals(url.searchParams.get("next"), "/calendar/print?year=2027&remembrances=1");
  assertEquals(withNext("/login/passkey", "/recall/"), "/login/passkey?next=%2Frecall%2F");
});
