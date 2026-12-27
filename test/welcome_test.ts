/** What a new member meets, and the help page, as the server sends them. */

import { App } from "fresh";
import { type ComponentType, h, type JSX } from "preact";
import { Welcome } from "../components/calendar/Welcome.tsx";
import { closeStoreForTests, getStore } from "../lib/db.ts";
import { setFlagStage } from "../lib/flags.ts";
import { type Locale, setLocale, t } from "../lib/i18n.ts";
import type { ViewPerson } from "../lib/view_data.ts";
import type { State } from "../utils.ts";
import { assert, assertEquals, assertStringIncludes } from "./asserts.ts";
import { populateTestStore, TEST_GROUPS, TEST_PEOPLE } from "./fixtures.ts";

Deno.env.set("KV_PATH", ":memory:");
const about = await import("../routes/about.tsx");

async function html(node: () => JSX.Element, locale: Locale = "nb"): Promise<string> {
  const app = new App<State>().get("/", (ctx) => {
    setLocale(locale);
    return ctx.render(node());
  });
  const text = await (await app.handler()(new Request("http://localhost/"))).text();
  setLocale("nb");
  return text;
}

const person = (id: string, name: string, more: Partial<ViewPerson> = {}): ViewPerson => ({
  id,
  name,
  date: "1983-03-12",
  type: "birthday",
  affiliation: "no",
  notes: "",
  died: "",
  ...more,
});

const PEOPLE = [
  person("kari", "Kari Berg"),
  person("kari-eldre", "Kari Berg", { died: "1999-01-01" }),
  person("emil", "Emil Berg"),
];

function welcome(props: Partial<Parameters<typeof Welcome>[0]> = {}): Promise<string> {
  return html(() =>
    h(Welcome, {
      viewerName: "Kari Berg",
      people: PEOPLE,
      me: null,
      onMe: () => {},
      signedOut: false,
      offerPasskey: true,
      onClose: () => {},
      ...props,
    })
  );
}

const count = (text: string, part: string) => text.split(part).length - 1;

Deno.test("the welcome screen suggests who you are, by the name you joined with", async () => {
  const page = await welcome();
  assertStringIncludes(page, t("welcome.title", { name: "Kari" }));
  assertStringIncludes(page, 'value="Kari Berg"');
  assertEquals(count(page, t("me.thisIsMe")), 1, "one match, and not someone who has died");
  assertEquals(count(page, "btn-primary"), 1, "one obvious button");
});

Deno.test("the welcome screen has room for a stranger, a choice made and an empty calendar", async () => {
  const stranger = await welcome({ viewerName: "Odd Lund" });
  assertEquals(count(stranger, t("me.thisIsMe")), 0);
  assert(!stranger.includes(t("welcome.who.none")), "nothing has been searched for yet");

  const chosen = await welcome({ me: "emil" });
  assertStringIncludes(chosen, t("welcome.youAre", { name: "Emil Berg" }));
  assertStringIncludes(chosen, t("me.notMe"));

  assert(!(await welcome({ people: [] })).includes(t("welcome.who")));
});

/** The help as the server sends it, with the section about phones open. */
async function help(cookie = "", locale: Locale = "nb"): Promise<string> {
  const result = await about.handlers.GET({
    req: new Request("http://localhost/about", { headers: { cookie } }),
    url: new URL("http://localhost/about?open=phone"),
  } as never);
  assert(!(result instanceof Response));
  const Page = about.default as unknown as ComponentType<{ data: unknown }>;
  return await html(() => h(Page, { data: result.data }), locale);
}

const MEMBER = "family_viewer=view-all";

function helpTest(name: string, fn: () => Promise<void>) {
  Deno.test(name, async () => {
    try {
      await populateTestStore(await getStore());
      await fn();
    } finally {
      await closeStoreForTests();
    }
  });
}

helpTest("the help tells members, and only them, who runs the calendar", async () => {
  const admin = (await (await getStore()).listViewers()).find((viewer) => viewer.isAdmin)!;
  assertStringIncludes(await help(MEMBER), t("help.stored.a", { admin: admin.name }));
  const visitor = await help();
  assert(!visitor.includes(admin.name));
  assertStringIncludes(visitor, t("help.stored.a", { admin: t("help.stored.inviter") }));
});

helpTest("anyone can read the help, and it names nobody in the family", async () => {
  const store = await getStore();
  await store.setGroups([...TEST_GROUPS, { key: "ask", label: "Askeladdgrenen", color: "pink" }]);
  await store.upsertPerson({ ...TEST_PEOPLE[0], id: "gunnvor", name: "Gunnvor" });
  for (const locale of ["nb", "en"] as const) {
    for (const cookie of ["", MEMBER]) {
      const page = await help(cookie, locale);
      assert(!/Gunnvor|Askeladdgrenen/.test(page));
      assert(!/\{\w+\}/.test(page.replace(/<script[\s\S]*?<\/script>/g, "")), "a gap in the text");
      assertEquals(page.includes("/logout"), cookie !== "");
      // The welcome screen and the profile lead straight to this answer.
      const open = [...page.matchAll(/<details id="([\w-]+)" open/g)].map(([, id]) => id);
      assertEquals(open, ["phone"]);
    }
  }
});

helpTest("the help mentions birthday reminders only to those who have them", async () => {
  const store = await getStore();
  const mentions = async (cookie: string) => (await help(cookie)).includes(t("help.reminders.q"));
  await setFlagStage(store, "reminders", "admins", "Kari");
  assertEquals(await mentions(""), false);
  assertEquals(await mentions(MEMBER), false);
  assertEquals(await mentions("family_viewer=admin"), true);
  await setFlagStage(store, "reminders", "everyone", "Kari");
  assertEquals(await mentions(MEMBER), true);
});
