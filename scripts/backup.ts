/**
 * Online backup of the calendar database, verified before it counts.
 *
 *   deno task backup            # .data/kv.sqlite3 -> .data/backups/
 *
 * `deno task deploy` runs this right before the new version starts, and the
 * maintenance scripts run it before anything destructive. The server can keep
 * running: SQLite's own backup copies a consistent snapshot, including writes
 * that only exist in the -wal file, which a plain file copy would miss.
 */

/** How many backups to keep per label. */
export const KEEP_BACKUPS = 10;

const NAME_PART = /^[a-z0-9-]+$/;

export interface BackupOptions {
  /** What the backup is for. Old ones are pruned per label. */
  label: string;
  /** Extra word for the file name, such as the version that wrote the data. */
  note?: string;
  /** Defaults to a `backups` folder beside the database. */
  dir?: string;
  keep?: number;
  now?: Date;
}

/** Copies `source`, verifies the copy, prunes old ones and returns the new file's path. */
export async function backupDatabase(source: string, options: BackupOptions): Promise<string> {
  const { label, note, keep = KEEP_BACKUPS, now = new Date() } = options;
  if (!NAME_PART.test(label)) throw new Error(`Bad backup label: ${label}`);
  if (!Number.isInteger(keep) || keep < 1) throw new Error("Keep at least one backup.");
  await Deno.stat(source); // sqlite3 would create a missing file instead of failing
  const dir = options.dir ?? `${source.slice(0, source.lastIndexOf("/") + 1)}backups`;
  await Deno.mkdir(dir, { recursive: true, mode: 0o700 });

  const stamp = now.toISOString().replace(/[-:.]/g, "");
  const suffix = note ? `-${note.replace(/[^\w.-]/g, "")}` : "";
  const target = `${dir}/${label}-${stamp}${suffix}.sqlite3`;
  const partial = `${target}.partial`;
  if (/['"\n]/.test(partial)) throw new Error(`Cannot back up to a path with quotes: ${partial}`);
  try {
    const before = await countRecords(source);
    await sqlite(source, `.backup '${partial}'`);
    await Deno.chmod(partial, 0o600);
    // One self-contained file, without -wal and -shm beside it. Deno KV turns
    // the write-ahead log back on when it opens the database.
    await sqlite(partial, "PRAGMA journal_mode=DELETE");
    const result = await sqlite(partial, "PRAGMA integrity_check");
    if (result !== "ok") throw new Error(`Backup failed its integrity check: ${result}`);
    if (before > 0 && await countRecords(partial) === 0) throw new Error("Backup is empty.");
    await Deno.rename(partial, target);
  } catch (error) {
    await Deno.remove(partial).catch(() => {});
    throw error;
  } finally {
    // Emptied by the journal mode change above, but some builds leave them.
    for (const end of ["-wal", "-shm"]) await Deno.remove(partial + end).catch(() => {});
  }

  // Only now, with a good new one in place, may old ones go.
  const mine = new RegExp(`^${label}-\\d{8}T\\d{9}Z.*\\.sqlite3$`);
  const names: string[] = [];
  for await (const entry of Deno.readDir(dir)) {
    if (entry.isFile && mine.test(entry.name)) names.push(entry.name);
  }
  names.sort(); // the timestamp sorts chronologically
  for (const name of names.slice(0, -keep)) await Deno.remove(`${dir}/${name}`);
  return target;
}

async function countRecords(path: string): Promise<number> {
  return Number(await sqlite(path, "SELECT count(*) FROM kv"));
}

async function sqlite(path: string, command: string): Promise<string> {
  const { success, stdout, stderr } = await new Deno.Command("sqlite3", {
    args: ["-batch", "-bail", path, ".timeout 10000", command],
    stdout: "piped",
    stderr: "piped",
  }).output();
  const errors = new TextDecoder().decode(stderr).trim();
  if (!success || errors) throw new Error(`sqlite3 failed on ${path}: ${errors}`);
  return new TextDecoder().decode(stdout).trim();
}

function option(name: string): string | undefined {
  return Deno.args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
}

if (import.meta.main) {
  const source = Deno.args.find((arg) => !arg.startsWith("--")) ?? `${Deno.cwd()}/.data/kv.sqlite3`;
  const exists = await Deno.stat(source).then(() => true, (error) => {
    if (error instanceof Deno.errors.NotFound) return false;
    throw error;
  });
  if (exists) {
    const label = option("label") ?? "manual";
    console.log(`Backup: ${await backupDatabase(source, { label, note: option("note") })}`);
  } else {
    // The very first deploy has nothing to lose yet.
    console.log(`No database at ${source}, so there is nothing to back up.`);
  }
}
