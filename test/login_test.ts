import { recentSignIns } from "../lib/audit.ts";
import type { EmailMessage, EmailSender } from "../lib/email.ts";
import {
  completeLogin,
  emailInUse,
  findViewerByEmail,
  recordLinkSignIn,
  recordSignOut,
  requestLogin,
  signOutEverywhere,
} from "../lib/login.ts";
import type { LoginToken, Viewer } from "../lib/model.ts";
import { loginTokenIsActive, viewerIsActive } from "../lib/model.ts";
import { declinePasskeyOffer } from "../lib/passkeys.ts";
import type { Store } from "../lib/store.ts";
import { assert, assertEquals, assertRejects } from "./asserts.ts";
import { memoryStore } from "./fixtures.ts";

class FakeEmailSender implements EmailSender {
  messages: EmailMessage[] = [];
  // deno-lint-ignore require-await
  async send(message: EmailMessage): Promise<void> {
    this.messages.push(message);
  }
}

const VIEWERS: Viewer[] = [
  {
    token: "kari-token",
    name: "Kari Berg",
    email: "kari@example.com",
    groups: ["no"],
    isAdmin: false,
  },
  {
    token: "old-token",
    name: "Old Link",
    email: "old@example.com",
    groups: [],
    isAdmin: false,
    expiredAt: "2026-01-01T00:00:00Z",
  },
];

function store(): Promise<Store> {
  return memoryStore([], [], VIEWERS);
}

/** Pull the /auth/login/<token> token out of a sent email body. */
function tokenFromMessage(message: EmailMessage): string {
  const match = (message.text ?? "").match(/\/auth\/login\/(\S+)/);
  assert(match, "email should contain a sign-in link");
  return match![1];
}

Deno.test("findViewerByEmail matches active viewers case-insensitively", async () => {
  const s = await store();
  assertEquals((await findViewerByEmail(s, "KARI@example.com"))?.token, "kari-token");
  assertEquals(await findViewerByEmail(s, "old@example.com"), null); // expired
  assertEquals(await findViewerByEmail(s, "nobody@example.com"), null);
  assertEquals(await findViewerByEmail(s, "not-an-email"), null);
});

Deno.test("emailInUse ignores expired viewers and an excepted token", async () => {
  const s = await store();
  assertEquals(await emailInUse(s, "kari@example.com"), true);
  assertEquals(await emailInUse(s, "kari@example.com", "kari-token"), false);
  assertEquals(await emailInUse(s, "old@example.com"), false); // expired link
});

Deno.test("requestLogin mints and emails a single-use link for a known email", async () => {
  const s = await store();
  const sender = new FakeEmailSender();
  const result = await requestLogin(s, "Kari@example.com", "https://fam.example/", sender);

  assertEquals(result.sent, true);
  assertEquals(sender.messages.length, 1);
  assertEquals(sender.messages[0].to, "kari@example.com");
  // Norwegian by default, with an HTML body carrying the same link.
  assertEquals(sender.messages[0].subject, "Innloggingslenken din til Familiekalenderen");
  assert(sender.messages[0].text.includes("Hei Kari,"));

  const token = tokenFromMessage(sender.messages[0]);
  assert(sender.messages[0].html?.includes(`/auth/login/${token}`));
  const loginToken = await s.getLoginToken(token);
  assert(loginToken);
  assertEquals(loginToken!.viewerToken, "kari-token");
  assertEquals(loginToken!.email, "kari@example.com");
  assert(loginTokenIsActive(loginToken!));
  // ~30 minute TTL.
  const ttl = new Date(loginToken!.expiresAt).getTime() - new Date(loginToken!.createdAt).getTime();
  assertEquals(ttl, 30 * 60_000);
});

Deno.test("requestLogin renders the email in the requester's locale", async () => {
  const s = await store();
  const sender = new FakeEmailSender();
  await requestLogin(s, "kari@example.com", "https://fam.example/", sender, "en");
  assertEquals(sender.messages[0].subject, "Your sign-in link for the Family Calendar");
  assert(sender.messages[0].text.includes("Hi Kari,"));
});

Deno.test("requestLogin stays neutral for unknown or malformed emails", async () => {
  const s = await store();
  const sender = new FakeEmailSender();
  assertEquals((await requestLogin(s, "nobody@example.com", "https://x", sender)).sent, false);
  assertEquals((await requestLogin(s, "old@example.com", "https://x", sender)).sent, false);
  assertEquals((await requestLogin(s, "garbage", "https://x", sender)).sent, false);
  assertEquals(sender.messages.length, 0);
});

Deno.test("completeLogin signs in as the existing viewer and burns the link", async () => {
  const s = await store();
  const sender = new FakeEmailSender();
  await requestLogin(s, "kari@example.com", "https://x", sender);
  const token = tokenFromMessage(sender.messages[0]);
  const loginToken = await s.getLoginToken(token);

  // Same token as before, so devices already signed in stay signed in.
  const viewer = await completeLogin(s, loginToken!, "Mozilla/5.0 (Macintosh)");
  assertEquals(viewer.token, "kari-token");
  assert(viewerIsActive((await s.getViewer("kari-token"))!));
  assertEquals((await s.listViewers()).length, VIEWERS.length);
  assertEquals((await s.listAudit())[0].action, "login_complete");
  assertEquals((await s.listAudit())[0].detail, "Signed in via link (Mac)");

  // Single-use: the token is burned, so a second click on the link is refused.
  const burned = (await s.getLoginToken(token))!;
  assert(!loginTokenIsActive(burned));
  await assertRejects(() => completeLogin(s, burned));
});

Deno.test("signOutEverywhere replaces the token and keeps the identity", async () => {
  const s = await store();
  const sender = new FakeEmailSender();
  const kari = { ...(await s.getViewer("kari-token"))!, feedToken: "kari-feed" };
  await s.upsertViewer(kari);
  // A link requested before signing out everywhere dies with the old token.
  await requestLogin(s, "kari@example.com", "https://x", sender);
  const stale = await s.getLoginToken(tokenFromMessage(sender.messages[0]));

  const replacement = await signOutEverywhere(s, kari);
  assert(replacement.token !== "kari-token");
  assert(!viewerIsActive((await s.getViewer("kari-token"))!));
  assertEquals(replacement.email, "kari@example.com");
  assertEquals(replacement.groups, ["no"]);
  assertEquals(replacement.feedToken, "kari-feed");
  assertEquals((await s.listAudit())[0].action, "logout_everywhere");
  await assertRejects(() => completeLogin(s, stale!));

  // The way back in: a new emailed link signs in as the replacement.
  await requestLogin(s, "kari@example.com", "https://x", sender);
  const fresh = await s.getLoginToken(tokenFromMessage(sender.messages[1]));
  assertEquals((await completeLogin(s, fresh!)).token, replacement.token);

  // Without an email there is no way back in, so it is refused.
  await assertRejects(() => signOutEverywhere(s, { ...kari, token: "no-email", email: "" }));
});

Deno.test("completeLogin rejects an expired login token", async () => {
  const s = await store();
  const expired: LoginToken = {
    token: "stale",
    email: "kari@example.com",
    viewerToken: "kari-token",
    createdAt: "2026-06-01T00:00:00Z",
    expiresAt: "2026-06-01T00:30:00Z",
  };
  await s.upsertLoginToken(expired);
  await assertRejects(() => completeLogin(s, expired, null, new Date("2026-06-02T00:00:00Z")));
});

Deno.test("recentSignIns lists the sign-ins on a viewer's current key, newest first", async () => {
  const s = await store();
  const sender = new FakeEmailSender();
  const kari = (await s.getViewer("kari-token"))!;
  assertEquals(await recentSignIns(s, kari), []);

  await recordLinkSignIn(s, kari, "Mozilla/5.0 (iPad)");
  await requestLogin(s, "kari@example.com", "https://x", sender);
  const loginToken = await s.getLoginToken(tokenFromMessage(sender.messages[0]));
  await completeLogin(s, loginToken!, "curl/8");
  // Not sign-ins, or not Kari's: left out.
  await recordSignOut(s, kari, "Mozilla/5.0 (iPad)");
  await recordLinkSignIn(s, { ...kari, token: "someone-else" }, "Mozilla/5.0 (Windows)");

  const signIns = await recentSignIns(s, kari);
  assertEquals(
    signIns.map(({ method, device }) => [method, device]),
    [["email", ""], ["link", "iPad"]],
  );
  assertEquals((await recentSignIns(s, kari, 1)).length, 1);

  // A replaced key starts with a clean list: no device holds it yet.
  assertEquals(await recentSignIns(s, await signOutEverywhere(s, kari)), []);
});

Deno.test("a sign-in link opened twice at once signs in one device", async () => {
  const s = await store();
  const sender = new FakeEmailSender();
  await requestLogin(s, "kari@example.com", "https://x", sender);
  const loginToken = (await s.getLoginToken(tokenFromMessage(sender.messages[0])))!;

  const attempts = await Promise.allSettled(
    Array.from({ length: 4 }, () => completeLogin(s, loginToken)),
  );
  assertEquals(attempts.filter(({ status }) => status === "fulfilled").length, 1);
  assertEquals((await s.listAudit()).filter((e) => e.action === "login_complete").length, 1);
});

Deno.test("changing a setting with an outdated record can't undo a sign-out", async () => {
  const s = await store();
  const outdated = (await s.getViewer("kari-token"))!;
  await signOutEverywhere(s, outdated);
  await declinePasskeyOffer(s, outdated);
  assert(!viewerIsActive((await s.getViewer("kari-token"))!));
});
