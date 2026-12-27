import { adminViewer } from "../lib/admin_auth.ts";
import { deviceLabel } from "../lib/audit.ts";
import { closeStoreForTests, getStore } from "../lib/db.ts";
import { signOutEverywhere } from "../lib/login.ts";
import type { Viewer } from "../lib/model.ts";
import {
  ChallengeStore,
  declinePasskeyOffer,
  loginOptions,
  loginWithPasskey,
  passkeyOfferDue,
  passkeysFor,
  registerPasskey,
  registrationOptions,
  relyingParty,
  removePasskey,
} from "../lib/passkeys.ts";
import { hashToken } from "../lib/tokens.ts";
import { sessionViewer } from "../lib/viewer_auth.ts";
import { assert, assertEquals, assertRejects } from "./asserts.ts";
import { FakeAuthenticator } from "./fake_authenticator.ts";
import { member, memoryStore, populateTestStore, withCookie } from "./fixtures.ts";

Deno.env.set("KV_PATH", ":memory:");

const loginRoute = await import("../routes/auth/passkey.ts");
const registerRoute = await import("../routes/api/passkeys.ts");
const profileRoute = await import("../routes/profile/sign-in.tsx");
const emailLinkRoute = await import("../routes/auth/login/[token].tsx");
const offerRoute = await import("../routes/login/passkey.tsx");

const RP = { id: "fam.example", origin: "https://fam.example" };
const CONTEXT = { origin: RP.origin, rpId: RP.id };

const KARI = member("kari", "Kari Berg", { email: "kari@example.com" });
// No email: a passkey is about the person, not their address.
const ODD = member("odd", "Odd Berg");

/** A sign-in request from an iPhone that isn't signed in. */
function phone(): Request {
  return new Request("https://fam.example/auth/passkey", {
    method: "POST",
    headers: { "user-agent": "Mozilla/5.0 (iPhone)" },
  });
}

async function setup() {
  return { store: await memoryStore([], [], [KARI, ODD]), challenges: new ChallengeStore() };
}

/** Register `authenticator` for `viewer` the way the profile page does. */
async function enroll(
  { store, challenges }: Awaited<ReturnType<typeof setup>>,
  viewer: Viewer,
  authenticator: FakeAuthenticator,
) {
  const options = await registrationOptions(store, viewer, RP, challenges);
  const response = await authenticator.register({ ...CONTEXT, challenge: options.challenge });
  return await registerPasskey(store, viewer, RP, response, "Mozilla/5.0 (iPhone)", challenges);
}

/** A signed assertion for a fresh login challenge. */
async function assertion(
  { challenges }: Awaited<ReturnType<typeof setup>>,
  authenticator: FakeAuthenticator,
  overrides: Partial<{ origin: string; rpId: string }> = {},
) {
  const { challenge } = await loginOptions(RP, challenges);
  return await authenticator.assert({ ...CONTEXT, challenge, ...overrides });
}

for (const algorithm of ["ES256", "RS256"] as const) {
  Deno.test(`a registered ${algorithm} passkey signs its owner in`, async () => {
    const env = await setup();
    const authenticator = await FakeAuthenticator.create(algorithm);
    const passkey = await enroll(env, KARI, authenticator);
    assertEquals(passkey.id, authenticator.id);
    assertEquals(passkey.viewerId, "kari");
    assertEquals(passkey.label, "iPhone");
    assertEquals(passkey.transports, ["internal", "hybrid"]);

    const { viewer, cookie } = await loginWithPasskey(
      env.store,
      RP,
      await assertion(env, authenticator),
      phone(),
      env.challenges,
    );
    assertEquals(viewer.id, "kari");
    assertEquals((await env.store.listSessions()).filter((s) => s.viewerId === "kari").length, 2);
    assertEquals((await sessionViewer(withCookie(cookie), env.store))?.id, "kari");
    assert((await env.store.getPasskey(passkey.id))?.lastUsedAt);
    const entry = (await env.store.listAudit())[0];
    assertEquals(entry.action, "login_passkey");
    assertEquals(entry.detail, "Signed in with a passkey (iPhone)");

    // The passkey is the way back in after signing out everywhere.
    await signOutEverywhere(env.store, viewer);
    assertEquals(await sessionViewer(withCookie(cookie), env.store), null);
    const again = await loginWithPasskey(
      env.store,
      RP,
      await assertion(env, authenticator),
      phone(),
      env.challenges,
    );
    assertEquals((await sessionViewer(withCookie(again.cookie), env.store))?.id, "kari");

    // Unless they asked for it to go too.
    await signOutEverywhere(env.store, again.viewer, { removePasskeys: true });
    await assertRejects(async () =>
      loginWithPasskey(
        env.store,
        RP,
        await assertion(env, authenticator),
        phone(),
        env.challenges,
      )
    );
  });
}

Deno.test("a passkey assertion can't be replayed", async () => {
  const env = await setup();
  const authenticator = await FakeAuthenticator.create();
  await enroll(env, KARI, authenticator);
  const response = await assertion(env, authenticator);
  await loginWithPasskey(env.store, RP, response, phone(), env.challenges);
  await assertRejects(() => loginWithPasskey(env.store, RP, response, phone(), env.challenges));
});

Deno.test("passkey sign-in rejects the wrong origin, site, signature or challenge", async () => {
  const env = await setup();
  const authenticator = await FakeAuthenticator.create();
  await enroll(env, KARI, authenticator);
  const login = (response: unknown, now?: Date) =>
    loginWithPasskey(env.store, RP, response, phone(), env.challenges, now);

  // Signed on a look-alike site.
  await assertRejects(async () =>
    login(await assertion(env, authenticator, { origin: "https://fam.example.evil.test" }))
  );
  await assertRejects(async () =>
    login(await assertion(env, authenticator, { rpId: "evil.test" }))
  );
  // Signed by a different key than the one on file for this credential ID.
  const impostor = await FakeAuthenticator.create();
  await assertRejects(async () =>
    login({ ...await assertion(env, impostor), id: authenticator.id, rawId: authenticator.id })
  );
  // A credential we have never seen.
  await assertRejects(async () => login(await assertion(env, impostor)));
  // A challenge we never issued, one issued for registration, and a stale one.
  await assertRejects(async () =>
    login(await authenticator.assert({ ...CONTEXT, challenge: "bWFkZS11cA" }))
  );
  const { challenge } = await registrationOptions(env.store, KARI, RP, env.challenges);
  await assertRejects(async () => login(await authenticator.assert({ ...CONTEXT, challenge })));
  await assertRejects(async () =>
    login(await assertion(env, authenticator), new Date(Date.now() + 6 * 60_000))
  );

  // None of that signed anyone in: only the sessions they came with are there.
  assertEquals((await env.store.listSessions()).length, 2);
});

Deno.test("a passkey stops working once its owner has no access", async () => {
  const env = await setup();
  const authenticator = await FakeAuthenticator.create();
  await enroll(env, KARI, authenticator);
  await env.store.upsertViewer({ ...KARI, expiredAt: new Date().toISOString() });
  await assertRejects(async () =>
    loginWithPasskey(env.store, RP, await assertion(env, authenticator), phone(), env.challenges)
  );
});

Deno.test("a registration challenge only works for the viewer it was issued to", async () => {
  const env = await setup();
  const authenticator = await FakeAuthenticator.create();
  const options = await registrationOptions(env.store, KARI, RP, env.challenges);
  const response = await authenticator.register({ ...CONTEXT, challenge: options.challenge });
  await assertRejects(() => registerPasskey(env.store, ODD, RP, response, null, env.challenges));
  // …and the attempt burned it, so Kari's own retry needs a new one.
  await assertRejects(() => registerPasskey(env.store, KARI, RP, response, null, env.challenges));
  assertEquals(await env.store.listPasskeys(), []);
});

Deno.test("a credential ID can't be registered twice", async () => {
  const env = await setup();
  const authenticator = await FakeAuthenticator.create();
  await enroll(env, KARI, authenticator);
  await assertRejects(() => enroll(env, ODD, authenticator));
  assertEquals((await env.store.getPasskey(authenticator.id))?.viewerId, "kari");
});

Deno.test("a second passkey shares the user handle and excludes the first", async () => {
  const env = await setup();
  const first = await enroll(env, KARI, await FakeAuthenticator.create());
  const options = await registrationOptions(env.store, KARI, RP, env.challenges);
  assertEquals(options.user.id, first.userHandle);
  assertEquals(options.excludeCredentials?.map((item) => item.id), [first.id]);

  const second = await enroll(env, KARI, await FakeAuthenticator.create());
  assertEquals(second.userHandle, first.userHandle);
  assertEquals((await passkeysFor(env.store, KARI)).length, 2);
  assertEquals(await passkeysFor(env.store, ODD), []);
});

Deno.test("removePasskey only removes the viewer's own passkeys", async () => {
  const env = await setup();
  const passkey = await enroll(env, KARI, await FakeAuthenticator.create());
  await assertRejects(() => removePasskey(env.store, ODD, passkey.id));
  assert(await env.store.getPasskey(passkey.id));
  await removePasskey(env.store, KARI, passkey.id);
  assertEquals(await env.store.getPasskey(passkey.id), null);
});

Deno.test("the passkey offer is due until the viewer has one or declines", async () => {
  const state = await setup();
  assert(await passkeyOfferDue(state.store, KARI));

  const passkey = await enroll(state, KARI, await FakeAuthenticator.create());
  assert(!await passkeyOfferDue(state.store, KARI));
  assert(await passkeyOfferDue(state.store, ODD));
  await removePasskey(state.store, KARI, passkey.id);
  assert(await passkeyOfferDue(state.store, KARI));

  await declinePasskeyOffer(state.store, KARI);
  assert(!await passkeyOfferDue(state.store, (await state.store.getViewer(KARI.id))!));
});

Deno.test("deviceLabel names common devices and stays empty otherwise", () => {
  assertEquals(
    deviceLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1"),
    "iPhone",
  );
  assertEquals(deviceLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/130"), "Mac");
  assertEquals(deviceLabel("Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/130"), "Android");
  assertEquals(deviceLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/130"), "Windows");
  assertEquals(deviceLabel("curl/8.7.1"), "");
  assertEquals(deviceLabel(null), "");
});

Deno.test("relyingParty prefers BASE_URL in production and the request origin in dev", () => {
  const saved = { base: Deno.env.get("BASE_URL"), environment: Deno.env.get("ENVIRONMENT") };
  const restore = (name: string, value: string | undefined) =>
    value === undefined ? Deno.env.delete(name) : Deno.env.set(name, value);
  try {
    const request = new URL("http://localhost:8000/login/");
    Deno.env.set("BASE_URL", "https://cal.example.com/");
    Deno.env.set("ENVIRONMENT", "PROD");
    assertEquals(relyingParty(request), {
      id: "cal.example.com",
      origin: "https://cal.example.com",
    });
    Deno.env.set("ENVIRONMENT", "DEV");
    assertEquals(relyingParty(request), { id: "localhost", origin: "http://localhost:8000" });
    Deno.env.delete("BASE_URL");
    Deno.env.set("ENVIRONMENT", "PROD");
    assertEquals(relyingParty(request), { id: "localhost", origin: "http://localhost:8000" });
  } finally {
    restore("BASE_URL", saved.base);
    restore("ENVIRONMENT", saved.environment);
  }
});

// --- Routes -------------------------------------------------------------------

const ORIGIN = "http://localhost";

function post(path: string, body: unknown, cookie = "") {
  const req = new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: {
      cookie,
      "content-type": "application/json",
      "user-agent": "Mozilla/5.0 (Macintosh)",
    },
    body: JSON.stringify(body),
  });
  return { req, url: new URL(req.url), params: {} } as never;
}

Deno.test("passkey routes: add on the profile, sign in from the login page, remove", async () => {
  const saved = Deno.env.get("BASE_URL");
  Deno.env.delete("BASE_URL");
  try {
    const store = await getStore();
    await populateTestStore(store);
    const authenticator = await FakeAuthenticator.create();
    const context = { origin: ORIGIN, rpId: "localhost" };

    // Adding a passkey needs a session.
    const anonymous = await registerRoute.handler.POST(
      post("/api/passkeys", { action: "options" }),
    );
    assertEquals(anonymous.status, 401);

    const cookie = "family_viewer=admin";
    const creation = await (await registerRoute.handler.POST(
      post("/api/passkeys", { action: "options" }, cookie),
    )).json();
    assertEquals(creation.rp.id, "localhost");
    assertEquals(creation.rp.name, "Familiekalenderen");
    assertEquals(creation.user.name, "admin@example.com");
    const registered = await registerRoute.handler.POST(
      post("/api/passkeys", {
        action: "register",
        response: await authenticator.register({ ...context, challenge: creation.challenge }),
      }, cookie),
    );
    assertEquals(registered.status, 200);
    assertEquals((await store.getPasskey(authenticator.id))?.label, "Mac");

    // Garbage is a 400 with a message, not a crash.
    const garbage = await loginRoute.handler.POST(
      post("/auth/passkey", {
        action: "verify",
        response: { id: authenticator.id, response: { signature: "!!" } },
      }),
    );
    assertEquals(garbage.status, 400);
    assert((await garbage.json()).error);

    // Signing in gives this device a session, with the admin's permissions.
    const request = await (await loginRoute.handler.POST(
      post("/auth/passkey", { action: "options" }),
    )).json();
    assertEquals(request.rpId, "localhost");
    assertEquals(request.allowCredentials, undefined);
    const signedIn = await loginRoute.handler.POST(
      post("/auth/passkey", {
        action: "verify",
        response: await authenticator.assert({ ...context, challenge: request.challenge }),
      }),
    );
    assertEquals(signedIn.status, 200);
    assertEquals(await signedIn.json(), { redirect: "/calendar/" });
    const cookies = signedIn.headers.getSetCookie().map((value) => value.split(";")[0]);
    assertEquals(cookies.length, 1);
    assertEquals((await adminViewer(withCookie(cookies[0]), store))?.id, "admin");

    // Removing it from the profile ends passkey sign-in.
    const form = new FormData();
    form.set("action", "remove-passkey");
    form.set("id", authenticator.id);
    const req = new Request(`${ORIGIN}/profile/sign-in`, {
      method: "POST",
      headers: { cookie },
      body: form,
    });
    const removed = await profileRoute.handlers.POST(
      { req, url: new URL(req.url), params: {} } as never,
    );
    assertEquals(removed.headers.get("location"), "/profile/sign-in?saved=passkey-removed");
    assertEquals(await store.listPasskeys(), []);

    // «Logg ut overalt» clears this device's cookies and ends every session.
    const everywhere = new FormData();
    everywhere.set("action", "sign-out-everywhere");
    const signOutReq = new Request(`${ORIGIN}/profile/sign-in`, {
      method: "POST",
      headers: { cookie },
      body: everywhere,
    });
    const signedOut = await profileRoute.handlers.POST(
      { req: signOutReq, url: new URL(signOutReq.url), params: {} } as never,
    );
    assertEquals(signedOut.headers.get("location"), "/");
    assertEquals(
      signedOut.headers.getSetCookie().map((value) => value.split(";")[0]),
      ["family_viewer=", "family_admin="],
    );
    assertEquals(await adminViewer(withCookie(cookies[0]), store), null);
    assertEquals(await adminViewer(withCookie(cookie), store), null);
  } finally {
    await closeStoreForTests();
    if (saved !== undefined) Deno.env.set("BASE_URL", saved);
  }
});

Deno.test("an emailed sign-in lands on the passkey offer until it is declined", async () => {
  try {
    const store = await getStore();
    await populateTestStore(store);

    /** Redeem a fresh emailed link for the admin; returns where it lands and the session cookie. */
    const emailSignIn = async (token: string) => {
      await store.upsertSignInLink({
        id: await hashToken(token),
        viewerId: "admin",
        kind: "email",
        email: "admin@example.com",
        epoch: 0,
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      const req = new Request(`${ORIGIN}/auth/login/${token}`, { method: "POST" });
      const res = await emailLinkRoute.handlers.POST(
        { req, url: new URL(req.url), params: { token } } as never,
      );
      assert(res instanceof Response);
      const session = res.headers.getSetCookie()[0].split(";")[0];
      return { location: res.headers.get("location"), session };
    };
    const offer = (method: "GET" | "POST", cookie = "") => {
      const req = new Request(`${ORIGIN}/login/passkey`, { method, headers: { cookie } });
      // Every case here answers with a redirect, never the rendered page.
      return offerRoute.handlers[method](
        { req, url: new URL(req.url), params: {} } as never,
      ) as Promise<Response>;
    };

    const first = await emailSignIn("first-link");
    assertEquals((await sessionViewer(withCookie(first.session), store))?.id, "admin");
    assertEquals(first.location, "/login/passkey");

    // The offer is for the signed-in only.
    assertEquals((await offer("GET")).headers.get("location"), "/login");
    assertEquals((await offer("POST")).headers.get("location"), "/login");

    // "Not now" goes on to the calendar and sticks for the next emailed sign-in.
    assertEquals((await offer("POST", first.session)).headers.get("location"), "/calendar/");
    assertEquals((await offer("GET", first.session)).headers.get("location"), "/calendar/");
    const second = await emailSignIn("second-link");
    assertEquals(second.location, "/calendar/");
  } finally {
    await closeStoreForTests();
  }
});
