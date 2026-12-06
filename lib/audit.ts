/**
 * What the audit log says about signing in and out. The log itself is one
 * append-only list (`Store.appendAudit`) shared with content edits; these
 * helpers keep the auth entries consistent and let the admin page pick them out.
 */

import type { AuditEntry, Viewer } from "./model.ts";
import type { Store } from "./store.ts";

/** How far back the access views read; auth entries are a minority among content edits. */
export const AUDIT_LOOKBACK = 1000;

/** Coarse device name from a User-Agent, or "" when unrecognized. */
export function deviceLabel(userAgent: string | null): string {
  const ua = userAgent ?? "";
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  if (/Android/.test(ua)) return "Android";
  if (/Macintosh|Mac OS X/.test(ua)) return "Mac";
  if (/Windows/.test(ua)) return "Windows";
  if (/CrOS/.test(ua)) return "Chromebook";
  if (/Linux/.test(ua)) return "Linux";
  return "";
}

/**
 * The `detail` and `device` of an entry about something done on a device,
 * e.g. "Signed in via link (iPhone)". Spread it into the entry.
 */
export function onDevice(
  summary: string,
  userAgent: string | null,
): Pick<AuditEntry, "detail" | "device"> {
  const device = deviceLabel(userAgent);
  return { detail: `${summary} (${device || "unknown device"})`, device };
}

/** Actions about getting, using or losing access, as opposed to editing content. */
const ACCESS_ACTIONS = new Set([
  "accept_invite",
  "expire_viewer",
  "login_complete",
  "login_link",
  "login_passkey",
  "login_request",
  "logout",
  "logout_everywhere",
  "passkey_add",
  "passkey_remove",
]);

export function isAccessEntry(entry: AuditEntry): boolean {
  return ACCESS_ACTIONS.has(entry.action);
}

/** One sign-in as the profile page lists it. */
export interface SignIn {
  at: string;
  method: "email" | "passkey" | "link";
  /** "" when the device wasn't recognized or the entry predates device logging. */
  device: string;
}

const SIGN_IN_METHODS = new Map<string, SignIn["method"]>([
  ["login_complete", "email"],
  ["login_passkey", "passkey"],
  ["login_link", "link"],
]);

/**
 * The latest sign-ins on `viewer`'s current key, newest first. Entries are
 * matched by token, so the list starts over when the key is replaced: it shows
 * which devices have picked up the key that is valid now, which is what
 * "sign out everywhere" would cut off.
 */
export async function recentSignIns(store: Store, viewer: Viewer, limit = 5): Promise<SignIn[]> {
  const out: SignIn[] = [];
  for (const entry of await store.listAudit(AUDIT_LOOKBACK)) {
    const method = SIGN_IN_METHODS.get(entry.action);
    if (!method || entry.targetId !== viewer.token) continue;
    out.push({ at: entry.at, method, device: entry.device ?? "" });
    if (out.length === limit) break;
  }
  return out;
}
