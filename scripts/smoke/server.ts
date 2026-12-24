/**
 * The built server, on its own: a database in a new temporary folder, a port
 * the system picks, and no way to reach anything else. The caller chooses only
 * which build to start. The folder and the address are never taken from outside,
 * and Deno itself keeps the server from other files and other hosts.
 */

/** Links in the app lead here, as they lead to the proxy in front of a real one. */
export const SITE = "https://kalender.example";
export const LINK_SECRET = "only-for-the-smoke-test-only-for-the-smoke-test";

const START_MS = 30_000;
const STOP_MS = 5_000;
const MAIL_MS = 5_000;

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

export interface Server {
  /** Where it listens, e.g. `http://127.0.0.1:51234`. */
  address: string;
  /** What it has written so far, apart from mail. */
  log(): string;
  /** The first mail to `to` that `wanted` accepts, waiting a little for it. */
  mail(to: string, wanted: (mail: Mail) => boolean): Promise<Mail>;
}

/** How the server is started. `folder` holds its database and nothing else. */
export function serverCommand(build: string, folder: string, config: string) {
  return {
    args: [
      "serve",
      // The same settings as in production, and nothing fetched along the way.
      `--config=${config}`,
      "--cached-only",
      "--no-prompt",
      "--host=127.0.0.1",
      "--port=0",
      "--allow-net=127.0.0.1",
      "--allow-env",
      `--allow-read=${build},${folder}`,
      `--allow-write=${folder}`,
      `${build}/server.js`,
    ],
    cwd: folder,
    clearEnv: true,
    env: {
      // The strict rules for scripts and cookies apply only in production.
      ENVIRONMENT: "PROD",
      KV_PATH: `${folder}/kv.sqlite3`,
      BASE_URL: SITE,
      LINK_SECRET,
      DENO_DIR: `${folder}/deno`,
      NO_COLOR: "1",
    },
  };
}

/**
 * Starts the server in `build` after `prepare` has filled its database, and
 * hands it to `use`. It is stopped and its folder removed whatever happens.
 */
export async function withServer<T>(
  build: string,
  prepare: (kvPath: string) => Promise<T>,
  use: (server: Server, prepared: T) => Promise<void>,
): Promise<void> {
  const from = await Deno.realPath(build).catch(() => null);
  if (!from) throw new Error(`There is no build in ${build}. Make one with "deno task build".`);
  const folder = await Deno.realPath(await Deno.makeTempDir({ prefix: "family-cal-smoke-" }));
  let child: Deno.ChildProcess | undefined;
  const stop = async () => {
    if (child) {
      const ended = child.status;
      kill(child, "SIGTERM");
      const late = setTimeout(() => kill(child!, "SIGKILL"), STOP_MS);
      await ended;
      clearTimeout(late);
    }
    await Deno.remove(folder, { recursive: true }).catch(() => {});
  };
  const interrupted = () => stop().finally(() => Deno.exit(130));
  Deno.addSignalListener("SIGINT", interrupted);
  Deno.addSignalListener("SIGTERM", interrupted);
  try {
    const config = await Deno.realPath(new URL("../../deno.json", import.meta.url));
    const { args, ...options } = serverCommand(from, folder, config);
    const prepared = await prepare(options.env.KV_PATH);
    child = new Deno.Command(Deno.execPath(), {
      args,
      ...options,
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    }).spawn();
    await use(await listening(child), prepared);
  } finally {
    Deno.removeSignalListener("SIGINT", interrupted);
    Deno.removeSignalListener("SIGTERM", interrupted);
    await stop();
  }
}

function kill(child: Deno.ChildProcess, signal: Deno.Signal): void {
  try {
    child.kill(signal);
  } catch {
    // Already gone.
  }
}

/** Until it says itself where it listens, so it can't be mistaken for another server. */
async function listening(child: Deno.ChildProcess): Promise<Server> {
  let written = "";
  for (const stream of [child.stdout, child.stderr]) {
    (async () => {
      for await (const text of stream.pipeThrough(new TextDecoderStream())) written += text;
    })();
  }
  let ended = false;
  child.status.then(() => ended = true);
  const address = await waitFor(START_MS, () => {
    if (ended) throw new Error(`The server stopped by itself:\n${written}`);
    return written.match(/Listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
  });
  if (!address) throw new Error(`The server didn't start in ${START_MS / 1000} s:\n${written}`);

  return {
    address,
    log: () => readLog(written).rest,
    async mail(to, wanted) {
      const found = await waitFor(
        MAIL_MS,
        () => readLog(written).mails.find((mail) => mail.to === to && wanted(mail)),
      );
      if (!found) throw new Error(`No such mail to ${to} came`);
      return found;
    },
  };
}

async function waitFor<T>(ms: number, look: () => T | undefined): Promise<T | undefined> {
  for (const until = Date.now() + ms; Date.now() < until;) {
    const found = look();
    if (found !== undefined) return found;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Without mail keys the server writes each mail in its log (lib/email.ts). */
function readLog(log: string): { mails: Mail[]; rest: string } {
  const MAIL =
    /^.*\[email\] \(console sender.*\n {3}to: +(.*)\n {3}subject: (.*)\n((?: {3}.*\n)*)/gm;
  const mails = [...log.matchAll(MAIL)].map(([, to, subject, text]) => ({ to, subject, text }));
  const rest = log.replace(MAIL, "").split("\n")
    .filter((line) => line.trim() && !/Listening on http/.test(line)).join("\n");
  return { mails, rest };
}
