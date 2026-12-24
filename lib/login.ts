/**
 * Magic-link cross-device sign-in. A viewer's session is the capability token in
 * their cookie; to bring in another device they request a link by email, and
 * clicking it hands that device the same token. All of a person's devices share
 * one viewer record, so they stay signed in side by side and see the same
 * preferences. Passkey sign-in (lib/passkeys.ts) proves identity differently
 * but ends the same way. `signOutEverywhere` is the way to cut them all off.
 *
 * Requesting a link never reveals whether an email is registered (no token, no
 * send, same caller-facing message) to block enumeration.
 */

import { randomToken } from "./access_links.ts";
import { onDevice } from "./audit.ts";
import type { EmailSender } from "./email.ts";
import { renderTransactionalEmail } from "./email_template.ts";
import { DEFAULT_LOCALE, type Locale, translate } from "./i18n.ts";
import { type LoginToken, loginTokenIsActive, type Viewer, viewerIsActive } from "./model.ts";
import { normalizeEmail } from "./newsletter.ts";
import { ValidationError } from "./people.ts";
import type { Store } from "./store.ts";

const LOGIN_TOKEN_TTL_MS = 30 * 60_000;

/** Lowercased, trimmed profile email, or "" when none. */
export function viewerEmail(viewer: Viewer): string {
  return (viewer.email ?? "").trim().toLowerCase();
}

/** Normalize, returning null on an invalid email rather than throwing. */
function tryNormalize(rawEmail: unknown): string | null {
  try {
    return normalizeEmail(rawEmail);
  } catch {
    return null;
  }
}

/** The active viewer registered with `rawEmail`, or null. */
export async function findViewerByEmail(store: Store, rawEmail: unknown): Promise<Viewer | null> {
  const email = tryNormalize(rawEmail);
  if (!email) return null;
  const match = (await store.listViewers()).find(
    (viewer) => viewerIsActive(viewer) && viewerEmail(viewer) === email,
  );
  return match ?? null;
}

/** Whether an active viewer (other than `exceptToken`) already uses `rawEmail`. */
export async function emailInUse(
  store: Store,
  rawEmail: unknown,
  exceptToken?: string,
): Promise<boolean> {
  const email = tryNormalize(rawEmail);
  if (!email) return false;
  return (await store.listViewers()).some(
    (viewer) =>
      viewer.token !== exceptToken && viewerIsActive(viewer) && viewerEmail(viewer) === email,
  );
}

export interface LoginRequestResult {
  /**
   * Whether a link was actually sent. For tests and audit only — callers MUST
   * show the same neutral message regardless, to avoid leaking who is registered.
   */
  sent: boolean;
}

/**
 * Mint and email a single-use sign-in link for `rawEmail`, if it belongs to an
 * active viewer. Always resolves; `sent` is false for unknown or malformed
 * emails (no token created, no email sent). The email renders in `locale` —
 * the requester's language, since requester and recipient are the same person.
 */
export async function requestLogin(
  store: Store,
  rawEmail: unknown,
  baseUrl: string,
  sender: EmailSender,
  locale: Locale = DEFAULT_LOCALE,
  now = new Date(),
): Promise<LoginRequestResult> {
  const email = tryNormalize(rawEmail);
  if (!email) return { sent: false };
  const viewer = await findViewerByEmail(store, email);
  if (!viewer) return { sent: false };

  const loginToken: LoginToken = {
    token: randomToken(),
    email,
    viewerToken: viewer.token,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + LOGIN_TOKEN_TTL_MS).toISOString(),
  };
  await store.upsertLoginToken(loginToken);

  const link = `${baseUrl.replace(/\/+$/, "")}/auth/login/${loginToken.token}`;
  const rendered = renderTransactionalEmail({
    subject: translate(locale, "email.login.subject"),
    greeting: translate(locale, "email.greeting", {
      name: viewer.name.split(" ")[0] || viewer.name,
    }),
    paragraphs: [translate(locale, "email.login.intro")],
    cta: { label: translate(locale, "email.login.cta"), url: link },
    outro: [translate(locale, "email.login.outro")],
    footnote: translate(locale, "email.login.ignore"),
  }, locale);
  await sender.send({ to: email, ...rendered });
  await store.appendAudit({
    at: now.toISOString(),
    actor: viewer.name,
    action: "login_request",
    targetId: viewer.token,
    detail: `Sign-in link requested for ${email}`,
  });
  return { sent: true };
}

/**
 * Note in the audit log that a device signed in by opening a capability link
 * (`/view/<token>` or the admin link), the way in that involves no email.
 */
export async function recordLinkSignIn(
  store: Store,
  viewer: Viewer,
  userAgent: string | null,
): Promise<void> {
  await store.appendAudit({
    at: new Date().toISOString(),
    actor: viewer.name,
    action: "login_link",
    targetId: viewer.token,
    ...onDevice("Signed in with their access link", userAgent),
  });
}

/** Note in the audit log that one device signed out. */
export async function recordSignOut(
  store: Store,
  viewer: Viewer,
  userAgent: string | null,
): Promise<void> {
  await store.appendAudit({
    at: new Date().toISOString(),
    actor: viewer.name,
    action: "logout",
    targetId: viewer.token,
    ...onDevice("Signed out", userAgent),
  });
}

/**
 * Sign `viewer` out on every device: replace their token with a fresh one that
 * no device holds, and expire the old one along with any other active link for
 * the same email. Identity and preferences carry over, so signing in again by
 * email or passkey picks up where they left off. Throws `ValidationError` for a
 * viewer without an email, who would have no way back in.
 */
export async function signOutEverywhere(
  store: Store,
  viewer: Viewer,
  userAgent: string | null = null,
  now = new Date(),
): Promise<Viewer> {
  const email = viewerEmail(viewer);
  if (!email) throw new ValidationError("a profile email is required to sign out everywhere");
  const replacement: Viewer = { ...viewer, token: randomToken() };
  await store.upsertViewer(replacement);

  const nowIso = now.toISOString();
  for (const other of await store.listViewers()) {
    if (other.token === replacement.token || !viewerIsActive(other)) continue;
    if (viewerEmail(other) === email) {
      await store.updateViewer(
        other.token,
        (current) => viewerIsActive(current) ? { ...current, expiredAt: nowIso } : null,
      );
    }
  }
  await store.appendAudit({
    at: nowIso,
    actor: viewer.name,
    action: "logout_everywhere",
    targetId: replacement.token,
    ...onDevice("Signed out everywhere", userAgent),
  });
  return replacement;
}

/**
 * Redeem a sign-in link: burn the login token and return the viewer it names,
 * so the route can set that viewer's session cookie on this device. Throws
 * `ValidationError` if the link is expired, already used, or the viewer is gone.
 */
export async function completeLogin(
  store: Store,
  loginToken: LoginToken,
  userAgent: string | null = null,
  now = new Date(),
): Promise<Viewer> {
  const target = await store.getViewer(loginToken.viewerToken);
  if (!target || !viewerIsActive(target)) {
    throw new ValidationError("this sign-in link is no longer valid");
  }

  const nowIso = now.toISOString();
  // Claim it in one step: of two devices opening the link at once, one gets in.
  const claimed = await store.updateLoginToken(
    loginToken.token,
    (current) => loginTokenIsActive(current, now) ? { ...current, usedAt: nowIso } : null,
  );
  if (!claimed) throw new ValidationError("this sign-in link is invalid or has expired");
  await store.appendAudit({
    at: nowIso,
    actor: target.name,
    action: "login_complete",
    targetId: target.token,
    ...onDevice("Signed in via link", userAgent),
  });
  return target;
}
