/**
 * Puts the checked-out version into production: `deno task deploy`.
 *
 * Everything that can fail without touching the running calendar comes first:
 * dependencies, tests, the build (into a folder of its own), trying that build
 * with made-up people (`smoke.ts`) and the backup. Then the new build takes the
 * place of the old one, which is kept in `_prod_previous`, and the service
 * restarts. The new version upgrades the database before it answers, so an
 * answer from it means that worked.
 *
 * It ends well only when the server reports the commit that was just built.
 * Otherwise it prints the commands for going back (also in docs/self-hosting.md).
 */

import { backupDatabase } from "./backup.ts";

const HEALTH_URL = "http://localhost:8000/health";
/** An upgrade takes a second or two. The rest is for a slow machine. */
const WAIT_SECONDS = 120;

/** Runs a command where its output can be followed, and stops the deploy when it fails. */
async function run(command: string, args: string[], env: Record<string, string> = {}) {
  console.log(`\n> ${command} ${args.join(" ")}`);
  const { success } = await new Deno.Command(command, { args, env }).spawn().status;
  if (!success) throw new Error(`"${command} ${args.join(" ")}" failed.`);
}

async function output(command: string, args: string[]): Promise<string | null> {
  const { success, stdout } = await new Deno.Command(command, { args, stderr: "null" }).output();
  return success ? new TextDecoder().decode(stdout).trim() : null;
}

async function exists(path: string): Promise<boolean> {
  return await Deno.stat(path).then(() => true, () => false);
}

/** What the server on this machine says about itself: "ok <commit>" when all is well. */
async function health(): Promise<string | null> {
  try {
    const response = await fetch(HEALTH_URL, { signal: AbortSignal.timeout(5000) });
    return (await response.text()).trim().slice(0, 100);
  } catch {
    return null; // Not up, or not yet.
  }
}

/** The commit in a health answer, or null when that isn't what it says. */
export function runningCommit(answer: string | null): string | null {
  return answer?.match(/^ok ([\w.-]+)$/)?.[1] ?? null;
}

/** Builds `commit` into `_next`, and throws unless that build works. */
export async function buildAndTry(commit: string, runCommand = run): Promise<void> {
  await runCommand("deno", ["task", "build", "--outDir", "_next"], { DEPLOY_COMMIT: commit });
  // On a server and a database of its own, so the running calendar doesn't notice.
  await runCommand("deno", ["task", "smoke", "_next"]);
}

/**
 * Put the new build in place, keeping the one it replaces. A build that isn't
 * running now is presumably the deploy that failed just before this one, and
 * does not push out the last one that worked.
 */
export async function swapBuilds(dir: string, currentWorks: boolean): Promise<void> {
  const [next, current, previous] = ["_next", "_prod", "_prod_previous"].map((n) => `${dir}/${n}`);
  await Deno.stat(`${next}/server.js`);
  if (await exists(current)) {
    const keep = currentWorks || !await exists(previous);
    if (keep) await Deno.remove(previous, { recursive: true }).catch(() => {});
    if (keep) await Deno.rename(current, previous);
    else await Deno.remove(current, { recursive: true });
  }
  await Deno.rename(next, current);
}

/** Asks until the server runs `commit`, and returns its last answer. */
export async function waitFor(
  commit: string,
  ask: () => Promise<string | null> = health,
  { attempts = WAIT_SECONDS, delay = 1000 } = {},
): Promise<string | null> {
  let answer: string | null = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, delay));
    // The old version may still answer for a moment, and an upgrade takes a while.
    answer = await ask();
    if (runningCommit(answer) === commit) break;
  }
  return answer;
}

export interface Deployed {
  commit: string;
  /** launchd's name for the service, `gui/<user>/<label>`. */
  service: string;
  /** Path of the backup; null when there was no database yet. */
  backup: string | null;
}

/** What to do when the new version doesn't answer. */
export function failureMessage(
  answer: string | null,
  { commit, service, backup }: Deployed,
): string {
  const other = runningCommit(answer);
  if (other) {
    return `The server still runs ${other}, not ${commit}. Check that the service starts ` +
      "_prod/server.js in this folder, then restart it.";
  }
  const [domain, label] = [
    service.slice(0, service.lastIndexOf("/")),
    service.slice(service.lastIndexOf("/") + 1),
  ];
  return [
    `Version ${commit} did not come up. ${answer ? `It answers "${answer}".` : "Nothing answers."}`,
    "Its log says why (StandardErrorPath in the plist of the service). An upgrade that failed",
    "has not changed any people, events or members, and is tried again at every start.",
    "",
    "To go back to the version before:",
    "",
    `  launchctl bootout ${service}`,
    ...backup
      ? [
        "  mkdir -p .data/rolled-back && mv .data/kv.sqlite3* .data/rolled-back/",
        `  cp ${backup} .data/kv.sqlite3`,
      ]
      : [],
    "  mv _prod _prod_failed && mv _prod_previous _prod",
    `  launchctl bootstrap ${domain} ~/Library/LaunchAgents/${label}.plist`,
    "  curl http://localhost:8000/health",
  ].join("\n");
}

async function deploy(label: string): Promise<void> {
  const service = `gui/${Deno.uid()}/${label}`;
  let backup: string | null = null;
  let commit: string;
  try {
    if (await output("launchctl", ["print", service]) === null) {
      throw new Error(`There is no service called ${service}. Name yours in deno.json.`);
    }
    // First, since the checkout may be many versions ahead of what is installed.
    await run("deno", ["install", "--frozen"]);
    await run("deno", ["task", "check"]);
    commit = await output("git", ["describe", "--always", "--dirty"]) ?? "unknown";
    await buildAndTry(commit);

    const running = runningCommit(await health());
    const wrote = running ?? await output("git", ["rev-parse", "--short", "deployed"]) ?? "unknown";
    const database = `${Deno.cwd()}/.data/kv.sqlite3`;
    if (await exists(database)) {
      backup = await backupDatabase(database, { label: "deploy", note: `from-${wrote}` });
      console.log(`\nBackup: ${backup}`);
    }
    await swapBuilds(Deno.cwd(), running !== null);
  } catch (error) {
    console.error(`\n${error instanceof Error ? error.message : error}`);
    throw new Error("Stopped before the restart. The calendar runs the version it had.");
  }

  await Deno.writeTextFile(".deploy-commit", `${commit}\n`); // read by lib/otel.ts
  await output("git", ["tag", "-f", "deployed"]);
  const deployed = { commit, service, backup };
  await run("launchctl", ["kickstart", "-k", service]);
  console.log(`Waiting for ${commit} to answer, for up to ${WAIT_SECONDS} seconds.`);
  const answer = await waitFor(commit);
  if (runningCommit(answer) !== commit) throw new Error(`\n${failureMessage(answer, deployed)}`);
  console.log(`Deployed ${commit}`);
}

if (import.meta.main) {
  try {
    const label = Deno.args.find((arg) => arg.startsWith("--service="))?.slice("--service=".length);
    if (!label) throw new Error("Usage: scripts/deploy.ts --service=<launchd label>");
    await deploy(label);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    Deno.exit(1);
  }
}
