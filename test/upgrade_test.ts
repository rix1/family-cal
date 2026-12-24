import { feedOptionsForViewer } from "../lib/feed.ts";
import { ownPersonalGroup } from "../lib/groups.ts";
import { findSignInLink, redeemSignInLink } from "../lib/login.ts";
import { mailAddress, membersByEmail, viewerByFeedToken } from "../lib/members.ts";
import { passkeysFor } from "../lib/passkeys.ts";
import { Store } from "../lib/store.ts";
import { hashToken } from "../lib/tokens.ts";
import { requireCurrentSchema, SchemaError, upgradeSchema } from "../lib/upgrade.ts";
import { adminViewer } from "../lib/admin_auth.ts";
import { keepSession, sessionViewer } from "../lib/viewer_auth.ts";
import { assert, assertEquals, assertRejects } from "./asserts.ts";
import { withCookie } from "./fixtures.ts";

/** Every token below, so a test can look for leftovers. */
const TOKENS = ["kari-token", "kari-old-token", "odd-token", "emil-token", "gone-token"];

/** A database the way the app wrote it before members had ids. */
async function oldDatabase(path = ":memory:"): Promise<Deno.Kv> {
  const kv = await Deno.openKv(path);
  const viewer = (token: string, fields: Record<string, unknown>) =>
    kv.set(["viewers", token], { token, groups: ["no"], isAdmin: false, ...fields });
  // Kari signed out everywhere once, which left an expired copy behind.
  await viewer("kari-old-token", {
    name: "Kari",
    email: "kari@example.com",
    feedToken: "kari-feed",
    expiredAt: "2026-05-01T00:00:00.000Z",
  });
  await viewer("kari-token", {
    name: "Kari",
    email: "Kari@example.com",
    groups: ["no", "p-kari"],
    isAdmin: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    feedToken: "kari-feed",
    locale: "en",
    newsletter: {
      email: "kari@example.com",
      subscribedAt: "2026-02-01T00:00:00.000Z",
      updatedAt: "2026-02-02T00:00:00.000Z",
    },
    welcomedAt: "2026-01-02T00:00:00.000Z",
    passkeyOfferDeclinedAt: "2026-01-03T00:00:00.000Z",
  });
  // Odd is from before calendar addresses had a token of their own.
  await viewer("odd-token", { name: "Odd", email: "odd@example.com", groups: [] });
  // Emil's access was taken away, and an old one had no email at all.
  await viewer("emil-token", {
    name: "Emil",
    email: "emil@example.com",
    feedToken: "emil-feed",
    expiredAt: "2026-04-01T00:00:00.000Z",
  });
  await kv.set(["groups"], [
    { key: "no", label: "Norsk gren", color: "blue" },
    {
      key: "p-kari",
      label: "Karis folk",
      color: "teal",
      kind: "personal",
      owner: "kari@example.com",
      listed: false,
    },
  ]);
  await kv.set(["people", "halvor"], {
    id: "halvor",
    name: "Halvor",
    born: "1990-06-15",
    died: null,
    affiliation: "p-kari",
    notes: "",
  });
  await kv.set(["passkeys", "credential"], {
    id: "credential",
    email: "kari@example.com",
    userHandle: "handle",
    publicKey: "key",
    counter: 0,
    label: "iPhone",
    createdAt: "2026-03-01T00:00:00.000Z",
  });
  await kv.set(["passkeys", "orphan"], {
    id: "orphan",
    email: "nobody@example.com",
    userHandle: "handle-2",
    publicKey: "key",
    counter: 0,
    label: "",
    createdAt: "2026-03-01T00:00:00.000Z",
  });
  await kv.set(["login_tokens", "used-login"], {
    token: "used-login",
    email: "kari@example.com",
    viewerToken: "kari-token",
    createdAt: "2026-03-01T00:00:00.000Z",
    expiresAt: "2026-03-01T00:30:00.000Z",
    usedAt: "2026-03-01T00:10:00.000Z",
  });
  await kv.set(["login_tokens", "unused-login"], {
    token: "unused-login",
    email: "odd@example.com",
    viewerToken: "odd-token",
    createdAt: "2026-03-01T00:00:00.000Z",
    expiresAt: "2026-03-01T00:30:00.000Z",
  });
  await kv.set(["feed_activity", "odd-token"], {
    feedToken: "odd-token",
    firstFetchAt: "2026-03-01T00:00:00.000Z",
    lastServed: { at: "2026-03-01T00:00:00.000Z", etag: '"a"' },
    agents: {},
  });
  await kv.set(["feature_stages"], { newsletter: "everyone" });
  await kv.set(["newsletter_drafts", "june"], {
    id: "june",
    segment: "no+p-kari",
    deliveries: [{ name: "Kari", email: "kari@example.com", status: "sent" }],
  });
  await kv.set(["audit", "1"], {
    at: "2026-03-01T00:00:00.000Z",
    actor: "Kari",
    action: "login_link",
    targetId: "kari-token",
    detail: "Signed in",
  });
  await kv.set(["audit", "2"], {
    at: "2026-03-02T00:00:00.000Z",
    actor: "Astrid",
    action: "expire_viewer",
    targetId: "gone-token",
    detail: "Expired Astrid",
  });
  await kv.set(["audit", "3"], {
    at: "2026-03-03T00:00:00.000Z",
    actor: "Kari",
    action: "update",
    targetId: "halvor",
    detail: "Halvor",
  });
  return kv;
}

async function contents(kv: Deno.Kv): Promise<{ key: Deno.KvKey; value: unknown }[]> {
  const entries = await Array.fromAsync(kv.list({ prefix: [] }));
  return entries.map(({ key, value }) => ({ key, value }));
}

Deno.test("upgrade: members keep their sign-ins, links, calendars, passkeys and lists", async () => {
  const kv = await oldDatabase();
  await upgradeSchema(kv);
  const store = new Store(kv);

  // One record per person, and nobody lost.
  const viewers = await store.listViewers();
  assertEquals(viewers.map((viewer) => viewer.name).sort(), ["Emil", "Kari", "Odd"]);
  const kari = (await sessionViewer(withCookie("family_viewer=kari-token"), store))!;
  assertEquals(kari.name, "Kari");
  assert(!TOKENS.includes(kari.id));
  assertEquals(kari.isAdmin, true);
  assertEquals((await adminViewer(withCookie("family_viewer=kari-token"), store))?.id, kari.id);
  assertEquals(kari.locale, "en");
  assertEquals(kari.welcomedAt, "2026-01-02T00:00:00.000Z");
  assertEquals(kari.passkeyOfferDeclinedAt, "2026-01-03T00:00:00.000Z");
  assertEquals(await sessionViewer(withCookie("family_viewer=kari-old-token"), store), null);
  assertEquals(await sessionViewer(withCookie("family_viewer=emil-token"), store), null);

  // A link kept as a bookmark still signs in, giving that device its own session.
  const { cookie } = await redeemSignInLink(
    store,
    "kari-token",
    new Request("http://localhost/view/kari-token"),
  );
  assertEquals((await sessionViewer(withCookie(cookie), store))?.id, kari.id);
  assertEquals(await findSignInLink(store, "emil-token"), null);

  // Calendar subscriptions, including one that used the old shared token.
  assertEquals((await viewerByFeedToken(store, "kari-feed"))?.id, kari.id);
  const odd = (await viewerByFeedToken(store, "odd-token"))!;
  assertEquals(odd.name, "Odd");
  assert(odd.feedToken !== "odd-token");
  assertEquals((await store.getFeedActivity(odd.feedToken))?.feedToken, odd.feedToken);

  // What they follow, their own list, and their mail.
  const groups = await store.listGroups();
  assertEquals(kari.follow, ["no", "p-kari"]);
  assertEquals(odd.follow, []);
  assertEquals(ownPersonalGroup(groups, kari)?.label, "Karis folk");
  assertEquals(feedOptionsForViewer(kari, groups).groups, ["no", "p-kari"]);
  assertEquals(feedOptionsForViewer(odd, groups).groups, []);
  assertEquals((await store.getPerson("halvor"))?.affiliation, "p-kari");
  assertEquals((await membersByEmail(store, "kari@example.com")).map((v) => v.id), [kari.id]);
  assertEquals(mailAddress(kari), "kari@example.com");
  assertEquals(mailAddress(odd), null);
  assertEquals(kari.newsletter, {
    subscribedAt: "2026-02-01T00:00:00.000Z",
    updatedAt: "2026-02-02T00:00:00.000Z",
  });

  assertEquals((await passkeysFor(store, kari)).map((passkey) => passkey.id), ["credential"]);
  assertEquals(await store.getPasskey("orphan"), null);
});

Deno.test("upgrade: no old token is left readable", async () => {
  const kv = await oldDatabase();
  await upgradeSchema(kv);
  const left = JSON.stringify(await contents(kv));
  for (const token of [...TOKENS, "used-login", "unused-login"]) {
    assert(!left.includes(token), `${token} is still in the database`);
  }
  const audit = await new Store(kv).listAudit();
  assertEquals(audit.length, 3);
  assertEquals(audit.find((entry) => entry.action === "update")?.targetId, "halvor");
});

Deno.test("upgrade: launch stages, newsletter issues and people are left as they were", async () => {
  const kv = await oldDatabase();
  const untouched = async () =>
    (await contents(kv)).filter(({ key }) =>
      ["feature_stages", "newsletter_drafts", "people"].includes(String(key[0]))
    );
  const before = await untouched();
  assertEquals(before.length, 3);
  await upgradeSchema(kv);
  assertEquals(await untouched(), before);
});

Deno.test("upgrade: running it again changes nothing", async () => {
  const kv = await oldDatabase();
  await upgradeSchema(kv);
  const once = await contents(kv);
  await upgradeSchema(kv);
  assertEquals(await contents(kv), once);
});

Deno.test("upgrade: an interrupted run can simply be started again", async () => {
  const kv = await oldDatabase();
  // The process dies just before the commit: everything else has happened.
  const dying = new Proxy(kv, {
    get(target, name) {
      if (name !== "atomic") {
        const value = Reflect.get(target, name);
        return typeof value === "function" ? value.bind(target) : value;
      }
      return () => {
        const commit = target.atomic();
        commit.commit = () => Promise.reject(new Error("crashed"));
        return commit;
      };
    },
  });
  await assertRejects(() => upgradeSchema(dying));
  await assertRejects(() => requireCurrentSchema(kv));

  await upgradeSchema(kv);
  const store = new Store(kv);
  const kari = (await sessionViewer(withCookie("family_viewer=kari-token"), store))!;
  // Including what was learned from records the first attempt got rid of.
  assertEquals(mailAddress(kari), "kari@example.com");
  const targets = (await store.listAudit()).map((entry) => entry.targetId);
  assertEquals(targets.includes(kari.id), true);
  assertEquals((await store.listViewers()).length, 3);
});

Deno.test("upgrade: two servers starting at once upgrade it once", async () => {
  const kv = await oldDatabase();
  await Promise.all([upgradeSchema(kv), upgradeSchema(kv)]);
  const store = new Store(kv);
  assertEquals((await store.listViewers()).length, 3);
  assert(await sessionViewer(withCookie("family_viewer=kari-token"), store));
});

Deno.test("only the server upgrades; everything else refuses until it is done", async () => {
  const dir = await Deno.makeTempDir();
  try {
    const path = `${dir}/kv.sqlite3`;
    const kv = await oldDatabase(path);
    const refusal = await Store.open(path).then(() => null, (error) => error);
    assert(refusal instanceof SchemaError);
    assert(refusal.message.includes("start the server"));

    // A script starting while the upgrade runs is refused, or finds it finished.
    const upgrading = Store.open(path, { upgrade: true });
    let refused = 0;
    for (let done = false; !done;) {
      const script = await Store.open(path).catch((error) => {
        assert(error instanceof SchemaError, String(error));
        refused++;
        return null;
      });
      if (!script) continue;
      assertEquals((await script.listViewers()).length, 3);
      script.close();
      done = true;
    }
    assert(refused > 0, "expected to meet the upgrade under way");
    (await upgrading).close();
    kv.close();
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("a new database is current, and one from a newer version is refused", async () => {
  const empty = await Deno.openKv(":memory:");
  await requireCurrentSchema(empty);
  await empty.set(["people", "x"], {});
  await requireCurrentSchema(empty);

  await empty.set(["schema_version"], 999);
  for (const open of [requireCurrentSchema, upgradeSchema]) {
    const refusal = await open(empty).then(() => null, (error) => error);
    assert(refusal instanceof SchemaError);
  }
});

Deno.test("a carried-over sign-in becomes the device's own on its next visit", async () => {
  const kv = await oldDatabase();
  await upgradeSchema(kv);
  const store = new Store(kv);
  const request = new Request("http://localhost/calendar/", {
    headers: { cookie: "family_viewer=kari-token; family_admin=kari-token" },
  });
  const page = new Response("", { headers: { "content-type": "text/html" } });
  await keepSession(request, page, store);

  const cookies = page.headers.getSetCookie();
  assert(cookies.some((value) => value.startsWith("family_admin=;")));
  const own = cookies.find((value) => value.startsWith("family_viewer="))!;
  assert(!own.includes("kari-token"));
  assertEquals((await sessionViewer(withCookie(own), store))?.name, "Kari");
  // Her other devices still get theirs when they next visit.
  assert(await store.getSession(await hashToken("kari-token")));
});
