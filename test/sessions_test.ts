import { adminViewer } from "../lib/admin_auth.ts";
import { cookieValue, SESSION_MAX_AGE_S } from "../lib/auth_cookies.ts";
import { hashToken } from "../lib/tokens.ts";
import {
  keepSession,
  sessionsOf,
  sessionViewer,
  signOut,
  startSession,
} from "../lib/viewer_auth.ts";
import { assert, assertEquals } from "./asserts.ts";
import { member, memoryStore, withCookie } from "./fixtures.ts";

const KARI = member("kari", "Kari");
const ADMIN = member("astrid", "Astrid", { isAdmin: true });

function setup() {
  return memoryStore([], [], [KARI, ADMIN]);
}

function html(status = 200): Response {
  return new Response("<p>hei</p>", {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

Deno.test("each device has its own session, and signing one out leaves the rest", async () => {
  const store = await setup();
  const phone = await startSession(store, KARI, "email", new Request("http://localhost/"));
  const tablet = await startSession(store, KARI, "email", new Request("http://localhost/"));
  assert(phone.cookie !== tablet.cookie);
  for (const attribute of ["HttpOnly", "SameSite=Lax", `Max-Age=${SESSION_MAX_AGE_S}`]) {
    assert(phone.cookie.includes(attribute), attribute);
  }

  await signOut(store, withCookie(phone.cookie));
  assertEquals(await sessionViewer(withCookie(phone.cookie), store), null);
  assertEquals((await sessionViewer(withCookie(tablet.cookie), store))?.id, "kari");

  // Signing in on a device replaces the session it had.
  await startSession(store, ADMIN, "email", withCookie(tablet.cookie));
  assertEquals(await sessionViewer(withCookie(tablet.cookie), store), null);
});

Deno.test("admin access follows the member, not the cookie", async () => {
  const store = await setup();
  const admin = withCookie("family_viewer=astrid");
  assertEquals((await adminViewer(admin, store))?.id, "astrid");
  assertEquals(await adminViewer(withCookie("family_viewer=kari"), store), null);
  assertEquals(await adminViewer(withCookie("family_admin=astrid"), store), null);
  await store.updateViewer("astrid", (viewer) => ({ ...viewer, isAdmin: false }));
  assertEquals(await adminViewer(admin, store), null);
});

Deno.test("a page visit starts the session's lifetime over; nothing else does", async () => {
  const store = await setup();
  const { cookie } = await startSession(store, KARI, "email", new Request("http://localhost/"));
  const request = withCookie(cookie);
  const id = await hashToken(cookie.split(";")[0].split("=")[1]);
  const cookiesAfter = async (response: Response, now?: Date, from = request) => {
    await keepSession(from, response, store, now);
    return response.headers.getSetCookie();
  };

  const later = new Date(Date.now() + 40 * 24 * 60 * 60_000);
  assertEquals(await cookiesAfter(html(), later), [cookie]);
  const session = (await store.getSession(id))!;
  assertEquals(session.lastSeenAt, later.toISOString());
  assertEquals(
    Date.parse(session.expiresAt) - later.getTime(),
    SESSION_MAX_AGE_S * 1000,
  );

  // Not signed in, an error page, a redirect or an API answer: nothing to keep.
  assertEquals(await cookiesAfter(html(), later, new Request("http://localhost/")), []);
  assertEquals(await cookiesAfter(html(404), later), []);
  assertEquals(
    await cookiesAfter(new Response(null, { status: 303, headers: { location: "/" } }), later),
    [],
  );
  assertEquals(await cookiesAfter(Response.json({ ok: true }), later), []);

  // A page that signs in or out keeps the last word.
  const signingOut = html();
  signingOut.headers.append("set-cookie", "family_viewer=; Max-Age=0");
  assertEquals(await cookiesAfter(signingOut, later), ["family_viewer=; Max-Age=0"]);
});

Deno.test("a cookie that can't be decoded counts as absent", async () => {
  const store = await setup();
  const request = withCookie("family_lang=%E0%A4%A; family_viewer=%");
  assertEquals(cookieValue(request, "family_lang"), null);
  assertEquals(cookieValue(request, "family_viewer"), null);
  assertEquals(await sessionViewer(request, store), null);
  const page = new Response("", { headers: { "content-type": "text/html" } });
  await keepSession(request, page, store);
  assertEquals(page.headers.getSetCookie(), []);
});

Deno.test("a session that has run out means signed out", async () => {
  const store = await setup();
  await store.updateSession(
    await hashToken("kari"),
    (session) => ({ ...session, expiresAt: new Date(Date.now() - 1000).toISOString() }),
  );
  assertEquals(await sessionViewer(withCookie("family_viewer=kari"), store), null);
  assertEquals(await sessionsOf(store, KARI), []);
});
