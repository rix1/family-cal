/** Joining and signing in, through the pages as the server sends them. */

import { App } from "fresh";
import { closeStoreForTests, getStore } from "../lib/db.ts";
import type { EmailMessage } from "../lib/email.ts";
import { t } from "../lib/i18n.ts";
import { createPersonalLink, requestEmailVerification, requestLogin } from "../lib/login.ts";
import { RateLimiter } from "../lib/rate_limit.ts";
import type { State } from "../utils.ts";
import { assert, assertEquals, assertStringIncludes } from "./asserts.ts";
import { addMember, member, populateTestStore } from "./fixtures.ts";
import { locationOf, type PageModule, SITE, type Visit, visit } from "./visit.ts";

Deno.env.set("KV_PATH", ":memory:");

const routes = {
  admin: await import("../routes/admin/index.tsx"),
  calendar: await import("../routes/calendar/index.tsx"),
  emailLink: await import("../routes/auth/login/[token].tsx"),
  invite: await import("../routes/invite/[token].tsx"),
  login: await import("../routes/login/index.tsx"),
  offer: await import("../routes/login/passkey.tsx"),
  personalLink: await import("../routes/view/[token].tsx"),
  print: await import("../routes/calendar/print.tsx"),
  profile: await import("../routes/profile/index.tsx"),
  recall: await import("../routes/recall/index.tsx"),
  verify: await import("../routes/auth/verify/[token].tsx"),
};
const adminMiddleware = (await import("../routes/admin/_middleware.ts")).default;

const KARI = "family_viewer=view-all";

const sessionOf = (response: Response) => response.headers.getSetCookie()[0].split(";")[0];

function pageTest(name: string, fn: () => Promise<void>) {
  Deno.test(name, async () => {
    try {
      const store = await getStore();
      await populateTestStore(store);
      await store.upsertInvite({
        token: "welcome",
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        isAdmin: false,
      });
      await fn();
    } finally {
      await closeStoreForTests();
    }
  });
}

/** Mail options that keep the mail, and a way to read the paths of the links in it. */
function mailbox() {
  const messages: EmailMessage[] = [];
  return {
    options: {
      baseUrl: SITE,
      sender: { send: (message: EmailMessage) => Promise.resolve(void messages.push(message)) },
      limiter: new RateLimiter({ windowMs: 60_000, max: 100 }),
    },
    links: () =>
      messages.flatMap((message) =>
        [...message.text.matchAll(/\/auth\/\S+/g)].map(([path]) => path)
      ),
  };
}

/** Kari asks for a sign-in link on her way to `next`; returns its path. */
async function mailedLink(next?: string): Promise<string> {
  const mail = mailbox();
  await requestLogin(await getStore(), "everyone@example.com", mail.options, next);
  return mail.links()[0];
}

// --- Joining ---

pageTest("mistakes on the join page are explained by the field, and nothing is lost", async () => {
  const response = await visit(routes.invite, "/invite/welcome", {
    form: [["name", "  "], ["email", "kari@@example"], ["groups", "dk"]],
  });
  assertEquals(response.status, 400);
  const html = await response.text();
  assertStringIncludes(html, t("invite.error.nameRequired"));
  assertStringIncludes(html, t("invite.error.invalidEmail"));
  assertStringIncludes(html, 'value="kari@@example"');
  const boxes = [...html.matchAll(/<input[^>]*name="groups"[^>]*>/g)].map(([box]) => box);
  assertEquals(
    boxes.map((box) => [box.match(/value="(\w+)"/)?.[1], /\schecked/.test(box)]),
    [["no", false], ["dk", true]],
  );
  // The first field to correct has focus and points to its explanation.
  const name = html.match(/<input[^>]*name="name"[^>]*>/)![0];
  assert(/\sautofocus/.test(name));
  assertStringIncludes(name, 'aria-invalid="true"');
  assertStringIncludes(name, 'aria-describedby="field-name-error field-name-hint"');
  assertStringIncludes(html, 'id="field-name-error"');

  const kept = await (await visit(routes.invite, "/invite/welcome", {
    form: [["name", "Åse Berg"], ["email", ""], ["groups", "gone"]],
  })).text();
  assertStringIncludes(kept, 'value="Åse Berg"');
  assertStringIncludes(kept, t("invite.error.invalidGroups"));
  assertEquals((await (await getStore()).listViewers()).length, 3, "nobody joined");
});

/** What a form where people choose whom to follow shows: whole or some, and the ticked boxes. */
function choice(html: string) {
  const ticked = [...html.matchAll(/<input[^>]*name="(family|groups|lists)"[^>]*>/g)]
    .filter(([box]) => /\schecked/.test(box))
    .map(([box, name]) => [name, box.match(/value="([^"]+)"/)![1]] as [string, string]);
  const family = ticked.filter(([name]) => name === "family").map(([, value]) => value);
  return { family, ticked };
}

pageTest("what someone follows is shown the way it is stored", async () => {
  const store = await getStore();
  const list = { label: "Odds folk", color: "slate", kind: "personal" as const, ownerId: "odd" };
  await store.setGroups([...await store.listGroups(), { ...list, key: "list-odd", listed: true }]);
  const untouched = await (await visit(routes.invite, "/invite/welcome")).text();
  assertEquals(choice(untouched).family, ["all"]);
  assert(!/<details[^>]*\sopen/.test(untouched), "the line above says what they get");

  // The whole family and a list, kept when there is something to correct.
  const wish: [string, string][] = [...choice(untouched).ticked, ["lists", "list-odd"]];
  const wrong = await visit(routes.invite, "/invite/welcome", { form: [["name", ""], ...wish] });
  const again = await wrong.text();
  assertEquals(choice(again).ticked, wish);
  assert(/<details[^>]*\sopen/.test(again), "the list is more than the line says");
  const joined = await visit(routes.invite, "/invite/welcome", {
    form: [["name", "Åse Berg"], ["email", "ase@example.com"], ...choice(again).ticked],
  });
  const stored = async () => {
    const all = await store.listViewers();
    const { follow, followLists } = all.find(({ name }) => name === "Åse Berg")!;
    return [follow, followLists];
  };
  assertEquals(await stored(), ["all", ["list-odd"]]);

  // Saving the profile without touching it changes nothing, whatever is new since.
  const cookie = sessionOf(joined);
  const profile = async () =>
    choice(await (await visit(routes.profile, "/profile/", { cookie })).text());
  const save = (form: [string, string][]) =>
    visit(routes.profile, "/profile/", { cookie, form: [["action", "groups"], ...form] });
  const shown = await profile();
  assertEquals(shown.family, ["all"]);
  await store.setGroups([
    ...await store.listGroups(),
    { key: "new", label: "Ny gren", color: "green" },
  ]);
  await save(shown.ticked);
  assertEquals(await stored(), ["all", ["list-odd"]]);

  // Every branch by name is a choice of its own, and is shown as that.
  await save([["family", "some"], ...(await profile()).ticked.slice(1)]);
  assertEquals(await stored(), [["dk", "list-odd", "new", "no"], undefined]);
  assertEquals((await profile()).family, ["some"]);

  // A list that is no longer shared is gone from the page, and saving still works.
  await save(wish);
  await store.updateGroups((all) =>
    all.map((group) => group.key === "list-odd" ? { ...group, listed: false } : group)
  );
  const { ticked } = await profile();
  assert(!ticked.some(([name]) => name === "lists"));
  assertEquals((await save(ticked)).status, 303);
  assertEquals(await stored(), ["all", undefined]);
});

pageTest("joining without an email first explains how to get back in", async () => {
  const joined = await visit(routes.invite, "/invite/welcome", {
    form: [["name", "Odd Berg"], ["email", ""], ["groups", "no"], ["groups", "dk"]],
  });
  assertEquals(joined.status, 303);
  const cookie = sessionOf(joined);
  const explanation = await visit(routes.offer, locationOf(joined)!, { cookie });
  const html = await explanation.text();
  assertStringIncludes(html, t("noEmail.title"));
  assertStringIncludes(html, t("noEmail.askInviter"));
  const onwards = await visit(routes.offer, locationOf(joined)!, { cookie, form: [] });
  assertEquals(locationOf(onwards), "/calendar/");

  const withEmail = await visit(routes.invite, "/invite/welcome", {
    form: [["name", "Åse Berg"], ["email", "ase@example.com"]],
  });
  assertEquals(locationOf(withEmail), "/calendar/");
});

/** What the form on a page sends along unseen. */
function hiddenForm(html: string): [string, string] {
  return ["form", html.match(/<input[^>]*name="form"[^>]*value="([^"]+)"/)![1]];
}

pageTest("pressing the join button twice makes one member, who gets in", async () => {
  const store = await getStore();
  await store.upsertInvite({
    ...(await store.getInvite("welcome"))!,
    token: "for-one",
    maxUses: 1,
  });
  const open = async () => hiddenForm(await (await visit(routes.invite, "/invite/for-one")).text());
  const id = await open();
  const press = (name: string, form = id, family = "some") =>
    visit(routes.invite, "/invite/for-one", {
      form: [form, ["name", name], ["family", family], ["groups", "no"]],
    });

  // At the same time, and once more after going back.
  const answers = [...await Promise.all([press("Odd Berg"), press("Odd Berg")])];
  answers.push(await press("Odd Berg"));
  assertEquals(answers.map(({ status }) => status), [303, 303, 303]);
  assertEquals((await store.listViewers()).filter(({ name }) => name === "Odd Berg").length, 1);
  const cookie = sessionOf(answers[2]);
  assertEquals((await visit(routes.profile, "/profile/", { cookie })).status, 200);

  // Someone else with the same name or on the same page is not let in as Odd.
  assertEquals((await press("Åse Berg")).status, 410);
  assertEquals((await press("Odd Berg", ["form", crypto.randomUUID()])).status, 410);
  // Going back to choose the whole family instead is not the same form again.
  assertEquals((await press("Odd Berg", id, "all")).status, 410);
});

pageTest("someone who has joined already is shown the way to the calendar", async () => {
  const html = await (await visit(routes.invite, "/invite/welcome", { cookie: KARI })).text();
  assertStringIncludes(html, t("invite.alreadyIn", { name: "Everyone" }));
  const fresh = await (await visit(routes.invite, "/invite/welcome")).text();
  assert(!fresh.includes(t("invite.openCalendar")));
});

pageTest("an invitation that can't be used says whom to ask", async () => {
  for (const attempt of [{}, { form: [["name", "Odd Berg"]] }] as Visit[]) {
    const response = await visit(routes.invite, "/invite/mistyped", attempt);
    assertEquals(response.status, 404);
    const html = await response.text();
    assertStringIncludes(html, t("invite.error.notFound"));
    assertStringIncludes(html, 'href="/login"');
  }
});

// --- Signed out ---

pageTest("signed-out visitors sign in first, and the page they wanted is remembered", async () => {
  const pages: [PageModule, string][] = [
    [routes.print, "/calendar/print?year=2027&remembrances=1"],
    [routes.profile, "/profile/"],
    [routes.recall, "/recall/"],
  ];
  for (const [module, path] of pages) {
    const response = await visit(module, path);
    assertEquals(response.status, 303);
    assertEquals(new URL(locationOf(response)!, SITE).searchParams.get("next"), path);
  }
  assertEquals(locationOf(await visit(routes.calendar, "/calendar/")), "/login");
  // A form comes back to its page, not to the posting of it.
  assertEquals(
    locationOf(await visit(routes.profile, "/profile/?saved=groups", { form: [] })),
    "/login?next=%2Fprofile%2F",
  );
});

pageTest("admin pages ask for sign-in first; scripts get a plain 401", async () => {
  const app = new App<State>().use(adminMiddleware).all("/*", () => new Response("in"));
  const ask = (init: RequestInit) =>
    app.handler()(new Request(`${SITE}/admin/viewers/?q=kari`, init));
  const signedOut = await ask({});
  assertEquals(locationOf(signedOut), "/login?next=%2Fadmin%2Fviewers%2F%3Fq%3Dkari");
  assertEquals((await ask({ method: "POST" })).status, 401);
  assertEquals(await (await ask({ headers: { cookie: KARI } })).text(), "in");
});

pageTest("the sign-in page sends signed-in members on, and only to our own pages", async () => {
  const landing = async (next: string) =>
    locationOf(
      await visit(routes.login, `/login?next=${encodeURIComponent(next)}`, { cookie: KARI }),
    );
  assertEquals(await landing("/recall/"), "/recall/");
  for (const next of ["//other.example", "/\\other.example", "https://other.example/", "/%2Fx"]) {
    assertEquals(await landing(next), "/calendar/");
    const html = await (await visit(routes.login, `/login?next=${encodeURIComponent(next)}`))
      .text();
    assertStringIncludes(html, 'action="/login"');
  }
});

// --- The sign-in page ---

pageTest("the answer is the same whether or not an address is registered", async () => {
  const answer = async (email: string) => {
    const response = await visit(routes.login, "/login", { form: [["email", email]] });
    assertEquals(response.status, 200);
    return (await response.text()).replaceAll(email, "ADDRESS");
  };
  const known = await answer("everyone@example.com");
  assertStringIncludes(known, t("login.sent.title"));
  assertEquals(await answer("nobody-here@example.com"), known);
});

pageTest("something that can't be an address is said so, and kept", async () => {
  const response = await visit(routes.login, "/login?next=%2Frecall%2F", {
    form: [["email", "kari example.com"]],
  });
  assertEquals(response.status, 400);
  const html = await response.text();
  assertStringIncludes(html, t("login.error.email"));
  assertStringIncludes(html, 'value="kari example.com"');
  assertStringIncludes(html, 'action="/login?next=%2Frecall%2F"');
});

pageTest("asking for a link stores where it should lead", async () => {
  await visit(routes.login, "/login?next=%2Frecall%2F", {
    form: [["email", "everyone@example.com"]],
  });
  // The page doesn't wait for the mail, so neither does it tell when it is ready.
  const store = await getStore();
  let next: string | undefined;
  for (let i = 0; i < 100 && !next; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    next = (await store.listSignInLinks())[0]?.next;
  }
  assertEquals(next, "/recall/");
});

// --- Links ---

pageTest("a mailed link leads on to the page they wanted, on any device", async () => {
  const link = await mailedLink("/calendar/print?year=2027");
  const asked = await (await visit(routes.emailLink, link)).text();
  assertStringIncludes(asked, t("signIn.confirm.title", { name: "Everyone" }));
  assert(!asked.includes("byttes det til"), "nobody to switch from");

  const signedIn = await visit(routes.emailLink, link, { form: [] });
  const offer = locationOf(signedIn)!;
  assert(offer.startsWith("/login/passkey?next="));
  const onwards = await visit(routes.offer, offer, { cookie: sessionOf(signedIn), form: [] });
  assertEquals(locationOf(onwards), "/calendar/print?year=2027");
  // The offer has been answered, so the next link goes straight there.
  const again = await visit(routes.emailLink, await mailedLink("/recall/"), { form: [] });
  assertEquals(locationOf(again), "/recall/");
});

pageTest(
  "pressing the button of a mailed link twice signs in, but the link still works once",
  async () => {
    const link = await mailedLink("/recall/");
    const form = [hiddenForm(await (await visit(routes.emailLink, link)).text())];
    const [first, second] = [
      await visit(routes.emailLink, link, { form }),
      await visit(routes.emailLink, link, { form }),
    ];
    assertEquals([first.status, second.status], [303, 303]);
    assertEquals(sessionOf(second), sessionOf(first));
    const elsewhere: [string, string][] = [["form", crypto.randomUUID()]];
    assertEquals((await visit(routes.emailLink, link, { form: elsewhere })).status, 410);
    assertEquals((await visit(routes.emailLink, link)).status, 410);
  },
);

pageTest("a stored address is checked again when the link is used", async () => {
  const link = await mailedLink("//other.example/");
  const signedIn = await visit(routes.emailLink, link, { form: [] });
  assertEquals(locationOf(signedIn), "/login/passkey");
});

pageTest("signing in on a device that is someone else's says that it switches", async () => {
  const cookie = "family_viewer=view-dk";
  const html = await (await visit(routes.emailLink, await mailedLink(), { cookie })).text();
  assertStringIncludes(
    html,
    t("signIn.confirm.switch", { current: "Danish family", name: "Everyone" }),
  );
});

pageTest("a dead link offers a new one right there, or lets its owner in", async () => {
  const link = await mailedLink("/recall/");
  const cookie = sessionOf(await visit(routes.emailLink, link, { form: [] }));
  for (const attempt of [{}, { form: [] }] as Visit[]) {
    const dead = await visit(routes.emailLink, link, attempt);
    assertEquals(dead.status, 410);
    const html = await dead.text();
    assertStringIncludes(html, t("login.dead.email"));
    assertStringIncludes(html, 'action="/login?next=%2Frecall%2F"');
    assertStringIncludes(html, 'name="email"');
  }
  assertEquals(locationOf(await visit(routes.emailLink, link, { cookie })), "/recall/");

  const unknown = await visit(routes.personalLink, "/view/unknown");
  assertEquals(unknown.status, 410);
  assertStringIncludes(await unknown.text(), t("login.dead.personal"));
});

pageTest("a link of one kind doesn't open the page of the other", async () => {
  const store = await getStore();
  const kari = (await store.getViewer("view-all"))!;
  const personal = (await createPersonalLink(store, kari, SITE, "Admin")).split("/view/")[1];
  const response = await visit(routes.emailLink, `/auth/login/${personal}`, { form: [] });
  assertEquals(response.status, 410);
  assertEquals(response.headers.getSetCookie(), []);
});

pageTest("a confirmation link opened twice still says the address is confirmed", async () => {
  const store = await getStore();
  await addMember(store, member("ase", "Åse Berg", { email: "ase@example.com" }));
  const mail = mailbox();
  const ase = (await store.getViewer("ase"))!;
  await requestEmailVerification(store, ase, mail.options);
  await requestEmailVerification(store, ase, mail.options);
  const [first] = mail.links();

  const profile = await (await visit(routes.profile, "/profile/", { cookie: "family_viewer=ase" }))
    .text();
  assertStringIncludes(profile, t("profile.emailVerify.send"));

  // Dead before the address is confirmed: ask for a new one from the same page.
  const dead = await visit(routes.verify, "/auth/verify/unknown", { cookie: "family_viewer=ase" });
  assertEquals(dead.status, 410);
  assertStringIncludes(await dead.text(), 'value="verify-email"');
  const signedOut = await visit(routes.verify, "/auth/verify/unknown");
  assertStringIncludes(await signedOut.text(), 'href="/profile/"');

  for (const attempt of [{ form: [] }, {}, { form: [] }] as Visit[]) {
    const done = await visit(routes.verify, first, attempt);
    assertEquals(done.status, 200);
    assertStringIncludes(await done.text(), t("verifyEmail.done.title"));
  }
});

pageTest(
  "mail is only promised to a confirmed address, and signing out needs a way back",
  async () => {
    const store = await getStore();
    await store.updateStages(() => ({ newsletter: "everyone" }));
    await addMember(store, member("odd", "Odd Berg"));
    await addMember(store, member("ase", "Åse Berg", { email: "ase@example.com" }));
    const profileOf = async (id: string) =>
      await (await visit(routes.profile, "/profile/", { cookie: `family_viewer=${id}` })).text();

    const odd = await profileOf("odd");
    assert(!odd.includes('value="subscribe"'));
    assertStringIncludes(odd, t("profile.reminders.noEmail"));
    assertStringIncludes(odd, t("profile.signOutAll.noWayBack"));

    const ase = await profileOf("ase");
    assert(!ase.includes('value="subscribe"'));
    assert(!ase.includes(t("profile.newsletter.sentTo", { email: "ase@example.com" })));
    assertStringIncludes(ase, t("profile.reminders.unconfirmed", { email: "ase@example.com" }));
    assert(!ase.includes(t("profile.signOutAll.noWayBack")));

    await store.updateViewer("ase", (current) => ({
      ...current,
      emailVerifiedAt: new Date().toISOString(),
    }));
    const confirmed = await profileOf("ase");
    assertStringIncludes(confirmed, 'value="subscribe"');
    assertStringIncludes(confirmed, t("profile.newsletter.sentTo", { email: "ase@example.com" }));
  },
);
