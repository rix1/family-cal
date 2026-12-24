/**
 * The link at the end of every mail a member has signed up for. It works
 * without signing in, so it can do this one thing only: stop that kind of mail
 * for that member. Mail programs that show their own unsubscribe button use the
 * same link (RFC 8058).
 */

import type { Flag } from "./flags.ts";
import { type Viewer, viewerIsActive } from "./model.ts";
import { clearNewsletterPreference, mailBaseUrl } from "./newsletter.ts";
import { setReminders } from "./reminders.ts";
import { linkIsValid, type LinkPurpose, linkSecretProblem, signLink } from "./signed_links.ts";
import type { Store } from "./store.ts";

interface Subscription {
  purpose: LinkPurpose;
  path: string;
  stop: (store: Store, viewer: Viewer) => Promise<unknown>;
}

const SUBSCRIPTIONS: Record<Flag, Subscription> = {
  newsletter: {
    purpose: "newsletter-unsubscribe",
    path: "/newsletter/unsubscribe",
    stop: (store, viewer) => clearNewsletterPreference(store, viewer),
  },
  reminders: {
    purpose: "reminders-unsubscribe",
    path: "/reminders/unsubscribe",
    stop: (store, viewer) => setReminders(store, viewer, false),
  },
};

/** Why no mail with a working link can be made, for an admin to read; null when it can. */
export function unsubscribeLinkProblem(): string | null {
  return linkSecretProblem() ??
    (mailBaseUrl() ? null : "BASE_URL is not set, so links in the mail would lead nowhere.");
}

export async function unsubscribeUrl(from: Flag, viewer: Viewer): Promise<string> {
  const { purpose, path } = SUBSCRIPTIONS[from];
  const query = new URLSearchParams({ m: viewer.id, s: await signLink(purpose, viewer.id) });
  return `${mailBaseUrl()}${path}?${query}`;
}

/** What makes a mail program show its own unsubscribe button. */
export function unsubscribeHeaders(url: string): Record<string, string> {
  return {
    "List-Unsubscribe": `<${url}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}

/** The id of the member a link was made for, or null when this server did not make it. */
export async function memberIdFromLink(from: Flag, url: URL): Promise<string | null> {
  const id = url.searchParams.get("m") ?? "";
  const signature = url.searchParams.get("s") ?? "";
  if (!id || !signature) return null;
  const problem = linkSecretProblem();
  if (problem) {
    console.error(`[${from}] cannot check an unsubscribe link: ${problem}`);
    return null;
  }
  return await linkIsValid(SUBSCRIPTIONS[from].purpose, id, signature) ? id : null;
}

/** Safe to repeat, and for a member who has left: either way they get no more. */
export async function unsubscribeMember(from: Flag, store: Store, id: string): Promise<void> {
  const viewer = await store.getViewer(id);
  if (viewer && viewerIsActive(viewer)) await SUBSCRIPTIONS[from].stop(store, viewer);
}
