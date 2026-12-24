import { Store } from "../lib/store.ts";
import { assert, assertEquals, assertRejects } from "./asserts.ts";
import { member } from "./fixtures.ts";
import { writeAlong } from "./write_along.ts";

async function freshStore(): Promise<Store> {
  // ":memory:" gives each test an isolated, ephemeral KV.
  return await Store.open(":memory:");
}

Deno.test("Store is empty on first open", async () => {
  const store = await freshStore();
  try {
    assertEquals(await store.listPeople(), []);
    assertEquals(await store.listGroups(), []);
    assertEquals(await store.listViewers(), []);
    assertEquals(await store.getViewer("missing"), null);
    assertEquals(await store.listInvites(), []);
    assertEquals(await store.getInvite("missing"), null);
  } finally {
    store.close();
  }
});

Deno.test("Store upsert/get round-trips a person", async () => {
  const store = await freshStore();
  try {
    await store.upsertPerson({
      id: "test-1",
      name: "Test",
      born: "2000-01-02",
      died: null,
      affiliation: "no",
      notes: "hi",
    });
    assertEquals((await store.getPerson("test-1"))?.name, "Test");

    await store.upsertPerson({
      id: "test-1",
      name: "Test Renamed",
      born: "2000-01-02",
      died: null,
      affiliation: "no",
      notes: "hi",
    });
    assertEquals((await store.getPerson("test-1"))?.name, "Test Renamed");
  } finally {
    store.close();
  }
});

Deno.test("Store setGroups replaces group configuration", async () => {
  const store = await freshStore();
  try {
    await store.setGroups([{ key: "family", label: "Family", color: "teal" }]);
    assertEquals(await store.listGroups(), [{ key: "family", label: "Family", color: "teal" }]);
  } finally {
    store.close();
  }
});

Deno.test("Store audit is most-recent-first", async () => {
  const store = await freshStore();
  try {
    await store.appendAudit({
      at: "2024-01-01T00:00:00.000Z",
      actor: "a",
      action: "create",
      targetId: "1",
    });
    await store.appendAudit({
      at: "2024-02-01T00:00:00.000Z",
      actor: "b",
      action: "update",
      targetId: "1",
    });
    const audit = await store.listAudit();
    assertEquals(audit.length, 2);
    assertEquals(audit[0].actor, "b"); // newest first
    assert(audit[0].at > audit[1].at);
  } finally {
    store.close();
  }
});

Deno.test("Store upsertViewer round-trips members", async () => {
  const store = await freshStore();
  try {
    const kari = member("kari", "Kari", { email: "kari@example.com", follow: ["no"] });
    await store.upsertViewer(kari);
    assertEquals(await store.getViewer("kari"), kari);
    await store.deleteViewer("kari");
    assertEquals(await store.getViewer("kari"), null);
  } finally {
    store.close();
  }
});

Deno.test("Store keeps one newsletter a month, and deletes it only when allowed", async () => {
  const store = await freshStore();
  try {
    assertEquals(await store.listNewsletterIssues(), []);
    const issue = {
      id: "2026-07",
      month: "2026-07",
      subject: "Familiekalenderen: bursdager i juli 2026",
      intro: "Hei",
      createdAt: "2026-06-24T00:00:00.000Z",
      updatedAt: "2026-06-24T00:00:00.000Z",
      status: "draft" as const,
    };
    assertEquals(await store.createNewsletterIssue(issue), true);
    assertEquals(await store.createNewsletterIssue({ ...issue, intro: "Hallo" }), false);
    assertEquals(await store.listNewsletterIssues(), [issue]);
    await store.deleteNewsletterIssue(issue.id, () => false);
    assertEquals(await store.getNewsletterIssue(issue.id), issue);
    await store.deleteNewsletterIssue(issue.id, () => true);
    assertEquals(await store.getNewsletterIssue(issue.id), null);
  } finally {
    store.close();
  }
});

Deno.test("Store persists invite capabilities", async () => {
  const store = await freshStore();
  try {
    const invite = {
      token: "family-invite",
      createdAt: "2026-06-08T12:00:00Z",
      expiresAt: "2026-06-15T12:00:00Z",
      isAdmin: true,
    };
    await store.upsertInvite(invite);
    assertEquals(await store.getInvite(invite.token), invite);
    assertEquals(await store.listInvites(), [invite]);
    await store.deleteInvite(invite.token);
    assertEquals(await store.getInvite(invite.token), null);
  } finally {
    store.close();
  }
});

Deno.test("Store round-trips passkeys", async () => {
  const store = await freshStore();
  try {
    const passkey = {
      id: "credential-1",
      viewerId: "kari",
      userHandle: "handle",
      publicKey: "pQECAyYgASFYIA",
      counter: 0,
      label: "Mac",
      transports: ["internal"],
      createdAt: "2026-12-05T12:00:00Z",
    };
    assertEquals(await store.getPasskey("credential-1"), null);
    await store.upsertPasskey(passkey);
    assertEquals(await store.getPasskey("credential-1"), passkey);
    assertEquals(await store.listPasskeys(), [passkey]);
    await store.deletePasskey("credential-1");
    assertEquals(await store.listPasskeys(), []);
  } finally {
    store.close();
  }
});

Deno.test("Store round-trips sessions and sign-in links", async () => {
  const store = await freshStore();
  try {
    const session = {
      id: "hash",
      viewerId: "kari",
      epoch: 0,
      method: "email" as const,
      device: "Mac",
      createdAt: "2026-06-08T12:00:00Z",
      lastSeenAt: "2026-06-08T12:00:00Z",
      expiresAt: "2099-06-08T12:00:00Z",
    };
    await store.upsertSession(session);
    assertEquals(await store.getSession("hash"), session);
    assertEquals(await store.listSessions(), [session]);
    await store.deleteSession("hash");
    assertEquals(await store.getSession("hash"), null);

    const link = {
      id: "hash",
      viewerId: "kari",
      kind: "personal" as const,
      epoch: 0,
      createdAt: "2026-06-08T12:00:00Z",
    };
    await store.upsertSignInLink(link);
    assertEquals(await store.getSignInLink("hash"), link);
    await store.deleteSignInLink("hash");
    assertEquals(await store.listSignInLinks(), []);
  } finally {
    store.close();
  }
});

Deno.test("concurrent updates of one record all land, each on the newest version", async () => {
  const store = await freshStore();
  try {
    await store.setGroups([]);
    const keys = Array.from({ length: 25 }, (_, index) => `gren-${index}`);
    await Promise.all(
      keys.map((key) =>
        store.updateGroups((groups) => [...groups, { key, label: key, color: "blue" }])
      ),
    );
    assertEquals((await store.listGroups()).map(({ key }) => key).sort(), [...keys].sort());
  } finally {
    store.close();
  }
});

Deno.test("an update leaves missing and declined records alone", async () => {
  const store = await freshStore();
  try {
    assertEquals(await store.updateViewer("missing", (viewer) => ({ ...viewer, name: "X" })), null);
    assertEquals(await store.listViewers(), []);

    await store.upsertViewer(member("kari", "Kari"));
    assertEquals(await store.updateViewer("kari", () => null), null);
    assertEquals((await store.getViewer("kari"))?.name, "Kari");
  } finally {
    store.close();
  }
});

Deno.test("two processes writing at once both get everything stored, once", async () => {
  const dir = await Deno.makeTempDir();
  const path = `${dir}/kv.sqlite3`;
  const store = await Store.open(path);
  try {
    await store.setGroups([{ key: "no", label: "Family", color: "blue" }]);
    await store.upsertInvite({
      token: "shared",
      createdAt: "2026-01-01T00:00:00.000Z",
      expiresAt: "2099-01-01T00:00:00.000Z",
      isAdmin: false,
    });
    await store.upsertPerson({
      id: "shared",
      name: "Astrid",
      born: null,
      died: null,
      affiliation: "no",
      notes: "",
    });
    const rounds = 150;
    const script = new Deno.Command(Deno.execPath(), {
      args: [
        ...["run", "--quiet", "--allow-read", "--allow-write", "test/write_along.ts"],
        ...[path, "b", String(rounds)],
      ],
      stdout: "piped",
      stderr: "piped",
    }).spawn();
    const output = script.stdout.getReader();
    await output.read(); // It has the database open now.
    await writeAlong(store, "a", rounds);
    await output.cancel();
    const stderr = await new Response(script.stderr).text();
    assertEquals((await script.status).code, 0, stderr);

    // Nothing lost, and nothing stored by both a failed try and its repetition.
    assertEquals((await store.getInvite("shared"))?.uses, 2 * rounds);
    const audit = (await store.listAudit(10 * rounds)).map((entry) => entry.at);
    assertEquals([audit.length, new Set(audit).size], [2 * rounds, 2 * rounds]);
    const notes = (await store.getPerson("shared"))!.notes;
    for (const name of ["a", "b"]) assertEquals(notes.split(name).length - 1, rounds);
    assertEquals((await store.listChanges()).length, 2 * rounds);
  } finally {
    store.close();
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("a write waits for another process, but not for ever, and only for that", async () => {
  const kv = await Deno.openKv(":memory:");
  let answers: Error[] = [];
  let tries = 0;
  const store = new Store(
    new Proxy(kv, {
      get(target, name) {
        const value = Reflect.get(target, name);
        if (name === "set") {
          return (...args: Parameters<Deno.Kv["set"]>) => {
            tries++;
            const error = answers.shift();
            return error ? Promise.reject(error) : target.set(...args);
          };
        }
        return typeof value === "function" ? value.bind(target) : value;
      },
    }),
  );
  const locked = () => new TypeError("database is locked");
  answers = [locked(), locked()];
  await store.upsertViewer(member("kari", "Kari"));
  assertEquals([(await store.getViewer("kari"))?.name, tries], ["Kari", 3]);

  // After any other error the write may have been stored, so it isn't repeated.
  tries = 0;
  answers = [new TypeError("disk I/O error")];
  await assertRejects(() => store.upsertViewer(member("odd", "Odd")), "disk");
  assertEquals(tries, 1);

  const { now } = Date;
  try {
    Date.now = () => now() + tries * 1000;
    tries = 0;
    answers = Array.from({ length: 50 }, locked);
    await assertRejects(() => store.upsertViewer(member("odd", "Odd")), "locked");
    assert(tries < 6, `tried ${tries} times`);
  } finally {
    Date.now = now;
    store.close();
  }
});
