import { ADMIN_COOKIE, clearCookie, VIEWER_COOKIE } from "@/lib/auth_cookies.ts";
import { getStore } from "@/lib/db.ts";
import { recordSignOut } from "@/lib/login.ts";
import { sessionViewer } from "@/lib/viewer_auth.ts";
import { define } from "@/utils.ts";

/**
 * Clear both sessions on this device and redirect home. POST-only so a
 * cross-site GET can't force logout. The key itself stays valid for the
 * person's other devices; "sign out everywhere" on the profile retires it.
 */
export const handler = define.handlers({
  async POST(ctx) {
    const store = await getStore();
    const viewer = await sessionViewer(ctx.req, store);
    if (viewer) await recordSignOut(store, viewer, ctx.req.headers.get("user-agent"));
    const headers = new Headers({ location: "/" });
    headers.append("set-cookie", clearCookie(VIEWER_COOKIE));
    headers.append("set-cookie", clearCookie(ADMIN_COOKIE));
    return new Response(null, { status: 303, headers });
  },
});
