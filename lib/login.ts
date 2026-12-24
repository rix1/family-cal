/**
 * Links that prove who you are: the ones mailed on request, the ones that
 * confirm an address, and the personal ones an admin hands out. Opening a link
 * only looks it up (`findSignInLink`), because mail scanners and chat previews
 * open links too; pressing the button on the page redeems it.
 *
 * Requesting a link never reveals whether an address is registered: the caller
 * shows the same message whatever happens, and failures are only logged.
 */

import { type EmailSender, getEmailSender, normalizeEmail } from "./email.ts";
import { renderTransactionalEmail, type TransactionalEmail } from "./email_template.ts";
import { publicOrigin } from "./env.ts";
import { DEFAULT_LOCALE, type Locale, translate } from "./i18n.ts";
import { onDevice } from "./audit.ts";
import { membersByEmail } from "./members.ts";
import { type SignInLink, type Viewer, viewerIsActive } from "./model.ts";
import { ValidationError } from "./people.ts";
import { RateLimiter } from "./rate_limit.ts";
import type { Store } from "./store.ts";
import { hashToken, randomToken } from "./tokens.ts";
import { type SignedIn, signInEpoch, startSession } from "./viewer_auth.ts";

const MAILED_LINK_TTL_MS = 30 * 60_000;
/** Confirming an address is no way in, and new members may not read mail right away. */
const VERIFY_LINK_TTL_MS = 7 * 24 * 60 * 60_000;

/** Mails to one address, whoever asks and from wherever: enough to retry, not to pester. */
const addressLimiter = new RateLimiter({ windowMs: 15 * 60_000, max: 5 });

/** How to send a sign-in or confirmation mail. */
export interface MailOptions {
  baseUrl: string;
  sender: EmailSender;
  /** The language of whoever asked, since they are also the one who reads it. */
  locale?: Locale;
  limiter?: RateLimiter;
}

/** The options for a mail that answers a request: this site, its sender, the reader's language. */
export function mailOptions(ctx: { req: Request; state?: { locale: Locale } }): MailOptions {
  return {
    baseUrl: publicOrigin(new URL(ctx.req.url)),
    sender: getEmailSender(),
    locale: ctx.state?.locale,
  };
}

async function createLink(
  store: Store,
  viewer: Viewer,
  kind: SignInLink["kind"],
  { ttlMs, next }: { ttlMs?: number; next?: string } = {},
): Promise<string> {
  const token = randomToken();
  const now = Date.now();
  await store.upsertSignInLink({
    id: await hashToken(token),
    viewerId: viewer.id,
    kind,
    email: kind === "personal" ? undefined : viewer.email,
    epoch: signInEpoch(viewer),
    createdAt: new Date(now).toISOString(),
    expiresAt: ttlMs === undefined ? undefined : new Date(now + ttlMs).toISOString(),
    next,
  });
  return token;
}

function siteUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, "")}${path}`;
}

/** Send, or log why not. True when it went out. */
async function sendMail(
  to: string,
  email: TransactionalEmail,
  { sender, locale }: MailOptions,
): Promise<boolean> {
  try {
    await sender.send({ to, ...renderTransactionalEmail(email, locale) });
    return true;
  } catch (error) {
    console.error("Could not send a sign-in or confirmation mail:", error);
    return false;
  }
}

function firstName(viewer: Viewer): string {
  return viewer.name.split(" ")[0];
}

/**
 * Mail a sign-in link to `rawEmail`, with one button per member when several
 * share the address. `next` is where the link leads once used, on whichever
 * device it is opened. Returns whether a mail went out, for tests and logs ONLY:
 * show the same message either way. Don't await it in a request handler, or
 * the response time tells what the message doesn't.
 */
export async function requestLogin(
  store: Store,
  rawEmail: unknown,
  mail: MailOptions,
  next?: string | null,
): Promise<boolean> {
  let email: string;
  try {
    email = normalizeEmail(rawEmail);
  } catch {
    return false;
  }
  const members = await membersByEmail(store, email);
  if (!members.length || !(mail.limiter ?? addressLimiter).check(email).allowed) return false;

  const locale = mail.locale ?? DEFAULT_LOCALE;
  const actions = [];
  for (const viewer of members) {
    const token = await createLink(store, viewer, "email", {
      ttlMs: MAILED_LINK_TTL_MS,
      next: next ?? undefined,
    });
    actions.push({
      label: members.length === 1
        ? translate(locale, "email.login.cta")
        : translate(locale, "email.login.ctaAs", { name: viewer.name }),
      url: siteUrl(mail.baseUrl, `/auth/login/${token}`),
    });
  }
  const names = new Intl.ListFormat(locale).format(members.map(firstName));
  const sent = await sendMail(email, {
    subject: translate(locale, "email.login.subject"),
    greeting: translate(locale, "email.greeting", { name: names }),
    paragraphs: [
      translate(locale, members.length === 1 ? "email.login.intro" : "email.login.introShared"),
    ],
    actions,
    outro: [translate(locale, "email.login.outro")],
    footnote: translate(locale, "email.login.ignore"),
  }, mail);
  if (!sent) return false;
  for (const viewer of members) {
    await store.appendAudit({
      at: new Date().toISOString(),
      actor: viewer.name,
      action: "login_request",
      targetId: viewer.id,
      detail: `Sign-in link requested for ${email}`,
    });
  }
  return true;
}

/**
 * Mail `viewer` a link that confirms their address. It signs nobody in, so a
 * mistyped address gives a stranger nothing. Returns whether a mail went out.
 * `actor` is who asked for it, when that isn't the member.
 */
export async function requestEmailVerification(
  store: Store,
  viewer: Viewer,
  mail: MailOptions,
  actor = viewer.name,
): Promise<boolean> {
  const { email } = viewer;
  if (!email || viewer.emailVerifiedAt) return false;
  if (!(mail.limiter ?? addressLimiter).check(email).allowed) return false;

  const locale = mail.locale ?? DEFAULT_LOCALE;
  const token = await createLink(store, viewer, "verify", { ttlMs: VERIFY_LINK_TTL_MS });
  const sent = await sendMail(email, {
    subject: translate(locale, "email.verify.subject"),
    greeting: translate(locale, "email.greeting", { name: firstName(viewer) }),
    paragraphs: [translate(locale, "email.verify.intro")],
    actions: [{
      label: translate(locale, "email.verify.cta"),
      url: siteUrl(mail.baseUrl, `/auth/verify/${token}`),
    }],
    footnote: translate(locale, "email.verify.ignore"),
  }, mail);
  if (!sent) return false;
  await store.appendAudit({
    at: new Date().toISOString(),
    actor,
    action: "verify_request",
    targetId: viewer.id,
    detail: `Confirmation link sent to ${email}`,
  });
  return true;
}

/**
 * Make a personal sign-in link for a member, replacing any earlier one. The
 * address is only known now: the database keeps a hash. Devices already signed
 * in stay so.
 */
export async function createPersonalLink(
  store: Store,
  viewer: Viewer,
  baseUrl: string,
  actor: string,
): Promise<string> {
  const earlier = (await store.listSignInLinks())
    .filter((link) => link.viewerId === viewer.id && link.kind === "personal");
  const token = await createLink(store, viewer, "personal");
  for (const link of earlier) await store.deleteSignInLink(link.id);
  await store.appendAudit({
    at: new Date().toISOString(),
    actor,
    action: "personal_link",
    targetId: viewer.id,
    detail: `Made a new personal link for ${viewer.name}`,
  });
  return siteUrl(baseUrl, `/view/${token}`);
}

function linkIsUsable(link: SignInLink, viewer: Viewer, now = new Date()): boolean {
  return link.viewerId === viewer.id && viewerIsActive(viewer) &&
    link.epoch === signInEpoch(viewer) && !link.usedAt &&
    (link.kind === "personal" || link.email === viewer.email) &&
    (!link.expiresAt || new Date(link.expiresAt) > now);
}

/**
 * What a link is for and whose it is, without using it up. Null when it is
 * unknown, used, expired, replaced or cut off.
 */
export async function findSignInLink(
  store: Store,
  token: string,
  now = new Date(),
): Promise<{ link: SignInLink; viewer: Viewer } | null> {
  const link = await store.getSignInLink(await hashToken(token));
  const viewer = link && await store.getViewer(link.viewerId);
  return viewer && linkIsUsable(link, viewer, now) ? { link, viewer } : null;
}

/**
 * The record behind a link that may no longer work, for whoever holds it: where
 * it led, and whether its job is already done. Grants nothing.
 */
export async function signInLinkRecord(store: Store, token: string): Promise<SignInLink | null> {
  return await store.getSignInLink(await hashToken(token));
}

/** Use up a mailed link, which also shows that its address reaches the member. */
async function claimMailedLink(
  store: Store,
  token: string,
  kind: "email" | "verify",
  now: Date,
): Promise<Viewer> {
  const dead = () => new ValidationError("this link has expired or was already used");
  const found = await findSignInLink(store, token, now);
  if (found?.link.kind !== kind) throw dead();
  const at = now.toISOString();
  // One step, so of two devices pressing the button at once, one gets in.
  const claimed = await store.updateSignInLink(
    found.link.id,
    (current) => current.usedAt ? null : { ...current, usedAt: at },
  );
  if (!claimed) throw dead();
  // They may have been signed out, lost access or changed address since it was found.
  let stillWorks = false;
  const verified = await store.updateViewer(found.viewer.id, (current) => {
    stillWorks = linkIsUsable(found.link, current, now);
    return stillWorks && !current.emailVerifiedAt ? { ...current, emailVerifiedAt: at } : null;
  });
  if (!stillWorks) throw dead();
  return verified ?? found.viewer;
}

/**
 * Sign the requesting device in with a personal or mailed link. Throws
 * `ValidationError` when the link no longer works.
 */
export async function redeemSignInLink(
  store: Store,
  token: string,
  request: Request,
  now = new Date(),
): Promise<SignedIn> {
  const found = await findSignInLink(store, token, now);
  if (found?.link.kind === "personal") {
    return await startSession(store, found.viewer, "link", request);
  }
  const viewer = await claimMailedLink(store, token, "email", now);
  return await startSession(store, viewer, "email", request);
}

/** Confirm the address a confirmation link was mailed to. Throws like `redeemSignInLink`. */
export async function verifyEmail(
  store: Store,
  token: string,
  now = new Date(),
): Promise<Viewer> {
  const viewer = await claimMailedLink(store, token, "verify", now);
  await store.appendAudit({
    at: now.toISOString(),
    actor: viewer.name,
    action: "verify_email",
    targetId: viewer.id,
    detail: `Confirmed ${viewer.email}`,
  });
  return viewer;
}

/**
 * Sign a member out on every device and cut off every link made for them, in
 * one write. Their calendar subscription keeps working.
 *
 * Passkeys stay unless `removePasskeys` is set: they open only with the
 * owner's face, finger or screen lock, and are the easiest way back in. Someone
 * who has lost a device others can unlock should remove them too. Throws
 * `ValidationError` when it would leave them with no way back in, unless an
 * admin does it (`admin`), who can make them a new personal link.
 */
export async function signOutEverywhere(
  store: Store,
  viewer: Viewer,
  options: { removePasskeys?: boolean; userAgent?: string | null; admin?: Viewer } = {},
): Promise<void> {
  const keepsPasskey = !options.removePasskeys &&
    (await store.listPasskeys()).some((passkey) => passkey.viewerId === viewer.id);
  if (!options.admin && !viewer.email && !keepsPasskey) {
    throw new ValidationError("an email address or a passkey is required to sign back in");
  }
  // Passkeys first: should this stop halfway, trying again finishes the job.
  if (options.removePasskeys) await store.deletePasskeysOf(viewer.id);
  await store.updateViewer(viewer.id, (current) => ({
    ...current,
    signInEpoch: signInEpoch(current) + 1,
  }));
  const who = options.admin ? `Signed ${viewer.name} out` : "Signed out";
  const summary = `${who} everywhere${options.removePasskeys ? " and removed all passkeys" : ""}`;
  await store.appendAudit({
    at: new Date().toISOString(),
    actor: options.admin?.name ?? viewer.name,
    action: "logout_everywhere",
    targetId: viewer.id,
    ...(options.admin ? { detail: summary } : onDevice(summary, options.userAgent ?? null)),
  });
}
