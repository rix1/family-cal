import { HttpError } from "fresh";
import { errorText } from "../lib/error_text.ts";
import { t } from "../lib/i18n.ts";
import { assertEquals, assertStringIncludes } from "./asserts.ts";

Deno.env.set("KV_PATH", ":memory:");
const { app } = await import("../main.ts");

const says = (status: number, error: unknown) => errorText(status, error).message;

Deno.test("the error page takes the blame only when the fault is ours", () => {
  assertEquals(says(500, new Error("boom")), t("error.generic.message"));
  assertEquals(says(503, null), t("error.generic.message"));
  assertEquals(says(400, new HttpError(400, "Velg en gren.")), "Velg en gren.");
  for (const status of [400, 403, 405, 413, 429] as const) {
    assertEquals(says(status, new HttpError(status)), t("validation.generic"));
  }
  assertEquals(says(404, new HttpError(404)), t("error.notFound.message"));
  assertEquals(says(404, new HttpError(404, "Finnes ikke.")), "Finnes ikke.");
  assertEquals(says(410, new HttpError(410, "Utløpt.")), "Utløpt.");
});

Deno.test("an unexpected error is written in the log, and one we meant to show is not", async () => {
  app.get("/broken", () => {
    throw new Error("boom");
  });
  app.get("/refused", () => {
    throw new HttpError(410, "Utløpt.");
  });
  const handler = app.handler();
  const logged: unknown[][] = [];
  const original = console.error;
  console.error = (...args) => logged.push(args);
  try {
    const broken = await handler(new Request("http://localhost/broken?secret=1"));
    assertEquals(broken.status, 500);
    assertStringIncludes(await broken.text(), t("error.generic.title"));
    const refused = await handler(new Request("http://localhost/refused"));
    assertEquals(refused.status, 410);
    await refused.body?.cancel();
  } finally {
    console.error = original;
  }
  assertEquals(logged.map(([, error]) => (error as Error).message), ["boom"]);
});
