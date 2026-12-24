/**
 * Below "everyone", members outside the newsletter's launch stage must see no
 * trace of it. These tests render the real pages in both languages, so new copy
 * that mentions the newsletter without asking the flag fails here.
 */

import { App } from "fresh";
import { type ComponentType, h } from "preact";
import { WelcomeTour } from "../islands/WelcomeTour.tsx";
import { closeStoreForTests, getStore } from "../lib/db.ts";
import { EmailRefusedError } from "../lib/email.ts";
import { setFlagStage, type Stage } from "../lib/flags.ts";
import { type Locale, setLocale } from "../lib/i18n.ts";
import { createIssue } from "../lib/newsletter.ts";
import { resumeSend, sendIssue } from "../lib/newsletter_send.ts";
import { unsubscribeUrl } from "../lib/newsletter_unsubscribe.ts";
import type { State } from "../utils.ts";
import en from "../translations/en.json" with { type: "json" };
import nb from "../translations/nb.json" with { type: "json" };
import { assert, assertEquals, assertRejects, assertStringIncludes } from "./asserts.ts";
import { populateTestStore, TEST_PEOPLE } from "./fixtures.ts";

Deno.env.set("KV_PATH", ":memory:");
Deno.env.set("BASE_URL", "https://cal.example.com");
Deno.env.set("LINK_SECRET", "only-for-tests-0123456789-abcdefghij");

const routes = {
  about: await import("../routes/about.tsx"),
  calendar: await import("../routes/calendar/index.tsx"),
  example: await import("../routes/newsletter/example.tsx"),
  features: await import("../routes/admin/features/index.tsx"),
  invite: await import("../routes/invite/[token].tsx"),
  login: await import("../routes/login/index.tsx"),
  profile: await import("../routes/profile/index.tsx"),
  unsubscribe: await import("../routes/newsletter/unsubscribe.tsx"),
};
const admin = {
  list: await import("../routes/admin/newsletters/index.tsx"),
  issue: await import("../routes/admin/newsletters/[id].tsx"),
};
const welcomeApi = await import("../routes/api/welcome.ts");

const TRACE = /nyhetsbrev|månedsbrev|månedlig|newsletter|monthly/i;
const MEMBER = "family_viewer=view-all";
const ADMIN = "family_viewer=admin";
const LOCALES: Locale[] = ["nb", "en"];

function gateTest(name: string, fn: () => Promise<void>) {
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
      setLocale("nb");
      await closeStoreForTests();
    }
  });
}

async function stage(stage: Stage): Promise<void> {
  await setFlagStage(await getStore(), "newsletter", stage, "Kari");
}

interface PageModule {
  handler?: unknown;
  handlers?: unknown;
  default: unknown;
}

type Handler = (ctx: unknown) => Promise<Response | { data: unknown }>;

interface RenderOptions {
  cookie?: string;
  locale?: Locale;
  params?: Record<string, string>;
}

/** The page as the server would send it, without the shared shell around it. */
async function render(module: PageModule, path: string, options: RenderOptions = {}) {
  const headers = new Headers(options.cookie ? { cookie: options.cookie } : {});
  const app = new App<State>().get("/*", async (ctx) => {
    setLocale(options.locale ?? "nb");
    const handlers = (module.handlers ?? module.handler) as { GET?: Handler } | undefined;
    const result = handlers?.GET
      ? await handlers.GET({
        req: new Request(ctx.req.url, { headers }),
        url: ctx.url,
        params: options.params ?? {},
        state: { locale: options.locale ?? "nb" },
      })
      : { data: undefined };
    if (result instanceof Response) return result;
    const Page = module.default as ComponentType<Record<string, unknown>>;
    return ctx.render(h(Page, { data: result.data, url: ctx.url }));
  });
  const response = await app.handler()(new Request(`http://localhost${path}`));
  assertEquals(response.status, 200, `${path} did not render`);
  return await response.text();
}

const PAGES: [PageModule, string, RenderOptions][] = [
  [routes.calendar, "/calendar/", { cookie: MEMBER }],
  [routes.profile, "/profile/", { cookie: MEMBER }],
  // The confirmation of signing up must not show either, whatever the address says.
  [routes.profile, "/profile/?saved=subscribed", { cookie: MEMBER }],
  [routes.profile, "/profile/?saved=unsubscribed", { cookie: MEMBER }],
  [routes.about, "/about", { cookie: MEMBER }],
  [routes.about, "/about", {}],
  [routes.login, "/login", {}],
  [routes.invite, "/invite/welcome", { params: { token: "welcome" } }],
];

function trace(html: string): string | undefined {
  const at = html.search(TRACE);
  return at < 0 ? undefined : html.slice(Math.max(0, at - 60), at + 60);
}

for (const at of ["off", "admins"] as const) {
  gateTest(`at ${at}, members and visitors see no trace of the newsletter`, async () => {
    await stage(at);
    for (const locale of LOCALES) {
      for (const [module, path, options] of PAGES) {
        const found = trace(await render(module, path, { ...options, locale }));
        assert(found === undefined, `${path} (${locale}) mentions it: …${found}…`);
      }
    }
  });
}

gateTest("the check above can tell: at everyone, the same pages do mention it", async () => {
  await stage("everyone");
  for (const locale of LOCALES) {
    for (const [module, path, options] of PAGES) {
      if (path === "/login") continue; // says nothing about it at any stage
      const html = await render(module, path, { ...options, locale });
      assert(trace(html), `${path} (${locale}) should mention it`);
    }
  }
});

gateTest("at admins, an admin has the newsletter; at off, not even an admin", async () => {
  await stage("admins");
  assert(trace(await render(routes.profile, "/profile/", { cookie: ADMIN })));
  assert(trace(await render(routes.calendar, "/calendar/", { cookie: ADMIN })));
  await stage("off");
  for (const [module, path] of PAGES.slice(0, 5)) {
    const found = trace(await render(module, path, { cookie: ADMIN }));
    assert(found === undefined, `${path} mentions it to an admin: …${found}…`);
  }
});

gateTest("the welcome tour drops the step about the monthly email", async () => {
  const steps = async (subscribed?: boolean) => {
    const app = new App<State>().get("/", (ctx) =>
      ctx.render(h(WelcomeTour, {
        viewerName: "Astrid",
        feedUrl: "https://example.com/cal/x.ics",
        hasEmail: true,
        offerPasskey: false,
        subscribed,
        groups: {},
        followedGroups: [],
      })));
    const html = await (await app.handler()(new Request("http://localhost/"))).text();
    return Number(html.match(/sr-only[^>]*>\D*\d+\D+(\d+)/)?.[1]);
  };
  const all = await steps(false);
  assert(all > 1);
  assertEquals(await steps(undefined), all - 1);

  // And the calendar page leaves `subscribed` out for a member at admins.
  await stage("admins");
  const data = async (cookie: string) => {
    const result = await routes.calendar.handlers.GET(
      {
        req: new Request("http://localhost/calendar/", { headers: { cookie } }),
        url: new URL("http://localhost/calendar/"),
      } as never,
    );
    assert(!(result instanceof Response));
    return result.data.subscribed;
  };
  assertEquals(await data(MEMBER), undefined);
  assertEquals(await data(ADMIN), false);
});

gateTest("members outside the stage cannot sign up or open the example", async () => {
  const store = await getStore();
  await stage("admins");
  const signUp = () =>
    welcomeApi.handler.POST(
      {
        req: new Request("http://localhost/api/welcome", {
          method: "POST",
          headers: { cookie: MEMBER },
          body: JSON.stringify({ action: "subscribe" }),
        }),
      } as never,
    );
  const refused = await signUp();
  assertEquals(refused.status, 400);
  assertEquals(await refused.json(), { error: "unknown action" });
  for (const action of ["subscribe", "unsubscribe"]) {
    const body = new FormData();
    body.set("action", action);
    const request = new Request("http://localhost/profile/", {
      method: "POST",
      headers: { cookie: MEMBER },
      body,
    });
    await assertRejects(() => routes.profile.handlers.POST({ req: request } as never));
  }
  assertEquals((await store.getViewer("view-all"))?.newsletter, undefined);

  const example = (cookie: string) =>
    routes.example.handlers.GET(
      {
        req: new Request("http://localhost/newsletter/example", { headers: { cookie } }),
        state: { locale: "nb" },
      } as never,
    );
  const error = await example(MEMBER).then(() => null, (error) => error);
  assertEquals(error.status, 404);
  // The same words as any other unknown page.
  assertEquals(error.message, nb["error.notFound.message"]);
  await example(ADMIN);

  await stage("everyone");
  assertEquals((await signUp()).status, 200);
  await example(MEMBER);
});

gateTest("a sign-up that fails says why in the reader's language", async () => {
  const store = await getStore();
  await stage("everyone");
  await store.updateViewer("view-all", (viewer) => ({ ...viewer, email: "ikke en adresse" }));
  for (const [locale, table] of [["nb", nb], ["en", en]] as const) {
    const body = new FormData();
    body.set("action", "subscribe");
    const req = new Request("http://localhost/profile/", {
      method: "POST",
      headers: { cookie: MEMBER },
      body,
    });
    const error = await routes.profile.handlers.POST({ req, state: { locale } } as never)
      .then(() => null, (error) => error);
    assertEquals([error?.status, error?.message], [400, table["validation.email"]]);
  }
});

gateTest("the example issue is made up, and never shows stored drafts or people", async () => {
  const store = await getStore();
  await stage("everyone");
  await store.createNewsletterIssue({
    id: "2099-01",
    month: "2099-01",
    subject: "Hemmelig utkast",
    title: "Hemmelig utkast",
    intro: "Ikke sendt ennå",
    createdAt: "2099-01-01T00:00:00Z",
    updatedAt: "2099-01-01T00:00:00Z",
    status: "draft",
  });
  await store.upsertPerson({
    ...TEST_PEOPLE[0],
    id: "x",
    name: "Lagret Person",
    born: "1990-06-02",
  });
  const html = await render(routes.example, "/newsletter/example", { cookie: MEMBER });
  assertStringIncludes(html, "Jordbær og lyse kvelder");
  assert(!/Hemmelig|Ikke sendt|Lagret Person/.test(html), "the example must be static");
  // The real list format, with every kind of line in it.
  const lines = [
    "Emil fyller 8 år",
    "Astrid fyller 80 år",
    "Halvor har bursdag",
    "Odd forlot oss",
    "Kari og Halvor (bryllup)",
  ];
  for (const line of lines) assertStringIncludes(html, line);

  const english = await render(routes.example, "/newsletter/example", {
    cookie: MEMBER,
    locale: "en",
  });
  assertStringIncludes(english, "Emil turns 8");
  assert(!english.includes("fyller"), "the example follows the reader's language");
});

gateTest("the admin pages show a draft, one being sent and one that is sent", async () => {
  const store = await getStore();
  await stage("everyone");
  await store.updateViewer("view-all", (viewer) => ({
    ...viewer,
    newsletter: { subscribedAt: "2026-01-01", updatedAt: "2026-01-01" },
  }));
  const id = "2026-01"; // Henrik died in January, so there is something to send
  await createIssue(store, { year: 2026, month: 1 }, "Kari");
  const open = () =>
    render(admin.issue, `/admin/newsletters/${id}`, { cookie: ADMIN, params: { id } });
  const draft = await open();
  assertStringIncludes(draft, "Send to 1");
  assertStringIncludes(draft, "everyone@example.com");

  const refuse = { send: () => Promise.reject(new EmailRefusedError("mailbox full")) };
  await sendIssue(store, id, "Kari", refuse);
  const partly = await open();
  assertStringIncludes(partly, "mailbox full");
  assertStringIncludes(partly, "Send to the rest");
  assert(!partly.includes("Delete"), "what was sent, even partly, stays");

  await resumeSend(store, id, "Kari", { send: () => Promise.resolve() });
  const sent = await open();
  assert(!sent.includes("Send to the rest") && !sent.includes("Delete"));
  const list = await render(admin.list, "/admin/newsletters/", { cookie: ADMIN });
  assertStringIncludes(list, `/admin/newsletters/${id}`);
  assert(!list.includes("Henrik"));
});

gateTest("whoever holds an unsubscribe link gets a page with a button, at any stage", async () => {
  await stage("off");
  const { pathname, search } = new URL(
    await unsubscribeUrl((await (await getStore()).getViewer("view-all"))!),
  );
  for (const [locale, table] of [["nb", nb], ["en", en]] as const) {
    const html = await render(routes.unsubscribe, `${pathname}${search}`, { locale });
    assertStringIncludes(html, table["newsletter.unsubscribe.button"]);
    assert(/<form[^>]*method="post"/i.test(html), "the button posts");
  }
});

gateTest("the admin page says who sees what, and switches the stage", async () => {
  const store = await getStore(); // two members and one admin
  const html = await render(routes.features, "/admin/features/", { cookie: ADMIN });
  assertStringIncludes(html, "None of the 3 members see it");
  assertStringIncludes(html, "Only the 1 admin can see and get it; the other 2 members see no");
  assertStringIncludes(html, "All 3 members can see it");

  const post = (cookie: string, stage: string) => {
    const body = new FormData();
    body.set("flag", "newsletter");
    body.set("stage", stage);
    const req = new Request("http://localhost/admin/features/", {
      method: "POST",
      headers: { cookie },
      body,
    });
    return routes.features.handlers.POST({ req } as never);
  };
  await assertRejects(() => post("family_viewer=view-all", "everyone"), "members cannot switch");
  await assertRejects(() => post(ADMIN, "sometimes"), "unknown stages are refused");
  assertEquals(await store.getStages(), {});
  const saved = await post(ADMIN, "everyone");
  assert(saved instanceof Response);
  assertEquals(saved.status, 303);
  assertEquals(await store.getStages(), { newsletter: "everyone" });
  assertEquals((await store.listAudit(1))[0].actor, "Family admin");
});

Deno.test("copy that mentions the newsletter says so in its key", () => {
  // Pages pick `x.newsletter` over `x` when the flag covers the reader, so a
  // plain key that mentions it would show to people who should not know.
  const allowed =
    /newsletter|monthlyEmail|about\.ways\.email|checklist\.email|tour\.email|subscribed/;
  for (const table of [nb, en] as Record<string, string>[]) {
    for (const [key, text] of Object.entries(table)) {
      if (TRACE.test(text)) assert(allowed.test(key), `"${key}" mentions the newsletter`);
    }
  }
});
