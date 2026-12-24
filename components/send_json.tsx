import { SignedOutNotice } from "@/components/SignedOutNotice.tsx";
import { t } from "@/lib/i18n.ts";
import type { ComponentChildren } from "preact";

/** What the server answered, or what to tell the reader when it went wrong. */
export type Sent<T> = { answer: T } | { answer?: undefined; error: ComponentChildren };

/**
 * Send a change from the page to one of the member APIs. For someone who has
 * been signed out, `error` has the way back in, so show it as it is. Say
 * `nothingTyped` when the page has nothing they would lose by leaving it.
 */
export async function sendJson<T>(
  url: string,
  method: string,
  body: unknown,
  { nothingTyped }: { nothingTyped?: boolean } = {},
): Promise<Sent<T>> {
  try {
    const response = await fetch(url, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (response.status === 401) return { error: <SignedOutNotice nothingTyped={nothingTyped} /> };
    const answer = await response.json();
    if (response.ok) return { answer };
    // A 400 says in words what to correct; other statuses carry technical text.
    return {
      error: response.status === 400 && answer.error
        ? answer.error
        : t("common.error.saveFailed", { status: response.status }),
    };
  } catch {
    return { error: t("common.error.network") };
  }
}
