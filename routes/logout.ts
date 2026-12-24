import { getStore } from "@/lib/db.ts";
import { signOut } from "@/lib/viewer_auth.ts";
import { define } from "@/utils.ts";

/**
 * End this device's session and redirect home. POST-only so a cross-site GET
 * can't force logout. Other devices stay signed in; "sign out everywhere" on
 * the profile ends those too.
 */
export const handler = define.handlers({
  async POST(ctx) {
    const headers = new Headers({ location: "/" });
    for (const cookie of await signOut(await getStore(), ctx.req)) {
      headers.append("set-cookie", cookie);
    }
    return new Response(null, { status: 303, headers });
  },
});
