import { blockedByPolicy } from "../scripts/smoke/csp.ts";
import { parseCalendar } from "../scripts/smoke/calendar_file.ts";
import { elements, parseHtml, textOf } from "../scripts/smoke/html.ts";
import { serverCommand } from "../scripts/smoke/server.ts";
import { toICalendar } from "../lib/ical.ts";
import { assert, assertEquals, assertRejects } from "./asserts.ts";

Deno.test("the smoke test's server is kept to its own folder and this machine", () => {
  const { args, env, clearEnv, cwd } = serverCommand("/build", "/tmp/smoke", "/repo/deno.json");
  assert(clearEnv, "it must not take over KV_PATH, mail keys or anything else set here");
  assertEquals([cwd, env.KV_PATH], ["/tmp/smoke", "/tmp/smoke/kv.sqlite3"]);
  assertEquals(args.filter((arg) => arg.startsWith("--allow")), [
    "--allow-net=127.0.0.1",
    "--allow-env",
    "--allow-read=/build,/tmp/smoke",
    "--allow-write=/tmp/smoke",
  ]);
  // A free port, so never that of a server that is already running.
  assert(args.includes("--port=0") && !args.some((arg) => arg.startsWith("--env-file")));
  assert(!Object.keys(env).some((name) => name.startsWith("RESEND")));
});

Deno.test("the smoke test sees what the Content-Security-Policy blocks", () => {
  const policy = "default-src 'self'; script-src 'self' 'nonce-abc'; style-src 'self'; " +
    "img-src 'self' data:; form-action 'self'";
  const blocked = (html: string) =>
    blockedByPolicy(parseHtml(html), policy, "https://kalender.example/a").length;
  const fine = [
    '<script nonce="abc">run()</script><script src="/a.js"></script>',
    '<script type="application/json">{}</script>',
    '<img src="data:image/png;base64,x"><link rel="stylesheet" href="/a.css">',
    '<form action="/b"></form><form></form>',
  ];
  for (const html of fine) assertEquals([html, blocked(html)], [html, 0]);
  const stopped = [
    "<script>run()</script>",
    '<script nonce="old">run()</script>',
    '<script src="https://other.example/a.js"></script>',
    '<button onclick="run()"></button>',
    '<p style="color: red"></p>',
    "<style>p {}</style>",
    '<img src="https://other.example/a.png">',
    '<form action="https://other.example/"></form>',
    '<iframe srcdoc="&lt;script&gt;run()&lt;/script&gt;"></iframe>',
  ];
  for (const html of stopped) assertEquals([html, blocked(html)], [html, 1]);
});

Deno.test("the smoke test reads a page as it is written", () => {
  const root = parseHtml(
    '<p title="a > b">Hei<br>&amp; <b>hopp</b></p><!-- <i> --><script>if (a < b) "<p>"</script>',
  );
  assertEquals(textOf(root), "Hei & hopp");
  assertEquals(elements(root).map(({ tag }) => tag), ["p", "br", "b", "script"]);
  assertEquals(elements(root, "p")[0].attrs.title, "a > b");
});

Deno.test("the smoke test reads the feed, and refuses a broken one", async () => {
  const entry = {
    uid: "nora@family-cal",
    summary: "Nora, " + "fødselsdag ".repeat(10) + "slutt",
    start: { year: 2026, month: 5, day: 17 },
    recurring: true,
    reminders: [],
  };
  const feed = toICalendar([entry], { calName: "Familien" });
  assertEquals(parseCalendar(feed), [
    { uid: entry.uid, summary: entry.summary, start: "20260517" },
  ]);
  const twice = toICalendar([entry, entry], { calName: "Familien" });
  for (const broken of [twice, feed.replaceAll("\r\n", "\n"), feed.replace("END:VEVENT\r\n", "")]) {
    // deno-lint-ignore require-await
    await assertRejects(async () => parseCalendar(broken));
  }
});
