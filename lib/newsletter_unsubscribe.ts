/**
 * The link at the end of every monthly email. It works without signing in, so
 * it can do this one thing only. Mail programs that show their own unsubscribe
 * button use the same link (RFC 8058).
 */

import { type Viewer, viewerIsActive } from "./model.ts";
import { clearNewsletterPreference, mailBaseUrl } from "./newsletter.ts";
import { linkIsValid, linkSecretProblem, signLink } from "./signed_links.ts";
import type { Store } from "./store.ts";

const PURPOSE = "newsletter-unsubscribe";

/** Why no mail with a working link can be made, for an admin to read; null when it can. */
export function unsubscribeLinkProblem(): string | null {
  return linkSecretProblem() ??
    (mailBaseUrl() ? null : "BASE_URL is not set, so links in the mail would lead nowhere.");
}

export async function unsubscribeUrl(viewer: Viewer): Promise<string> {
  const query = new URLSearchParams({ m: viewer.id, s: await signLink(PURPOSE, viewer.id) });
  return `${mailBaseUrl()}/newsletter/unsubscribe?${query}`;
}

/** The id of the member a link was made for, or null when this server did not make it. */
export async function memberIdFromLink(url: URL): Promise<string | null> {
  const id = url.searchParams.get("m") ?? "";
  const signature = url.searchParams.get("s") ?? "";
  if (!id || !signature) return null;
  const problem = linkSecretProblem();
  if (problem) {
    console.error(`[newsletter] cannot check an unsubscribe link: ${problem}`);
    return null;
  }
  return await linkIsValid(PURPOSE, id, signature) ? id : null;
}

/** Safe to repeat, and for a member who has left: either way they get no more. */
export async function unsubscribeMember(store: Store, id: string): Promise<void> {
  const viewer = await store.getViewer(id);
  if (viewer && viewerIsActive(viewer)) await clearNewsletterPreference(store, viewer);
}
