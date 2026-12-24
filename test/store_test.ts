import { Store } from "../lib/store.ts";
import { assert, assertEquals } from "./asserts.ts";
import { member } from "./fixtures.ts";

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

Deno.test("Store upsert/get/delete round-trips a person", async () => {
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

    await store.deletePerson("test-1");
    assertEquals(await store.getPerson("test-1"), null);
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
