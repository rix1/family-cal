/**
 * Which database a maintenance script writes to. Always the dev one, whatever
 * `.env` says, unless the command line asks for production in so many words:
 *
 *   --prod                        then type "production" when asked
 *   --prod --confirm=production   for a job that runs with nobody there
 *
 * `prepare_newsletter.ts` is the one script that follows ENVIRONMENT instead:
 * a scheduled job runs it, and it only ever adds drafts.
 */

import { resolveKvPath } from "@/lib/db.ts";
import { backupDatabase } from "./backup.ts";

const CONFIRMATION = "production";

export interface TargetOptions {
  /** What is about to happen, to finish the sentence "This will ...". */
  action: string;
  /** Removes or replaces records, so take a backup first. */
  destructive?: boolean;
  createIfMissing?: boolean;
  args?: string[];
  /** Asks a person; null when there is nobody to ask. */
  ask?: (question: string) => string | null;
}

/** The path of the database to open, once the caller is allowed to write to it. */
export async function writableDatabase(options: TargetOptions): Promise<string> {
  const args = options.args ?? Deno.args;
  const prod = args.includes("--prod");
  Deno.env.set("ENVIRONMENT", prod ? "PROD" : "DEV");
  const path = await resolveKvPath({ createIfMissing: options.createIfMissing || prod });

  // A KV_PATH pointing at the live file is production too, flag or no flag.
  if (!prod && await samePath(path, `${Deno.cwd()}/.data/kv.sqlite3`)) {
    throw new Error(`${path} is the production database. Pass --prod if you mean it.`);
  }
  if (prod) confirmProduction(options, path, args);
  else console.log(`Database: ${path} (not production)`);

  if (options.destructive && await fileExists(path)) {
    const saved = await backupDatabase(path, { label: prod ? "before-script" : "dev" });
    console.log(`Backup: ${saved}`);
  }
  return path;
}

function confirmProduction(options: TargetOptions, path: string, args: string[]): void {
  const flag = args.find((arg) => arg.startsWith("--confirm="))?.slice("--confirm=".length);
  const ask = options.ask ?? ((question) => Deno.stdin.isTerminal() ? prompt(question) : null);
  const answer = flag ?? ask(
    `This will ${options.action} in the PRODUCTION database (${path}).\n` +
      `Type "${CONFIRMATION}" to go on:`,
  );
  if (answer?.trim() === CONFIRMATION) return;
  throw new Error(
    `Not confirmed, nothing was changed. Type "${CONFIRMATION}" when asked, ` +
      `or pass --confirm=${CONFIRMATION} when nobody is there to answer.`,
  );
}

async function fileExists(path: string): Promise<boolean> {
  return path !== ":memory:" && await Deno.stat(path).then((info) => info.isFile, () => false);
}

async function samePath(a: string, b: string): Promise<boolean> {
  if (a === b) return true;
  const [realA, realB] = await Promise.all(
    [a, b].map((path) => Deno.realPath(path).catch(() => null)),
  );
  return realA !== null && realA === realB;
}

/** Runs a script body, turning a refusal into one line instead of a stack trace. */
export async function runScript(body: () => Promise<void>): Promise<void> {
  try {
    await body();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    Deno.exit(1);
  }
}
