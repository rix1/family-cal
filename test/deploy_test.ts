import {
  buildAndTry,
  failureMessage,
  runningCommit,
  swapBuilds,
  waitFor,
} from "../scripts/deploy.ts";
import { assert, assertEquals, assertRejects, assertStringIncludes } from "./asserts.ts";

/** A folder with a build in each of the given places, named after what is in it. */
async function withBuilds(
  builds: Record<string, string>,
  body: (dir: string, now: () => Promise<Record<string, string>>) => Promise<void>,
): Promise<void> {
  const dir = await Deno.makeTempDir();
  try {
    for (const [place, version] of Object.entries(builds)) {
      await Deno.mkdir(`${dir}/${place}`);
      await Deno.writeTextFile(`${dir}/${place}/server.js`, version);
    }
    await body(dir, async () => {
      const found: [string, string][] = [];
      for await (const { name } of Deno.readDir(dir)) {
        found.push([name, await Deno.readTextFile(`${dir}/${name}/server.js`)]);
      }
      return Object.fromEntries(found.sort());
    });
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

Deno.test("deploy keeps the build that was running, so it can be put back", async () => {
  await withBuilds({ _next: "3", _prod: "2", _prod_previous: "1" }, async (dir, now) => {
    await swapBuilds(dir, true);
    assertEquals(await now(), { _prod: "3", _prod_previous: "2" });
  });
  // The first deploy, and the first one with a build of its own to keep.
  await withBuilds({ _next: "1" }, async (dir, now) => {
    await swapBuilds(dir, false);
    assertEquals(await now(), { _prod: "1" });
  });
  await withBuilds({ _next: "2", _prod: "1" }, async (dir, now) => {
    await swapBuilds(dir, false);
    assertEquals(await now(), { _prod: "2", _prod_previous: "1" });
  });
});

Deno.test("deploy after a failed one keeps the last build that worked", async () => {
  await withBuilds({ _next: "3", _prod: "broken", _prod_previous: "1" }, async (dir, now) => {
    await swapBuilds(dir, false);
    assertEquals(await now(), { _prod: "3", _prod_previous: "1" });
  });
});

Deno.test("deploy leaves the running build alone when there is no new one", async () => {
  await withBuilds({ _prod: "2", _prod_previous: "1" }, async (dir, now) => {
    await assertRejects(() => swapBuilds(dir, true));
    assertEquals(await now(), { _prod: "2", _prod_previous: "1" });
  });
});

Deno.test("deploy tries the build it just made, and stops when that doesn't work", async () => {
  const ran: string[] = [];
  const runner = (failing: string) => (command: string, args: string[]) => {
    const line = [command, ...args].join(" ");
    ran.push(line);
    return line.includes(failing) ? Promise.reject(new Error("failed")) : Promise.resolve();
  };
  await buildAndTry("new", runner("nothing"));
  assertEquals(ran, ["deno task build --outDir _next", "deno task smoke _next"]);
  await assertRejects(() => buildAndTry("new", runner("smoke")));
});

Deno.test("deploy waits through the old version's last answers and the upgrade", async () => {
  const answers = ["ok old", null, null, "kv unavailable", "ok new", "ok other"];
  const ask = () => Promise.resolve(answers.shift()!);
  assertEquals(await waitFor("new", ask, { delay: 0 }), "ok new");
  assertEquals(answers, ["ok other"]);
  assertEquals(
    await waitFor("new", () => Promise.resolve(null), { attempts: 3, delay: 0 }),
    null,
  );
});

Deno.test("a deploy that did not come up says what to do", () => {
  const deployed = { commit: "new", service: "gui/501/the.service", backup: "/x/deploy.sqlite3" };
  const down = failureMessage(null, deployed);
  assertStringIncludes(down, "Nothing answers");
  assertStringIncludes(down, "launchctl bootout gui/501/the.service");
  assertStringIncludes(down, "cp /x/deploy.sqlite3 .data/kv.sqlite3");
  assertStringIncludes(
    down,
    "launchctl bootstrap gui/501 ~/Library/LaunchAgents/the.service.plist",
  );
  assert(!failureMessage(null, { ...deployed, backup: null }).includes("kv.sqlite3"));
  assertStringIncludes(failureMessage("ok old", deployed), "still runs old");
  assertEquals(runningCommit("ok 1a2b3c4-dirty"), "1a2b3c4-dirty");
  assertEquals(runningCommit("kv unavailable"), null);
});
