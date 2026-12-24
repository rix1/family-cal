/**
 * The other process of the test in store_test.ts: a script writing to the
 * database the server has open. Arguments: the file, a name, how many rounds.
 */

import { Store } from "../lib/store.ts";

/** Counts up a signup and adds a log entry, over and over. Every one has to be there afterwards. */
export async function writeAlong(store: Store, name: string, rounds: number): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await store.updateInvite("shared", (invite) => ({ ...invite, uses: (invite.uses ?? 0) + 1 }));
    await store.appendAudit({ at: `${name}-${i}`, actor: name, action: "test" });
    await store.updatePeople(
      (people) => {
        const shared = people.get("shared")!;
        return new Map([["shared", { ...shared, notes: `${shared.notes}${name}` }]]);
      },
      { actorId: name, actor: name },
    );
  }
}

if (import.meta.main) {
  const [path, name, rounds] = Deno.args;
  const store = await Store.open(path);
  console.log("ready");
  await writeAlong(store, name, Number(rounds));
  store.close();
}
