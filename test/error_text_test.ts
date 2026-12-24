import { HttpError } from "fresh";
import { errorText } from "../lib/error_text.ts";
import { t } from "../lib/i18n.ts";
import { assertEquals } from "./asserts.ts";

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
