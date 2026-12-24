import type { EmailMessage, EmailSender } from "../lib/email.ts";
import {
  createPersonalLink,
  findSignInLink,
  type MailOptions,
  redeemSignInLink,
  requestEmailVerification,
  requestLogin,
  signOutEverywhere,
  verifyEmail,
} from "../lib/login.ts";
import { removeAccess, restoreAccess, updateMember } from "../lib/members.ts";
import type { Viewer } from "../lib/model.ts";
import { declinePasskeyOffer } from "../lib/passkeys.ts";
import { RateLimiter } from "../lib/rate_limit.ts";
import type { Store } from "../lib/store.ts";
import { sessionsOf, sessionViewer } from "../lib/viewer_auth.ts";
import { assert, assertEquals, assertRejects } from "./asserts.ts";
import { member, memoryStore, withCookie } from "./fixtures.ts";

class FakeEmailSender implements EmailSender {
  messages: EmailMessage[] = [];
  // deno-lint-ignore require-await
  async send(message: EmailMessage): Promise<void> {
    this.messages.push(message);
  }
}

const VIEWERS: Viewer[] = [
  member("kari", "Kari Berg", { email: "kari@example.com" }),
  // Astrid and Halvor read the same mailbox.
  member("astrid", "Astrid Dahl", { email: "dahl@example.com" }),
  member("halvor", "Halvor Dahl", { email: "dahl@example.com" }),
  member("emil", "Emil Berg", { email: "emil@example.com", expiredAt: "2026-01-01T00:00:00Z" }),
];

function setup(): Promise<Store> {
  return memoryStore([], [], VIEWERS);
}

/** Mail options with a mailbox of their own and room for `max` mails per address. */
function mailbox(max = 100): MailOptions & { sender: FakeEmailSender } {
  return {
    baseUrl: "https://fam.example/",
    sender: new FakeEmailSender(),
    limiter: new RateLimiter({ windowMs: 60_000, max }),
  };
}

/** The tokens of the links in a mail, in order. */
function tokensIn(message: EmailMessage): string[] {
  return [...message.text.matchAll(/\/auth\/(?:login|verify)\/(\S+)/g)].map((match) => match[1]);
}

function device(userAgent = "Mozilla/5.0 (iPhone)"): Request {
  return new Request("https://fam.example/", { headers: { "user-agent": userAgent } });
}

Deno.test("a sign-in mail goes to a known address, in the reader's language", async () => {
  const store = await setup();
  const mail = mailbox();
  assertEquals(await requestLogin(store, " Kari@example.com ", mail), true);
  await requestLogin(store, "kari@example.com", { ...mail, locale: "en" });

  const [norwegian, english] = mail.sender.messages;
  assertEquals(norwegian.to, "kari@example.com");
  assertEquals(norwegian.subject, "Innloggingslenken din til Familiekalenderen");
  assert(norwegian.text.includes("Hei Kari,"));
  const [token] = tokensIn(norwegian);
  assert(norwegian.html?.includes(`https://fam.example/auth/login/${token}`));
  assertEquals(english.subject, "Your sign-in link for the Family Calendar");
  assert(english.text.includes("Hi Kari,"));

  // The database knows the link only by its hash.
  assert(!JSON.stringify(await store.listSignInLinks()).includes(token));
  // Good for half an hour.
  const { link } = (await findSignInLink(store, token))!;
  assertEquals(Date.parse(link.expiresAt!) - Date.parse(link.createdAt), 30 * 60_000);
});

Deno.test("nothing is sent to unknown, malformed or former members' addresses", async () => {
  const store = await setup();
  const mail = mailbox();
  for (const address of ["nobody@example.com", "emil@example.com", "garbage", null]) {
    assertEquals(await requestLogin(store, address, mail), false);
  }
  assertEquals(mail.sender.messages, []);
});

Deno.test("an address gets only so many sign-in mails in a while", async () => {
  const store = await setup();
  const mail = mailbox(2);
  for (let i = 0; i < 4; i++) await requestLogin(store, "kari@example.com", mail);
  assertEquals(mail.sender.messages.length, 2);
  await requestLogin(store, "dahl@example.com", mail);
  assertEquals(mail.sender.messages.length, 3);
});

Deno.test("a shared address gets one button per person, each their own sign-in", async () => {
  const store = await setup();
  const mail = mailbox();
  await requestLogin(store, "dahl@example.com", mail);
  assertEquals(mail.sender.messages.length, 1);
  const [message] = mail.sender.messages;
  assert(message.text.includes("Hei Astrid og Halvor,"));
  assert(message.text.includes("Logg inn som Astrid Dahl"));
  assert(message.html?.includes("Logg inn som Halvor Dahl"));

  const names = [];
  for (const token of tokensIn(message)) {
    names.push((await redeemSignInLink(store, token, device())).viewer.name);
  }
  assertEquals(names.sort(), ["Astrid Dahl", "Halvor Dahl"]);
});

Deno.test("a mailed link signs one device in once, and confirms the address", async () => {
  const store = await setup();
  const mail = mailbox();
  await requestLogin(store, "kari@example.com", mail);
  const [token] = tokensIn(mail.sender.messages[0]);

  // Looking at it changes nothing: mail scanners open links too.
  await findSignInLink(store, token);
  assertEquals((await store.getViewer("kari"))?.emailVerifiedAt, undefined);

  const { cookie } = await redeemSignInLink(store, token, device());
  assertEquals((await sessionViewer(withCookie(cookie), store))?.id, "kari");
  assert((await store.getViewer("kari"))?.emailVerifiedAt);
  assert(!cookie.includes(token));
  const sessionToken = cookie.split(";")[0].split("=")[1];
  assert(!JSON.stringify(await store.listSessions()).includes(sessionToken));
  const [entry] = await store.listAudit();
  assertEquals([entry.action, entry.targetId, entry.detail], [
    "login_complete",
    "kari",
    "Signed in via link (iPhone)",
  ]);

  assertEquals(await findSignInLink(store, token), null);
  await assertRejects(() => redeemSignInLink(store, token, device()));
});

Deno.test("a mailed link used twice at once signs in one device", async () => {
  const store = await setup();
  const mail = mailbox();
  await requestLogin(store, "kari@example.com", mail);
  const [token] = tokensIn(mail.sender.messages[0]);

  const attempts = await Promise.allSettled(
    Array.from({ length: 4 }, () => redeemSignInLink(store, token, device())),
  );
  assertEquals(attempts.filter(({ status }) => status === "fulfilled").length, 1);
  assertEquals((await store.listAudit()).filter((e) => e.action === "login_complete").length, 1);
});

Deno.test("mailed links run out, and stop working when the address changes", async () => {
  const store = await setup();
  const mail = mailbox();
  await requestLogin(store, "kari@example.com", mail);
  const [token] = tokensIn(mail.sender.messages[0]);
  const later = new Date(Date.now() + 31 * 60_000);
  assertEquals(await findSignInLink(store, token, later), null);
  await assertRejects(() => redeemSignInLink(store, token, device(), later));

  await store.updateViewer("kari", (kari) => ({ ...kari, email: "new@example.com" }));
  await assertRejects(() => redeemSignInLink(store, token, device()));
});

Deno.test("a confirmation mail confirms the address and signs nobody in", async () => {
  const store = await setup();
  const mail = mailbox();
  const kari = (await store.getViewer("kari"))!;
  assertEquals(await requestEmailVerification(store, kari, mail), true);
  assertEquals(mail.sender.messages[0].subject, "Bekreft e-postadressen din");
  const [token] = tokensIn(mail.sender.messages[0]);

  await assertRejects(() => redeemSignInLink(store, token, device()));
  const verified = await verifyEmail(store, token);
  assert(verified.emailVerifiedAt);
  await assertRejects(() => verifyEmail(store, token));
  assertEquals((await store.listSessions()).length, VIEWERS.length);

  // Nothing left to confirm, and nothing to confirm without an address.
  assertEquals(await requestEmailVerification(store, verified, mail), false);
  assertEquals(await requestEmailVerification(store, member("odd", "Odd"), mail), false);

  // The other way round, a sign-in link is no confirmation link.
  await requestLogin(store, "kari@example.com", mail);
  const [signIn] = tokensIn(mail.sender.messages[1]);
  await assertRejects(() => verifyEmail(store, signIn));
});

Deno.test("a personal link works on every device until it is replaced", async () => {
  const store = await setup();
  const kari = (await store.getViewer("kari"))!;
  const make = async () =>
    (await createPersonalLink(store, kari, "https://fam.example/", "Admin")).split("/view/")[1];
  const token = await make();
  await redeemSignInLink(store, token, device());
  const { cookie } = await redeemSignInLink(store, token, device("Mozilla/5.0 (iPad)"));
  assertEquals((await sessionsOf(store, kari)).map((session) => session.device).sort(), [
    "",
    "iPad",
    "iPhone",
  ]);

  const replacement = await make();
  assertEquals(await findSignInLink(store, token), null);
  assert(await findSignInLink(store, replacement));
  // Devices already signed in are left alone.
  assert(await sessionViewer(withCookie(cookie), store));
});

Deno.test("signing out everywhere ends every session and link, not the calendar", async () => {
  const store = await setup();
  const mail = mailbox();
  const kari = (await store.getViewer("kari"))!;
  const personal = (await createPersonalLink(store, kari, "https://fam.example", "Admin"))
    .split("/view/")[1];
  await requestLogin(store, "kari@example.com", mail);
  const [mailed] = tokensIn(mail.sender.messages[0]);
  const { cookie } = await redeemSignInLink(store, personal, device());

  await signOutEverywhere(store, kari);
  assertEquals(await sessionViewer(withCookie(cookie), store), null);
  assertEquals(await findSignInLink(store, personal), null);
  await assertRejects(() => redeemSignInLink(store, mailed, device()));
  const after = (await store.getViewer("kari"))!;
  assertEquals([after.id, after.feedToken, after.follow], ["kari", "feed-kari", "all"]);
  assertEquals((await store.listAudit())[0].action, "logout_everywhere");
  // Everyone else is still signed in.
  assert(await sessionViewer(withCookie("family_viewer=astrid"), store));

  // The way back in is a new mail, or a new personal link.
  await requestLogin(store, "kari@example.com", mail);
  const [fresh] = tokensIn(mail.sender.messages[1]);
  await redeemSignInLink(store, fresh, device());

  // Refused when there would be no way back in.
  const odd = await store.upsertViewer(member("odd", "Odd"));
  await assertRejects(() => signOutEverywhere(store, odd));
});

Deno.test("removing access ends sessions, links and mail at once", async () => {
  const store = await setup();
  const kari = (await store.getViewer("kari"))!;
  const link = await createPersonalLink(store, kari, "https://fam.example", "Admin");
  const admin = await store.upsertViewer(member("ase", "Åse", { isAdmin: true }));
  assertEquals(await removeAccess(store, "kari", admin), true);
  assertEquals(await removeAccess(store, "kari", admin), false);
  assertEquals(await sessionViewer(withCookie("family_viewer=kari"), store), null);
  assertEquals(await findSignInLink(store, link.split("/view/")[1]), null);
  assertEquals(await requestLogin(store, "kari@example.com", mailbox()), false);
});

Deno.test("changing a setting with an outdated record can't undo a sign-out", async () => {
  const store = await setup();
  const outdated = (await store.getViewer("kari"))!;
  await signOutEverywhere(store, outdated);
  await declinePasskeyOffer(store, outdated);
  assertEquals(await sessionViewer(withCookie("family_viewer=kari"), store), null);
});

Deno.test("a link pressed at the moment it is cut off signs nobody in", async () => {
  const admin = member("ase", "Åse", { isAdmin: true });
  const cutOffs: ((store: Store) => Promise<unknown>)[] = [
    (store) => signOutEverywhere(store, VIEWERS[0], { admin }),
    (store) => updateMember(store, "kari", { name: "Kari", email: "ny@example.com" }, "Åse"),
    async (store) => {
      await removeAccess(store, "kari", admin);
      await restoreAccess(store, "kari", admin);
    },
  ];
  for (const cutOff of cutOffs) {
    const store = await setup();
    await store.upsertViewer(admin);
    const mail = mailbox();
    await requestLogin(store, "kari@example.com", mail);
    const [token] = tokensIn(mail.sender.messages[0]);
    const original = store.updateSignInLink.bind(store);
    store.updateSignInLink = async (...args) => {
      await cutOff(store);
      return await original(...args);
    };
    await assertRejects(() => redeemSignInLink(store, token, device()));
    assertEquals(await store.listSessions().then((all) => all.length), 4, "only from the setup");
    assertEquals((await store.getViewer("kari"))?.emailVerifiedAt, undefined);
  }
});
