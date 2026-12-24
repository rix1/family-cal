/**
 * Passkey sign-in: a second way to prove who you are, next to the emailed link
 * (lib/login.ts). A signed-in viewer adds a passkey from their profile; after
 * that the login page can sign them in with a fingerprint or face instead of an
 * email round-trip. The WebAuthn protocol itself is SimpleWebAuthn's; this
 * module decides whose passkey it is and what a valid one grants.
 *
 * Passkeys belong to the profile email, not to a viewer token, so they outlive
 * a token that gets replaced (signing out everywhere, or an admin issuing a new
 * link). A passkey sign-in grants what a magic link does: the session of the
 * active viewer with that email. A viewer whose links have all been expired
 * can't get back in with a passkey.
 */

import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { isoBase64URL } from "@simplewebauthn/server/helpers";
import { randomToken } from "./access_links.ts";
import { deviceLabel, onDevice } from "./audit.ts";
import { isDev } from "./env.ts";
import { t } from "./i18n.ts";
import { findViewerByEmail, viewerEmail } from "./login.ts";
import type { Passkey, Viewer } from "./model.ts";
import { ValidationError } from "./people.ts";
import type { Store } from "./store.ts";

/** How long the browser has to finish a ceremony we started. */
const CHALLENGE_TTL_MS = 5 * 60_000;
/** Plenty for one person's devices; stops a session from piling up junk records. */
export const MAX_PASSKEYS = 10;

/** Where WebAuthn ceremonies happen: the public origin and its hostname. */
export interface RelyingParty {
  id: string;
  origin: string;
}

/**
 * BASE_URL wins in production, where the request URL is http:// behind the
 * tunnel. Dev ignores it: `.env` carries the production BASE_URL, and a
 * passkey only works on the origin the browser is actually on.
 */
export function relyingParty(requestUrl: URL): RelyingParty {
  const configured = isDev() ? undefined : Deno.env.get("BASE_URL");
  const origin = new URL(configured ?? requestUrl.origin).origin;
  return { id: new URL(origin).hostname, origin };
}

type Ceremony =
  | { kind: "login" }
  | { kind: "register"; email: string; userHandle: string };

/**
 * Challenges we have issued and not yet seen back. In memory, like the rate
 * limiter: a restart only makes someone tap the button again.
 */
export class ChallengeStore {
  #pending = new Map<string, { ceremony: Ceremony; expiresAt: number }>();

  remember(challenge: string, ceremony: Ceremony, now = Date.now()): void {
    if (this.#pending.size >= 1024) {
      for (const [key, entry] of this.#pending) {
        if (now >= entry.expiresAt) this.#pending.delete(key);
      }
    }
    this.#pending.set(challenge, { ceremony, expiresAt: now + CHALLENGE_TTL_MS });
  }

  /** The ceremony a challenge was issued for, once: a second call returns null. */
  consume(challenge: string, now = Date.now()): Ceremony | null {
    const entry = this.#pending.get(challenge);
    if (!entry) return null;
    this.#pending.delete(challenge);
    return now < entry.expiresAt ? entry.ceremony : null;
  }
}

const pendingChallenges = new ChallengeStore();

/** A viewer's passkeys, oldest first. */
export async function passkeysFor(store: Store, viewer: Viewer): Promise<Passkey[]> {
  const email = viewerEmail(viewer);
  if (!email) return [];
  return (await store.listPasskeys())
    .filter((passkey) => passkey.email === email)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/**
 * Whether to offer this viewer a passkey right after an emailed sign-in: they
 * have none yet and haven't said no. Someone who already has one used the
 * email by choice, and the profile page is where they add more.
 */
export async function passkeyOfferDue(store: Store, viewer: Viewer): Promise<boolean> {
  if (!viewerEmail(viewer) || viewer.passkeyOfferDeclinedAt) return false;
  return (await passkeysFor(store, viewer)).length === 0;
}

/** Remember "not now", so the offer doesn't greet every emailed sign-in. */
export async function declinePasskeyOffer(
  store: Store,
  viewer: Viewer,
  now = new Date(),
): Promise<void> {
  if (viewer.passkeyOfferDeclinedAt) return;
  await store.updateViewer(viewer.token, (current) => ({
    ...current,
    passkeyOfferDeclinedAt: now.toISOString(),
  }));
}

/**
 * Run a SimpleWebAuthn verification on a browser-posted body. Whatever goes
 * wrong in there (a failed check, or junk it can't parse) is the caller's bad
 * input, never a server fault.
 */
async function verified<T extends { verified: boolean }>(verify: () => Promise<T>): Promise<T> {
  let result: T;
  try {
    result = await verify();
  } catch (cause) {
    throw new ValidationError("the passkey response did not verify", { cause });
  }
  if (!result.verified) throw new ValidationError("the passkey response did not verify");
  return result;
}

/** Creation options for `startRegistration()` in the browser. */
export async function registrationOptions(
  store: Store,
  viewer: Viewer,
  rp: RelyingParty,
  challenges = pendingChallenges,
  now = new Date(),
) {
  const email = viewerEmail(viewer);
  if (!email) throw new ValidationError("a profile email is required to add a passkey");
  const existing = await passkeysFor(store, viewer);
  if (existing.length >= MAX_PASSKEYS) throw new ValidationError("too many passkeys");
  const userHandle = existing[0]?.userHandle ?? randomToken();
  const options = await generateRegistrationOptions({
    rpName: t("app.name"),
    rpID: rp.id,
    userID: isoBase64URL.toBuffer(userHandle),
    userName: email,
    userDisplayName: viewer.name,
    timeout: CHALLENGE_TTL_MS,
    attestationType: "none",
    // Discoverable, so sign-in needs no email first.
    authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
    // Lets the browser say "this device already has one" instead of adding a twin.
    excludeCredentials: existing.map(({ id, transports }) => ({ id, transports })),
  });
  challenges.remember(options.challenge, { kind: "register", email, userHandle }, now.getTime());
  return options;
}

/**
 * Store the passkey a signed-in viewer just created. `response` is the JSON
 * body from `startRegistration()`. Throws `ValidationError` when it doesn't
 * verify against a challenge issued to this viewer.
 */
export async function registerPasskey(
  store: Store,
  viewer: Viewer,
  rp: RelyingParty,
  response: unknown,
  userAgent: string | null,
  challenges = pendingChallenges,
  now = new Date(),
): Promise<Passkey> {
  const email = viewerEmail(viewer);
  let userHandle = "";
  const { registrationInfo } = await verified(() =>
    verifyRegistrationResponse({
      response: response as Parameters<typeof verifyRegistrationResponse>[0]["response"],
      expectedOrigin: rp.origin,
      expectedRPID: rp.id,
      requireUserVerification: false,
      expectedChallenge: (challenge) => {
        const ceremony = challenges.consume(challenge, now.getTime());
        if (ceremony?.kind !== "register" || ceremony.email !== email) return false;
        userHandle = ceremony.userHandle;
        return true;
      },
    })
  );
  const { credential } = registrationInfo!;
  // Credential IDs are the lookup key at sign-in; never let one be re-pointed.
  if (await store.getPasskey(credential.id)) {
    throw new ValidationError("this passkey is already registered");
  }
  if ((await passkeysFor(store, viewer)).length >= MAX_PASSKEYS) {
    throw new ValidationError("too many passkeys");
  }

  const passkey: Passkey = {
    id: credential.id,
    email,
    userHandle,
    publicKey: isoBase64URL.fromBuffer(credential.publicKey),
    counter: credential.counter,
    label: deviceLabel(userAgent),
    transports: credential.transports ?? [],
    createdAt: now.toISOString(),
  };
  await store.upsertPasskey(passkey);
  await store.appendAudit({
    at: passkey.createdAt,
    actor: viewer.name,
    action: "passkey_add",
    targetId: viewer.token,
    detail: `Added a passkey (${passkey.label || "unknown device"})`,
  });
  return passkey;
}

/** Remove one of the viewer's own passkeys. */
export async function removePasskey(store: Store, viewer: Viewer, id: string): Promise<void> {
  const passkey = await store.getPasskey(id);
  if (!passkey || passkey.email !== viewerEmail(viewer)) {
    throw new ValidationError("unknown passkey");
  }
  await store.deletePasskey(id);
  await store.appendAudit({
    at: new Date().toISOString(),
    actor: viewer.name,
    action: "passkey_remove",
    targetId: viewer.token,
    detail: `Removed a passkey (${passkey.label || "unknown device"})`,
  });
}

/**
 * Request options for `startAuthentication()` in the browser. No
 * `allowCredentials`: the browser offers whichever passkeys it holds for this
 * site, so the caller never names an account and nothing here reveals who is
 * registered.
 */
export async function loginOptions(
  rp: RelyingParty,
  challenges = pendingChallenges,
  now = new Date(),
) {
  const options = await generateAuthenticationOptions({
    rpID: rp.id,
    timeout: CHALLENGE_TTL_MS,
    userVerification: "preferred",
  });
  challenges.remember(options.challenge, { kind: "login" }, now.getTime());
  return options;
}

/**
 * Sign in with the JSON body from `startAuthentication()`: verify it against
 * the stored public key, then return the owner's active viewer, exactly as a
 * magic link does, so the route can set its cookies on this device. Throws
 * `ValidationError` when the passkey is unknown, the assertion doesn't verify,
 * or the owner no longer has an active link.
 */
export async function loginWithPasskey(
  store: Store,
  rp: RelyingParty,
  response: unknown,
  userAgent: string | null,
  challenges = pendingChallenges,
  now = new Date(),
): Promise<Viewer> {
  const id = (response as { id?: unknown } | null)?.id;
  const passkey = typeof id === "string" ? await store.getPasskey(id) : null;
  if (!passkey) throw new ValidationError("unknown passkey");
  const { authenticationInfo } = await verified(() =>
    verifyAuthenticationResponse({
      response: response as Parameters<typeof verifyAuthenticationResponse>[0]["response"],
      expectedOrigin: rp.origin,
      expectedRPID: rp.id,
      requireUserVerification: false,
      expectedChallenge: (challenge) =>
        challenges.consume(challenge, now.getTime())?.kind === "login",
      credential: {
        id: passkey.id,
        publicKey: isoBase64URL.toBuffer(passkey.publicKey),
        counter: passkey.counter,
        transports: passkey.transports,
      },
    })
  );
  const target = await findViewerByEmail(store, passkey.email);
  if (!target) throw new ValidationError("this passkey's owner no longer has access");

  const nowIso = now.toISOString();
  await store.updatePasskey(passkey.id, (current) => ({
    ...current,
    counter: authenticationInfo.newCounter,
    lastUsedAt: nowIso,
  }));
  await store.appendAudit({
    at: nowIso,
    actor: target.name,
    action: "login_passkey",
    targetId: target.token,
    ...onDevice("Signed in with a passkey", userAgent),
  });
  return target;
}
