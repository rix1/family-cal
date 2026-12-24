import { backupDatabase } from "../scripts/backup.ts";
import { writableDatabase } from "../scripts/target.ts";
import { assert, assertEquals, assertRejects } from "./asserts.ts";

async function names(dir: string): Promise<string[]> {
  const out: string[] = [];
  for await (const entry of Deno.readDir(dir)) out.push(entry.name);
  return out.sort();
}

/** Runs `body` in an empty folder with its own `.data/`, as if it were a checkout. */
async function inCheckout(body: (dir: string) => Promise<void>): Promise<void> {
  const before = { cwd: Deno.cwd(), env: ["ENVIRONMENT", "KV_PATH"].map((k) => Deno.env.get(k)) };
  const dir = await Deno.realPath(await Deno.makeTempDir());
  try {
    Deno.chdir(dir);
    Deno.env.delete("KV_PATH");
    // What `.env` says in the production checkout.
    Deno.env.set("ENVIRONMENT", "PROD");
    await Deno.mkdir(".data");
    for (const file of ["kv", "dev"]) {
      const kv = await Deno.openKv(`${dir}/.data/${file}.sqlite3`);
      await kv.set(["which"], file);
      kv.close();
    }
    await body(dir);
  } finally {
    Deno.chdir(before.cwd);
    ["ENVIRONMENT", "KV_PATH"].forEach((key, i) => {
      const value = before.env[i];
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    });
    await Deno.remove(dir, { recursive: true });
  }
}

Deno.test("backup copies a database that is open and being written to", async () => {
  const dir = await Deno.makeTempDir();
  const source = `${dir}/kv.sqlite3`;
  const kv = await Deno.openKv(source);
  try {
    await kv.set(["people", "astrid"], { name: "Astrid" });
    const path = await backupDatabase(source, { label: "deploy", note: "from-abc123" });
    assert(/\/backups\/deploy-\d{8}T\d{9}Z-from-abc123\.sqlite3$/.test(path), path);
    assertEquals((await Deno.stat(path)).mode! & 0o777, 0o600);
    await kv.set(["people", "astrid"], { name: "Changed later" });

    // A rollback puts the file back and opens it as the calendar does.
    const restored = await Deno.openKv(path);
    assertEquals((await restored.get(["people", "astrid"])).value, { name: "Astrid" });
    restored.close();
  } finally {
    kv.close();
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("backup keeps the newest few per label and leaves other files alone", async () => {
  const dir = await Deno.makeTempDir();
  const source = `${dir}/kv.sqlite3`;
  const kv = await Deno.openKv(source);
  await kv.set(["a"], 1);
  kv.close();
  try {
    await backupDatabase(source, { label: "manual", now: new Date("2020-01-01") });
    await Deno.writeTextFile(`${dir}/backups/notes.txt`, "mine");
    for (let day = 1; day <= 4; day++) {
      const now = new Date(Date.UTC(2026, 0, day));
      await backupDatabase(source, { label: "deploy", note: `from-v${9 - day}`, keep: 2, now });
    }
    assertEquals(await names(`${dir}/backups`), [
      "deploy-20260103T000000000Z-from-v6.sqlite3",
      "deploy-20260104T000000000Z-from-v5.sqlite3",
      "manual-20200101T000000000Z.sqlite3",
      "notes.txt",
    ]);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("a failed backup throws, leaves no partial file and prunes nothing", async () => {
  const dir = await Deno.makeTempDir();
  const source = `${dir}/kv.sqlite3`;
  const kv = await Deno.openKv(source);
  await kv.set(["a"], 1);
  kv.close();
  try {
    await backupDatabase(source, { label: "deploy", now: new Date("2020-01-01") });
    await Deno.writeTextFile(source, "this is not a database");
    await assertRejects(() => backupDatabase(source, { label: "deploy", keep: 1 }));
    await assertRejects(() => backupDatabase(`${dir}/missing.sqlite3`, { label: "deploy" }));
    assertEquals(await names(`${dir}/backups`), ["deploy-20200101T000000000Z.sqlite3"]);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("scripts write to dev unless told otherwise, whatever .env says", async () => {
  await inCheckout(async (dir) => {
    const ask = () => {
      throw new Error("must not ask for dev");
    };
    assertEquals(
      await writableDatabase({ action: "test", args: ["--force"], ask }),
      `${dir}/.data/dev.sqlite3`,
    );
    assertEquals(Deno.env.get("ENVIRONMENT"), "DEV");
  });
});

Deno.test("production needs --prod and the typed word", async () => {
  await inCheckout(async (dir) => {
    const live = `${dir}/.data/kv.sqlite3`;
    const run = (args: string[], answer: string | null) =>
      writableDatabase({ action: "test", args, ask: () => answer });

    await assertRejects(() => run(["--prod"], null), "nobody there to answer");
    await assertRejects(() => run(["--prod"], "y"));
    await assertRejects(() => run(["--prod", "--confirm=yes"], "production"));
    assertEquals(await run(["--prod"], "production"), live);
    assertEquals(await run(["--prod", "--confirm=production"], null), live);
    // The confirmation alone does not select production.
    assertEquals(await run(["--confirm=production"], null), `${dir}/.data/dev.sqlite3`);
  });
});

Deno.test("KV_PATH cannot smuggle in the live database", async () => {
  await inCheckout(async (dir) => {
    await Deno.symlink(`${dir}/.data/kv.sqlite3`, `${dir}/.data/link.sqlite3`);
    for (const path of ["kv", "link"]) {
      Deno.env.set("KV_PATH", `${dir}/.data/${path}.sqlite3`);
      await assertRejects(() => writableDatabase({ action: "test", args: [] }));
    }
  });
});

Deno.test("destructive scripts back up first, and not at all when refused", async () => {
  await inCheckout(async (dir) => {
    const wipe = (args: string[]) =>
      writableDatabase({ action: "wipe", destructive: true, args, ask: () => null });
    await assertRejects(() => wipe(["--prod"]));
    assertEquals(await names(`${dir}/.data`).then((all) => all.includes("backups")), false);

    await wipe(["--prod", "--confirm=production"]);
    const [saved] = await names(`${dir}/.data/backups`);
    const kv = await Deno.openKv(`${dir}/.data/backups/${saved}`);
    assertEquals((await kv.get(["which"])).value, "kv");
    kv.close();
  });
});
