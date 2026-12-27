import { App } from "fresh";
import { type ComponentType, h } from "preact";
import { addDays, dateKey, osloToday } from "../lib/dates.ts";
import { closeStoreForTests, getStore } from "../lib/db.ts";
import { setFlagStage, type Stage } from "../lib/flags.ts";
import { type Locale, setLocale } from "../lib/i18n.ts";
import type { ReminderDelivery } from "../lib/model.ts";
import { assert, assertEquals, assertStringIncludes } from "./asserts.ts";
import { populateTestStore } from "./fixtures.ts";
import type { State } from "../utils.ts";
import en from "../translations/en.json" with { type: "json" };
import nb from "../translations/nb.json" with { type: "json" };

Deno.env.set("KV_PATH", ":memory:");

const overview = await import("../routes/profile/index.tsx");
const profile = await import("../routes/profile/mail.tsx");
const features = await import("../routes/admin/features/index.tsx");

const MEMBER = "family_viewer=view-all";
const ADMIN = "family_viewer=admin";
const TABLES = { nb, en };

function pageTest(name: string, stage: Stage, fn: () => Promise<void>) {
  Deno.test(name, async () => {
    try {
      const store = await getStore();
      await populateTestStore(store);
      await setFlagStage(store, "reminders", stage, "Kari");
      await fn();
    } finally {
      setLocale("nb");
      await closeStoreForTests();
    }
  });
}

/** The page as the server would send it, without the shared shell around it. */
async function render(
  module: { handlers: unknown; default: unknown },
  path: string,
  cookie: string,
  locale: Locale = "nb",
): Promise<string> {
  type Handler = (ctx: unknown) => Promise<{ data: unknown }>;
  const { GET } = module.handlers as { GET: Handler };
  const app = new App<State>().get("/*", async (ctx) => {
    setLocale(locale);
    const req = new Request(ctx.req.url, { headers: { cookie } });
    const { data } = await GET({ req, url: ctx.url, params: {}, state: { locale } });
    const Page = module.default as ComponentType<Record<string, unknown>>;
    return ctx.render(h(Page, { data, url: ctx.url }));
  });
  const response = await app.handler()(new Request(`http://localhost${path}`));
  assertEquals(response.status, 200);
  return await response.text();
}

/** What the profile page answers, as a status or the place it leads to. */
function press(action: string, cookie = MEMBER): Promise<string | number> {
  const body = new FormData();
  body.set("action", action);
  const req = new Request("http://localhost/profile/mail", {
    method: "POST",
    headers: { cookie },
    body,
  });
  return profile.handlers.POST({ req, url: new URL(req.url), state: { locale: "nb" } } as never)
    .then(
      (response) => (response as Response).headers.get("location")!,
      (error) => error.status,
    );
}

const isOn = async (id = "view-all") =>
  Boolean((await (await getStore()).getViewer(id))?.remindersSince);

pageTest("a member switches the reminders on and off on the profile", "everyone", async () => {
  for (const locale of ["nb", "en"] as const) {
    const html = await render(profile, "/profile/mail", MEMBER, locale);
    assertStringIncludes(html, TABLES[locale]["profile.reminders.title"]);
    assertStringIncludes(html, 'value="reminders-on"');
  }
  assertEquals(await press("reminders-on"), "/profile/mail?saved=reminders-on");
  assertEquals(await isOn(), true);
  const html = await render(profile, "/profile/mail?saved=reminders-on", MEMBER);
  assertStringIncludes(html, nb["profile.flash.remindersOn"]);
  assertStringIncludes(html, 'value="reminders-off"');
  assertEquals(await press("reminders-off"), "/profile/mail?saved=reminders-off");
  assertEquals(await isOn(), false);
});

pageTest(
  "without a confirmed address there is no switch, but a way to confirm",
  "everyone",
  async () => {
    const store = await getStore();
    await store.updateViewer("view-all", ({ emailVerifiedAt: _, ...viewer }) => viewer);
    const unconfirmed = await render(profile, "/profile/mail", MEMBER);
    assertStringIncludes(unconfirmed, "Først må du bekrefte at everyone@example.com er din.");
    assertStringIncludes(unconfirmed, 'value="verify-email"');
    assert(!unconfirmed.includes('value="reminders-on"'));
    assertEquals(await press("reminders-on"), 400);
    assertEquals(await isOn(), false);

    // On from before the address changed: it can still be switched off.
    await store.updateViewer("view-all", (viewer) => ({ ...viewer, remindersSince: "2026-01-01" }));
    assertStringIncludes(await render(profile, "/profile/mail", MEMBER), 'value="reminders-off"');

    await store.updateViewer(
      "view-all",
      ({ email: _, remindersSince: __, ...viewer }) => viewer,
    );
    const none = await render(profile, "/profile/mail", MEMBER);
    assertStringIncludes(none, nb["profile.reminders.noEmail"]);
    assert(!none.includes('value="verify-email"') && !none.includes('value="reminders-on"'));
  },
);

pageTest(
  "members outside the stage see nothing of it and can't switch it on",
  "admins",
  async () => {
    for (const locale of ["nb", "en"] as const) {
      for (const path of ["/profile/", "/profile/?saved=reminders-on"]) {
        const html = await render(overview, path, MEMBER, locale);
        assert(!/reminders|dagen før|the day before/i.test(html), `${path} (${locale})`);
      }
    }
    // Nothing is launched for them, so there is no page about mail either.
    const req = new Request("http://localhost/profile/mail", { headers: { cookie: MEMBER } });
    const away = await profile.handlers.GET({ req, url: new URL(req.url) } as never);
    assert(away instanceof Response);
    assertEquals(away.headers.get("location"), "/profile/");
    assertEquals(await press("reminders-on"), 400);
    assertEquals(await isOn(), false);

    assertStringIncludes(await render(profile, "/profile/mail", ADMIN), 'value="reminders-on"');
    assertEquals(await press("reminders-on", ADMIN), "/profile/mail?saved=reminders-on");
    assertEquals(await isOn("admin"), true);
  },
);

pageTest("the features page counts, and names nobody", "everyone", async () => {
  const store = await getStore();
  const status = async () => {
    const html = await render(features, "/admin/features/", ADMIN);
    return html.slice(html.indexOf("Birthday reminders"));
  };
  assertStringIncludes(await status(), "It has not run yet");

  const today = osloToday();
  const record = (viewerId: string, daysAgo: number, status: ReminderDelivery["status"]) => {
    const day = dateKey(addDays(today, -daysAgo));
    const entry = { viewerId, day, status, contentHash: "x", error: "about dk@example.com" };
    return store.updateReminder(day, viewerId, () => entry);
  };
  await record("view-all", 0, "sent");
  await record("view-dk", 0, "failed");
  await record("view-all", 3, "sent");
  await record("view-all", 7, "sent"); // more than a week ago
  await store.updateViewer("view-dk", (viewer) => ({ ...viewer, remindersSince: "2026-01-01" }));
  await store.setReminderCheck({
    at: "2026-06-09T06:05:00.000Z",
    problem: "LINK_SECRET is not set.",
  });

  const html = await status();
  assertStringIncludes(html, "Last ran 9 Jun 2026, 08:05.");
  assertStringIncludes(html, "1 member has switched it on.");
  assertStringIncludes(html, "1 mail sent today, 2 in the last 7 days.");
  assertStringIncludes(html, "1 mail was refused or got no answer.");
  assertStringIncludes(html, "Nothing is sent: LINK_SECRET is not set.");
  assert(!/example\.com|Everyone<|Danish/.test(html.replaceAll("Everyone (now)", "")));
});
