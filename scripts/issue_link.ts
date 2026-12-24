import { createPersonalLink } from "@/lib/login.ts";
import { createMember, feedUrl } from "@/lib/members.ts";
import { viewerIsActive } from "@/lib/model.ts";
import { Store } from "@/lib/store.ts";
import { runScript, writableDatabase } from "./target.ts";

function option(name: string): string | undefined {
  const index = Deno.args.indexOf(name);
  return index >= 0 ? Deno.args[index + 1] : undefined;
}

function usage(): never {
  console.error(
    [
      "Add a member and make their personal link:",
      '  deno task issue-link --name "Person" [--email who@example.com] [--groups no,dk] [--admin]',
      "Make a new personal link for someone who is already a member:",
      "  deno task issue-link --member ID",
      "See everyone's ID:",
      "  deno task issue-link --list",
      "Add --prod for the production database, and --base-url URL to change the address.",
    ].join("\n"),
  );
  Deno.exit(1);
}

const name = option("--name");
const memberId = option("--member");
const listing = Deno.args.includes("--list");
if (Deno.args.includes("--help") || (!name && !memberId && !listing)) usage();

const prod = Deno.args.includes("--prod");
// In dev, .env's BASE_URL is the production origin — print links that actually
// hit the dev server instead.
const baseUrl = option("--base-url") ??
  (prod ? Deno.env.get("BASE_URL") ?? "http://localhost:8000" : "http://localhost:3000");

async function list(store: Store): Promise<void> {
  for (const viewer of await store.listViewers()) {
    const notes = [viewer.isAdmin && "admin", !viewerIsActive(viewer) && "expired"];
    console.log([viewer.id, viewer.name, viewer.email, ...notes].filter(Boolean).join("  "));
  }
}

async function issue(store: Store): Promise<void> {
  const viewer = memberId ? await store.getViewer(memberId) : await createMember(store, {
    name: name!,
    email: option("--email"),
    follow: option("--groups")?.split(",") ?? "all",
    isAdmin: Deno.args.includes("--admin"),
  }, "issue-link");
  if (!viewer || !viewerIsActive(viewer)) {
    throw new Error("No active member has that ID. See --list.");
  }
  console.log(`Personal link for ${viewer.name} (${prod ? "PROD" : "dev"}, ID ${viewer.id}):`);
  console.log(await createPersonalLink(store, viewer, baseUrl, "issue-link"));
  console.log(`Calendar subscription: ${feedUrl(viewer, baseUrl)}`);
}

await runScript(async () => {
  const action = listing ? "list the members" : `make a personal link for ${name ?? memberId}`;
  const store = await Store.open(await writableDatabase({ action }));
  try {
    await (listing ? list(store) : issue(store));
  } finally {
    store.close();
  }
});
