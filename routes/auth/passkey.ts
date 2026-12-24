import { getStore } from "@/lib/db.ts";
import { publicOrigin } from "@/lib/env.ts";
import { json } from "@/lib/http.ts";
import { t } from "@/lib/i18n.ts";
import { loginOptions, loginWithPasskey, relyingParty } from "@/lib/passkeys.ts";
import { ValidationError } from "@/lib/people.ts";
import { clientKey, RateLimiter } from "@/lib/rate_limit.ts";
import { HOME, returnPath } from "@/lib/return_path.ts";
import { define } from "@/utils.ts";

// Unauthenticated, like /login. One sign-in is two requests (options + verify).
const passkeyLimiter = new RateLimiter({ windowMs: 10 * 60_000, max: 40 });

/**
 * Passkey sign-in for the login page. `options` hands the browser a challenge;
 * `verify` checks the signed result and, like a redeemed magic link, starts a
 * session on this device and says where to go: the checked `next`, or the calendar.
 */
export const handler = define.handlers({
  async POST(ctx) {
    if (!passkeyLimiter.check(clientKey(ctx.req, ctx.info)).allowed) {
      return json({ error: t("login.rateLimited") }, 429);
    }
    let payload: Record<string, unknown>;
    try {
      payload = await ctx.req.json();
    } catch {
      return json({ error: "invalid JSON body" }, 400);
    }
    const rp = relyingParty(ctx.url);

    if (payload?.action === "options") return json(await loginOptions(rp));
    if (payload?.action === "verify") {
      let cookie: string;
      try {
        ({ cookie } = await loginWithPasskey(await getStore(), rp, payload.response, ctx.req));
      } catch (error) {
        // One neutral message: never say whether the passkey or its owner is known.
        if (error instanceof ValidationError) {
          return json({ error: t("passkey.error.rejected") }, 400);
        }
        throw error;
      }
      const next = returnPath(payload.next, publicOrigin(ctx.url));
      const response = json({ redirect: next ?? HOME });
      response.headers.append("set-cookie", cookie);
      return response;
    }
    return json({ error: "unknown action" }, 400);
  },
});
