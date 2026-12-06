import { getStore } from "@/lib/db.ts";
import { json } from "@/lib/http.ts";
import { t } from "@/lib/i18n.ts";
import { registerPasskey, registrationOptions, relyingParty } from "@/lib/passkeys.ts";
import { ValidationError } from "@/lib/people.ts";
import { sessionViewer } from "@/lib/viewer_auth.ts";
import { define } from "@/utils.ts";

/**
 * Adds a passkey to the signed-in viewer, driven by the button on the profile
 * page: `options` hands the browser a challenge, `register` stores the
 * credential it created. Removing one is a plain form post on /profile/.
 */
export const handler = define.handlers({
  async POST(ctx) {
    const store = await getStore();
    const viewer = await sessionViewer(ctx.req, store);
    if (!viewer) return json({ error: "sign in with a family access link" }, 404);

    let payload: Record<string, unknown>;
    try {
      payload = await ctx.req.json();
    } catch {
      return json({ error: "invalid JSON body" }, 400);
    }
    const rp = relyingParty(ctx.url);

    try {
      if (payload?.action === "options") {
        return json(await registrationOptions(store, viewer, rp));
      }
      if (payload?.action === "register") {
        const userAgent = ctx.req.headers.get("user-agent");
        await registerPasskey(store, viewer, rp, payload.response, userAgent);
        return json({ registered: true });
      }
    } catch (error) {
      if (error instanceof ValidationError) {
        return json({ error: t("passkey.error.registerFailed") }, 400);
      }
      throw error;
    }
    return json({ error: "unknown action" }, 400);
  },
});
