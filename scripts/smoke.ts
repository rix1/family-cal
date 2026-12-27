/**
 * Tries the calendar as built, the way a family uses it: `deno task smoke`,
 * after `deno task build`. Give another build's folder to try that one instead.
 *
 * It starts the server itself, with a database of invented people in a temporary
 * folder, and removes both afterwards. There is nothing to set that would point
 * it at another database or a server that is already running (smoke/server.ts).
 *
 * The steps follow the links and forms in the pages. Every page on the way is
 * loaded in both languages and checked for missing texts, blocked scripts, dead
 * files and other people's data (smoke/browser.ts).
 */

import { createPersonalLink } from "@/lib/login.ts";
import { createMember } from "@/lib/members.ts";
import { addEvent } from "@/lib/family_events.ts";
import { PERSONAL_AFFILIATION } from "@/lib/groups.ts";
import { translate } from "@/lib/i18n.ts";
import { addPerson } from "@/lib/people.ts";
import { Store } from "@/lib/store.ts";
import { unsubscribeUrl } from "@/lib/unsubscribe.ts";
import { photoUrl } from "@/lib/photos.ts";
import type { ViewPerson } from "@/lib/view_data.ts";
import { Browser, Findings, type Page } from "./smoke/browser.ts";
import { type FeedEntry, parseCalendar } from "./smoke/calendar_file.ts";
import { LINK_SECRET, type Server, SITE, withServer } from "./smoke/server.ts";
import { runScript } from "./target.ts";

/** What a button or link says in Norwegian. */
function nb(key: string): string {
  const text = translate("nb", key);
  expect(text !== key, `a text called ${key}`);
  return text;
}

/** Three branches, someone and something in each, and one administrator. */
async function prepare(kvPath: string) {
  const store = await Store.open(kvPath, { upgrade: true });
  try {
    await store.updateGroups(() => [
      { key: "solberg", label: "Solberg", color: "blue" },
      { key: "lind", label: "Lind", color: "green" },
      { key: "berg", label: "Berg", color: "rose" },
    ]);
    const admin = await createMember(store, {
      name: "Åse Berg",
      email: "ase@example.com",
      isAdmin: true,
      follow: "all",
    }, "smoke");
    for (
      const [name, born, affiliation] of [
        ["Kari Solberg", "1980-02-29", "solberg"],
        ["Halvor Lind", "1951-06-14", "lind"],
        ["Astrid Berg", "2016-11-03", "berg"],
      ]
    ) await addPerson(store, { name, born, affiliation }, admin);
    await addEvent(store, {
      kind: "wedding",
      title: "Bryllupet på Lindgården",
      date: "1975-08-02",
      groups: ["lind"],
    }, admin);
    // What a mail about reminders or the newsletter ends with.
    Deno.env.set("BASE_URL", SITE);
    Deno.env.set("LINK_SECRET", LINK_SECRET);
    return {
      adminLink: await createPersonalLink(store, admin, SITE, "smoke"),
      unsubscribe: [
        await unsubscribeUrl("newsletter", admin),
        await unsubscribeUrl("reminders", admin),
      ],
    };
  } finally {
    store.close();
  }
}

function expect(ok: unknown, what: string): asserts ok {
  if (!ok) throw new Error(`Expected ${what}`);
}

/** Runs one part of the story, and says so. */
async function step<T>(what: string, run: () => Promise<T>): Promise<T> {
  const start = performance.now();
  try {
    const result = await run();
    console.log(`ok    ${what} (${Math.round(performance.now() - start)} ms)`);
    return result;
  } catch (error) {
    throw new Error(`FAILED ${what}\n${error instanceof Error ? error.message : error}`);
  }
}

/** What the calendar page gives the browser to show. */
const calendar = async (browser: Browser) => (await browser.open("/calendar/")).island("Calendar");
const names = ({ people }: { people: ViewPerson[] }) => people.map(({ name }) => name);
const sameNames = (shown: { people: ViewPerson[] }, wanted: string[]) =>
  names(shown).sort().join() === wanted.sort().join();

async function mailedLink(server: Server, to: string, path: string): Promise<string> {
  const { text } = await server.mail(to, (mail) => mail.text.includes(SITE + path));
  return text.match(new RegExp(`${SITE}${path}\\S+`))![0];
}

/** An address on the page that starts like this. */
function shown(page: Page, start: string): string {
  const found = page.text.match(new RegExp(`${SITE}${start}[\\w-]+`))?.[0];
  expect(found, `an address like ${start}… on ${page.url.pathname}`);
  return found;
}

/** A calendar app has the address and nothing else. */
async function feed(server: Server, address: string): Promise<FeedEntry[]> {
  const app = new Browser("a calendar app", server, new Findings());
  const response = await app.request(address);
  expect(response.status === 200, `the feed to answer, not ${response.status}`);
  return parseCalendar(await response.text());
}

/** The address behind the button for the calendar on the phone. */
async function feedAddress(member: Browser): Promise<string> {
  const link = (await member.open("/profile/calendar")).link(nb("profile.feed.apple"));
  return link.replace(/^webcal:/, "https:");
}

const sameIds = (one: FeedEntry[], other: FeedEntry[]) => {
  const ids = (entries: FeedEntry[]) => entries.map(({ uid }) => uid).sort().join();
  return ids(one) === ids(other);
};

const entryOf = (entries: FeedEntry[], text: string) => {
  const found = entries.find(({ summary }) => summary.includes(text));
  expect(found, `"${text}" in the feed`);
  return found;
};

async function story(
  server: Server,
  findings: Findings,
  { adminLink, unsubscribe }: Awaited<ReturnType<typeof prepare>>,
): Promise<void> {
  const device = (name: string) => new Browser(name, server, findings);

  // --- Getting in ---

  const admin = device("Åse");
  await step("Åse signs in with her personal link", async () => {
    const page = await admin.open(adminLink);
    const home = await admin.submit(page.form(nb("signIn.confirm.button")));
    expect(home.url.pathname === "/calendar/", "to land on the calendar");
  });

  const invite = await step("Åse makes an invite", async () => {
    const page = await admin.open("/admin/invites/");
    return shown(await admin.submit(page.form("Create invite link")), "/invite/");
  });

  const kari = device("Kari");
  /** Joining gives the whole family; the profile is where to choose a branch. */
  const followOnly = async (member: Browser, branch: string) => {
    const profile = await member.open("/profile/family");
    await member.submit(profile.form(nb("profile.groups.save")), {
      family: "some",
      groups: [branch],
    });
  };
  await step("Kari joins, is welcomed once, and chooses a branch", async () => {
    const page = await kari.open(invite);
    const home = await kari.submit(page.form(nb("invite.submit")), {
      name: "Kari Solberg",
      email: "kari@example.com",
    });
    expect(home.island("Calendar").welcome, "the welcome");
    await kari.send("POST", "/api/welcome", {});
    expect(!(await calendar(kari)).welcome, "no welcome the second time");
    await followOnly(kari, "solberg");
  });

  await step("Kari confirms her address with the link in the mail", async () => {
    const link = await mailedLink(server, "kari@example.com", "/auth/verify/");
    await kari.submit((await kari.open(link)).form(nb("verifyEmail.button")));
  });

  const emil = device("Emil");
  await step("Emil joins without an address, and follows another branch", async () => {
    const page = await emil.open(invite);
    const next = await emil.submit(page.form(nb("invite.submit")), {
      name: "Emil Lind",
    });
    const home = await emil.submit(next.form(nb("noEmail.continue")));
    expect(home.island("Calendar").welcome, "the welcome");
    await followOnly(emil, "lind");
  });

  // --- What belongs to whom ---

  // This page lists who is in each branch, to choose which ones to follow.
  const inBranch = ["/profile/family"];
  for (const name of ["Halvor Lind", "Astrid Berg"]) kari.hidden.set(name, inBranch);
  for (const text of ["Bryllupet på Lindgården", "Signe Dahl"]) kari.hidden.set(text, []);
  for (const name of ["Kari Solberg", "Nora Solberg", "Odd Solberg", "Astrid Berg"]) {
    emil.hidden.set(name, inBranch);
  }
  for (const text of ["Dåpen til Nora", "Turid Moe"]) emil.hidden.set(text, []);
  // Being an administrator doesn't open anyone's private list.
  for (const name of ["Signe Dahl", "Turid Moe"]) admin.hidden.set(name, []);

  await step("Kari and Emil each keep a private list", async () => {
    for (const [member, name] of [[kari, "Turid Moe"], [emil, "Signe Dahl"]] as const) {
      const { saveUrl } = await calendar(member);
      const person = { name, born: "1990-04-01", affiliation: PERSONAL_AFFILIATION };
      await member.send("PUT", saveUrl, { person });
    }
    expect(sameNames(await calendar(kari), ["Kari Solberg", "Turid Moe"]), "only Kari's own");
    expect(sameNames(await calendar(emil), ["Halvor Lind", "Signe Dahl"]), "only Emil's own");
  });

  // --- Adding and changing ---

  const { people: [first], saveUrl, eventsSaveUrl } = await calendar(kari);
  const kariId = (first as ViewPerson).id;
  await step("Kari says who she is", async () => {
    await kari.send("POST", "/api/me", { personId: kariId });
    expect((await calendar(kari)).me === kariId, "the calendar to know who Kari is");
  });

  const nora = await step(
    "Kari adds Nora, with parents and a birthday without a year",
    async () => {
      const { person } = await kari.send("PUT", saveUrl, {
        person: {
          name: "Nora Solberg",
          born: "05-17",
          affiliation: "solberg",
          parents: [kariId, { name: "Odd Solberg" }],
          photo: `data:image/jpeg;base64,${btoa("\xff\xd8\xff\xe0\xff\xd9")}`,
        },
      });
      const { people } = await calendar(kari);
      const added = people.find(({ id }: ViewPerson) => id === person.id);
      expect(added?.parents?.length === 2 && added.date === "05-17", "Nora with both parents");
      return person;
    },
  );

  const baptism = await step("Kari adds an event", async () => {
    const { event } = await kari.send("PUT", eventsSaveUrl, {
      event: { kind: "baptism", title: "Dåpen til Nora", date: "2020-09-06", groups: ["solberg"] },
    });
    return event;
  });

  const kariFeed = await feedAddress(kari);
  const before = await step("Kari's calendar app gets it all", async () => {
    const entries = await feed(server, kariFeed);
    for (const text of ["Kari Solberg", "Nora Solberg", "Turid Moe", "Dåpen til Nora"]) {
      entryOf(entries, text);
    }
    return entries;
  });

  await step("Kari corrects both, and the calendar app keeps track of them", async () => {
    const person = { name: "Nora Solberg Moe" };
    const changed = await kari.send("PATCH", saveUrl, { id: nora.id, person });
    await kari.send("PATCH", eventsSaveUrl, {
      id: baptism.id,
      event: { title: "Dåpen til Nora i Vik" },
    });
    const after = await feed(server, kariFeed);
    for (const [old, now] of [["Nora Solberg", person.name], ["Dåpen til Nora", "Nora i Vik"]]) {
      expect(entryOf(before, old).uid === entryOf(after, now).uid, `the same id for ${now}`);
    }
    expect(sameIds(before, after), "the same ids for everything else");

    await kari.send("POST", "/api/changes", {
      kind: "person",
      id: nora.id,
      change: changed.change,
    });
    expect(names(await calendar(kari)).includes("Nora Solberg"), "the old name after undoing");
  });

  await step("Kari deletes both, and brings them back from the list of changes", async () => {
    await kari.send("DELETE", saveUrl, { id: nora.id });
    await kari.send("DELETE", eventsSaveUrl, { id: baptism.id });
    const without = await calendar(kari);
    expect(!names(without).includes("Nora Solberg") && !without.events.length, "both gone");
    for (const { id } of [nora, baptism]) {
      const changes = (await kari.open("/calendar/")).link(nb("changes.title"));
      const done = await kari.submit((await kari.open(changes)).form(nb("changes.undo"), { id }));
      expect(done.text.includes(nb("changes.undone")), "to be told that it is undone");
    }
    const { people, events } = await calendar(kari);
    const back = people.find(({ id }: ViewPerson) => id === nora.id);
    expect(back?.parents?.length === 2 && back.photo, "Nora back with her parents and photo");
    expect(events.length === 1, "the event back");
    expect(sameIds(before, await feed(server, kariFeed)), "the same ids in the calendar app");
  });

  await step("Kari opens the year on paper", async () => {
    const page = await kari.open((await kari.open("/calendar/")).link(nb("calendar.print")));
    for (const name of ["Kari Solberg", "Nora Solberg"]) {
      expect(page.text.includes(name), `${name} in the printed year`);
    }
  });

  await step("Emil sees none of it, wherever he looks", async () => {
    const entries = await feed(server, await feedAddress(emil));
    entryOf(entries, "Halvor Lind");
    entryOf(entries, "Signe Dahl");
    for (const text of emil.hidden.keys()) {
      expect(!entries.some(({ summary }) => summary.includes(text)), `no "${text}" in his feed`);
    }
    const photo = await emil.request(photoUrl(nora)!);
    expect(photo.status === 404, `no photo of Nora, not ${photo.status}`);
    await photo.body?.cancel();
  });

  // --- Out and in again ---

  await step("Kari signs out, and in again with a link by mail", async () => {
    const out = await kari.submit((await kari.open("/calendar/")).form(nb("nav.logout")));
    expect(out.url.pathname === "/", "to land on the front page");
    const page = await kari.open("/profile/");
    expect(page.url.pathname === "/login", "to be asked to sign in");
    await kari.submit(page.form(nb("login.submit")), { email: "kari@example.com" });
    const link = await mailedLink(server, "kari@example.com", "/auth/login/");
    const offer = await kari.submit((await kari.open(link)).form(nb("signIn.confirm.button")));
    const back = await kari.submit(offer.form(nb("login.passkey.offer.later")));
    expect(back.url.pathname === "/profile/", "to come where she was going");
  });

  const emilPage = await step("Emil gets a personal link from Åse, for his new phone", async () => {
    const members = await admin.open("/admin/viewers/");
    const page = await admin.open(members.link("Emil Lind"));
    const link = shown(await admin.submit(page.form("Make a new personal link")), "/view/");
    const phone = device("Emil's phone");
    for (const [text, except] of emil.hidden) phone.hidden.set(text, except);
    await phone.submit((await phone.open(link)).form(nb("signIn.confirm.button")));
    expect(sameNames(await calendar(phone), ["Halvor Lind", "Signe Dahl"]), "Emil's calendar");
    return page.url.href;
  });

  // --- Looking after it ---

  await step("Åse changes a member", async () => {
    const page = await admin.open(emilPage);
    await admin.submit(page.form("Save", { action: "save" }), { name: "Emil Dahl Lind" });
    expect((await calendar(emil)).viewerName === "Emil Dahl Lind", "Emil's new name");
  });

  await step("Åse merges the branch Berg into Solberg", async () => {
    const page = await admin.open((await admin.open("/admin/groups/")).link("Berg"));
    await admin.submit(page.form("Merge for good"), { into: "solberg" });
    kari.hidden.delete("Astrid Berg");
    const now = await calendar(kari);
    expect(names(now).includes("Astrid Berg") && !now.groups.berg, "Astrid among Kari's people");
  });

  await step("Åse opens the newsletter and the reminders to everyone", async () => {
    for (
      const [flag, onOff] of [
        ["newsletter", "profile.newsletter.switchLabel"],
        ["reminders", "profile.reminders.title"],
      ]
    ) {
      const page = await admin.open("/admin/features/");
      await admin.submit(page.form("Save", { flag }), { stage: "everyone" });
      const profile = await kari.open("/profile/mail");
      await kari.submit(profile.form(nb(onOff)));
    }
    const page = await admin.open("/admin/newsletters/");
    await admin.submit(page.form("Make it"));
  });

  // --- Everything else there is ---

  const visitor = device("A visitor");
  for (const text of [...kari.hidden.keys(), ...emil.hidden.keys()]) visitor.hidden.set(text, []);
  await step("Every page a visitor can find", async () => {
    await visitor.open("/");
    // These are in the language of the member who got the mail, as last chosen.
    for (const language of ["en", "nb"] as const) {
      await admin.load("/calendar/", language);
      for (const link of unsubscribe) await visitor.load(link, language);
    }
    await visitor.open("/view/no-such-link", 410);
    await visitor.open("/no-such-page", 404);
    await visitor.explore("/");
  });
  await step("Every page Kari can find", () => kari.explore("/calendar/"));
  await step("Every page Emil can find", () => emil.explore("/calendar/"));
  await step("Every page Åse can find", () => admin.explore("/calendar/"));
  await step("No page for administrators opens for Emil", async () => {
    for (const path of findings.opened) {
      if (path.startsWith("/admin/")) await emil.open(path, 404);
    }
  });
  await step("No page was left out", async () => {
    for (const route of await pageRoutes()) {
      const opened = [...findings.opened].some((path) => route.pattern.test(path));
      if (!opened) findings.faults.add(`${route.file} was never opened. Is there a link to it?`);
    }
  });
}

/** Every page in `routes`, with the addresses it answers. */
async function pageRoutes(): Promise<{ file: string; pattern: RegExp }[]> {
  const root = new URL("../routes", import.meta.url);
  const files = async (folder: string): Promise<string[]> => {
    const found = await Array.fromAsync(Deno.readDir(`${root.pathname}${folder}`));
    return (await Promise.all(found.map(({ name, isDirectory }) => {
      if (isDirectory) return files(`${folder}/${name}`);
      return /^[^_].*\.tsx$/.test(name) ? [`${folder}/${name}`] : [];
    }))).flat();
  };
  return (await files("")).map((file) => {
    const path = file.replace(/(?:\/index)?\.tsx$/, "").replace(/\[\w+\]/g, "[^/]+");
    return { file: `routes${file}`, pattern: new RegExp(`^${path}/?$`) };
  });
}

await runScript(async () => {
  const [build = "_fresh", ...rest] = Deno.args;
  if (rest.length || build.startsWith("-")) {
    throw new Error("The one thing to choose is the folder with the build, _fresh unless given.");
  }
  await withServer(build, prepare, async (server, prepared) => {
    const findings = new Findings();
    const stopped: string[] = [];
    try {
      await story(server, findings, prepared);
    } catch (error) {
      stopped.push(error instanceof Error ? error.message : String(error));
    }
    const faults = [...stopped, ...findings.faults];
    if (server.log()) faults.push(`The server wrote in its log:\n${server.log()}`);
    if (faults.length) throw new Error(`\n${faults.join("\n")}`);
    console.log(`All well: ${findings.opened.size} pages and ${findings.files.size} files.`);
  });
});
