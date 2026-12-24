/**
 * What the audit log says about signing in and out. The log itself is one
 * append-only list (`Store.appendAudit`) shared with content edits; these
 * helpers keep the auth entries consistent and let the admin page pick them out.
 */

import type { AuditEntry } from "./model.ts";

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

/**
 * An entry as someone without access to the groups in `hidden` may read it. What
 * happened inside those, or moved in or out of them, is on record, but not whom
 * it was about. A relation is inside when either of the two is.
 */
export function readableEntry(entry: AuditEntry, hidden: Set<string>): AuditEntry {
  const inside = [entry.groups, entry.relativeGroups]
    .some((groups) => groups?.some((key) => hidden.has(key)));
  return inside ? { ...entry, targetId: undefined, detail: "In their own list" } : entry;
}

/** Actions about getting, using or losing access, as opposed to editing content. */
const ACCESS_ACTIONS = new Set([
  "accept_invite",
  "create_viewer",
  "expire_viewer",
  "restore_viewer",
  "update_viewer",
  "viewer_role",
  "feed_replace",
  "login_complete",
  "login_link",
  "login_passkey",
  "login_request",
  "personal_link",
  "verify_email",
  "verify_request",
  "logout",
  "logout_everywhere",
  "passkey_add",
  "passkey_remove",
]);

export function isAccessEntry(entry: AuditEntry): boolean {
  return ACCESS_ACTIONS.has(entry.action);
}
