import { Store } from "@/lib/store.ts";
import { loadSeedData } from "@/lib/seed.ts";
import { runScript, writableDatabase } from "./target.ts";

const force = Deno.args.includes("--force");
const seedDir = Deno.args.find((arg) => !arg.startsWith("--")) ?? "seed";
await runScript(async () => {
  const path = await writableDatabase({
    action: force
      ? "DELETE every person, member and invite, then load the seed files"
      : "load the seed files",
    destructive: force,
    // Seeding is the one flow allowed to create a dev DB from nothing.
    createIfMissing: true,
  });
  const store = await Store.open(path);

  try {
    const [people, groups, viewers, invites] = await Promise.all([
      store.listPeople(),
      store.listGroups(),
      store.listViewers(),
      store.listInvites(),
    ]);
    const hasData = people.length > 0 || groups.length > 0 || viewers.length > 0 ||
      invites.length > 0;
    if (hasData && !force) {
      console.error("Database is not empty. Re-run with --force to replace its seeded records.");
      Deno.exit(1);
    }

    const seed = await loadSeedData(`${Deno.cwd()}/${seedDir}`);
    if (force) {
      for (const person of people) await store.deletePerson(person.id);
      for (const viewer of viewers) await store.deleteViewer(viewer.id);
      for (const invite of invites) await store.deleteInvite(invite.token);
    }
    await store.setGroups(seed.groups);
    for (const person of seed.people) await store.upsertPerson(person);
    for (const viewer of seed.viewers) await store.upsertViewer(viewer);
    for (const link of seed.links) await store.upsertSignInLink(link);

    console.log(
      `Loaded ${seed.people.length} people, ${seed.groups.length} groups, and ${seed.viewers.length} viewers from ${seedDir}/`,
    );
  } finally {
    store.close();
  }
});
