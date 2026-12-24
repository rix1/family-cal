import { requireAnotherAdmin } from "@/lib/members.ts";
import { Store } from "@/lib/store.ts";
import { ValidationError } from "@/lib/validation.ts";
import { runScript, writableDatabase } from "./target.ts";

function option(name: string): string | undefined {
  const index = Deno.args.indexOf(name);
  return index >= 0 ? Deno.args[index + 1] : undefined;
}

const id = option("--member");
const admin = option("--admin");
if (!id || !["true", "false"].includes(admin ?? "")) {
  console.error(
    "Usage: deno task set-permission --member ID --admin true|false [--prod]\n" +
      "IDs: deno task issue-link --list",
  );
  Deno.exit(1);
}

await runScript(async () => {
  const store = await Store.open(await writableDatabase({ action: "change who is an admin" }));
  try {
    const updated = await store.updateMembership(id, (viewer, members) => {
      if (admin === "false") requireAnotherAdmin(id, members);
      return { ...viewer, isAdmin: admin === "true" };
    });
    if (!updated) {
      console.error("No member has that ID.");
      Deno.exit(1);
    }
    console.log(`${updated.name}: isAdmin=${updated.isAdmin}`);
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error;
    console.error(error.message);
    Deno.exit(1);
  } finally {
    store.close();
  }
});
