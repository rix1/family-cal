import { t } from "@/lib/i18n.ts";

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

/** The answer when an API call needs a signed-in member and there is none. */
export function signedOutJson(): Response {
  return json({ error: t("error.signedOut") }, 401);
}
