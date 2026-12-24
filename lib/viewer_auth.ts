/**
 * Sessions: which member a request comes from. Each device holds a random
 * token in one cookie; the database holds its hash and whose it is. Signing in,
 * whichever way, ends in `startSession`.
 */

import { deviceLabel, onDevice } from "./audit.ts";
import {
  clearCookie,
  cookieValue,
  OLD_ADMIN_COOKIE,
  SESSION_COOKIE,
  SESSION_MAX_AGE_S,
  sessionCookie,
} from "./auth_cookies.ts";
import { publicOrigin } from "./env.ts";
import { signedOutJson } from "./http.ts";
import { type Session, type SignInMethod, type Viewer, viewerIsActive } from "./model.ts";
import { returnPath, signInUrl } from "./return_path.ts";
import type { Store } from "./store.ts";
import { hashToken, randomToken } from "./tokens.ts";

/** Who just signed in, and the `Set-Cookie` value that keeps this device signed in. */
export interface SignedIn {
  viewer: Viewer;
  cookie: string;
}

/** The number a session or sign-in link must carry to be valid for `viewer`. */
export function signInEpoch(viewer: Viewer): number {
  return viewer.signInEpoch ?? 0;
}

function sessionIsValid(session: Session, viewer: Viewer, now = new Date()): boolean {
  return session.viewerId === viewer.id && session.epoch === signInEpoch(viewer) &&
    viewerIsActive(viewer) && new Date(session.expiresAt) > now;
}

async function requestSession(
  request: Request,
  store: Store,
): Promise<{ session: Session; viewer: Viewer } | null> {
  const token = cookieValue(request, SESSION_COOKIE);
  if (!token) return null;
  const session = await store.getSession(await hashToken(token));
  const viewer = session && await store.getViewer(session.viewerId);
  return viewer && sessionIsValid(session, viewer) ? { session, viewer } : null;
}

/**
 * The signed-in member, or null. A session that has run out or been cut off
 * means signed out, never an error, so its holder can always sign in again.
 */
export async function sessionViewer(request: Request, store: Store): Promise<Viewer | null> {
  return (await requestSession(request, store))?.viewer ?? null;
}

/** The checked `next` of a request's address: where to go once signed in, if anywhere special. */
export function nextPath(ctx: { url: URL }): string | null {
  return returnPath(ctx.url.searchParams.get("next"), publicOrigin(ctx.url));
}

/**
 * The answer when a page needs a signed-in member and there is none: sign in,
 * then come back. A script asking gets a plain 401 instead, since it would take
 * the sign-in page for its answer.
 */
export function signInFirst(ctx: { req: Request; url: URL }): Response {
  const { req, url } = ctx;
  if (req.method !== "GET" && !req.headers.get("accept")?.includes("text/html")) {
    return signedOutJson();
  }
  // A form can't be sent again from here, but its page can be opened again.
  const wanted = req.method === "GET" ? url.pathname + url.search : url.pathname;
  const location = signInUrl(returnPath(wanted, publicOrigin(url)));
  return new Response(null, { status: 303, headers: { location } });
}

function expiry(now: Date): string {
  return new Date(now.getTime() + SESSION_MAX_AGE_S * 1000).toISOString();
}

async function createSession(
  store: Store,
  viewer: Viewer,
  method: SignInMethod,
  device: string,
  now = new Date(),
): Promise<string> {
  const token = randomToken();
  const at = now.toISOString();
  await store.upsertSession({
    id: await hashToken(token),
    viewerId: viewer.id,
    epoch: signInEpoch(viewer),
    method,
    device,
    createdAt: at,
    lastSeenAt: at,
    expiresAt: expiry(now),
  });
  return sessionCookie(token);
}

/** How the audit log records each way in. Joining has its own entry (lib/members.ts). */
const SIGN_IN_AUDIT: Record<SignInMethod, { action: string; summary: string } | null> = {
  email: { action: "login_complete", summary: "Signed in via link" },
  link: { action: "login_link", summary: "Signed in with their personal link" },
  passkey: { action: "login_passkey", summary: "Signed in with a passkey" },
  invite: null,
};

/**
 * Sign `viewer` in on the device `request` comes from, ending whatever session
 * it had. The caller has established who they are.
 */
export async function startSession(
  store: Store,
  viewer: Viewer,
  method: SignInMethod,
  request: Request,
): Promise<SignedIn> {
  await endSession(store, request);
  const userAgent = request.headers.get("user-agent");
  const cookie = await createSession(store, viewer, method, deviceLabel(userAgent));
  const audit = SIGN_IN_AUDIT[method];
  if (audit) {
    await store.appendAudit({
      at: new Date().toISOString(),
      actor: viewer.name,
      action: audit.action,
      targetId: viewer.id,
      ...onDevice(audit.summary, userAgent),
    });
  }
  return { viewer, cookie };
}

/** Forget this device's session, if it has one. Other devices stay signed in. */
async function endSession(store: Store, request: Request): Promise<Viewer | null> {
  const current = await requestSession(request, store);
  if (!current) return null;
  // A carried-over session is not this device's alone; dropping the cookie is enough.
  if (!current.session.carriedOver) await store.deleteSession(current.session.id);
  return current.viewer;
}

/** `Set-Cookie` values that leave a device with no session. */
export function signedOutCookies(): string[] {
  return [clearCookie(SESSION_COOKIE), clearCookie(OLD_ADMIN_COOKIE)];
}

/** Sign this one device out. Returns the `Set-Cookie` values to answer with. */
export async function signOut(store: Store, request: Request): Promise<string[]> {
  const viewer = await endSession(store, request);
  if (viewer) {
    await store.appendAudit({
      at: new Date().toISOString(),
      actor: viewer.name,
      action: "logout",
      targetId: viewer.id,
      ...onDevice("Signed out", request.headers.get("user-agent")),
    });
  }
  return signedOutCookies();
}

/** The devices a member is signed in on, latest sign-in first. */
export async function sessionsOf(
  store: Store,
  viewer: Viewer,
  now = new Date(),
): Promise<Session[]> {
  return (await store.listSessions())
    .filter((session) => sessionIsValid(session, viewer, now) && !session.carriedOver)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Noting a visit once a day is plenty for a session that lasts months. */
const VISIT_INTERVAL_MS = 24 * 60 * 60_000;

/**
 * Count a page view as a visit: the session's lifetime starts over, so only a
 * device that stays away is signed out. A device still using a carried-over
 * session gets its own. Does nothing for responses that aren't pages, or that
 * set the cookie themselves (signing in or out).
 */
export async function keepSession(
  request: Request,
  response: Response,
  store: Store,
  now = new Date(),
): Promise<void> {
  const isPage = response.status === 200 &&
    (response.headers.get("content-type") ?? "").startsWith("text/html");
  if (!isPage) return;
  if (cookieValue(request, OLD_ADMIN_COOKIE) !== null) {
    response.headers.append("set-cookie", clearCookie(OLD_ADMIN_COOKIE));
  }
  const alreadySet = response.headers.getSetCookie()
    .some((cookie) => cookie.startsWith(`${SESSION_COOKIE}=`));
  if (alreadySet) return;

  const current = await requestSession(request, store);
  if (!current) return;
  const { session, viewer } = current;
  if (session.carriedOver) {
    const device = deviceLabel(request.headers.get("user-agent"));
    const cookie = await createSession(store, viewer, session.method, device, now);
    response.headers.append("set-cookie", cookie);
    return;
  }
  if (now.getTime() - new Date(session.lastSeenAt).getTime() >= VISIT_INTERVAL_MS) {
    await store.updateSession(session.id, (current) => ({
      ...current,
      lastSeenAt: now.toISOString(),
      expiresAt: expiry(now),
    }));
  }
  response.headers.append(
    "set-cookie",
    sessionCookie(cookieValue(request, SESSION_COOKIE)!),
  );
}
