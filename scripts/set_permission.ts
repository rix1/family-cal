import { Store } from "@/lib/store.ts";
import { runScript, writableDatabase } from "./target.ts";

function option(name: string): string | undefined {
  const index = Deno.args.indexOf(name);
  return index >= 0 ? Deno.args[index + 1] : undefined;
}

const token = option("--token");
const admin = option("--admin");
if (!token || !["true", "false"].includes(admin ?? "")) {
  console.error('Usage: deno task set-permission --token "..." --admin true|false [--prod]');
  Deno.exit(1);
}

await runScript(async () => {
  const store = await Store.open(await writableDatabase({ action: "change who is an admin" }));
  try {
    const updated = await store.updateViewer(token, (viewer) => ({
      ...viewer,
      isAdmin: admin === "true",
    }));
    if (!updated) {
      console.error("Viewer token not found.");
      Deno.exit(1);
    }
    console.log(`${updated.name}: isAdmin=${updated.isAdmin}`);
  } finally {
    store.close();
  }
});
