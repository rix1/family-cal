import { SignInPage, type SignInPageProps } from "@/components/SignInPage.tsx";
import { getStore } from "@/lib/db.ts";
import { normalizeEmail } from "@/lib/email.ts";
import { t } from "@/lib/i18n.ts";
import { mailOptions, requestLogin } from "@/lib/login.ts";
import { ValidationError } from "@/lib/people.ts";
import { clientKey, RateLimiter } from "@/lib/rate_limit.ts";
import { HOME } from "@/lib/return_path.ts";
import { nextPath, sessionViewer } from "@/lib/viewer_auth.ts";
import { define } from "@/utils.ts";
import { page } from "fresh";

// Bound abuse of this unauthenticated endpoint without blocking a real household
// asking for a couple of links.
const loginLimiter = new RateLimiter({ windowMs: 10 * 60_000, max: 20 });

export const handlers = define.handlers({
  async GET(ctx) {
    const next = nextPath(ctx);
    if (await sessionViewer(ctx.req, await getStore())) {
      return new Response(null, { status: 303, headers: { location: next ?? HOME } });
    }
    return page<SignInPageProps>({ state: "start", next });
  },
  async POST(ctx) {
    const next = nextPath(ctx);
    const email = String((await ctx.req.formData()).get("email") ?? "").trim();
    if (!loginLimiter.check(clientKey(ctx.req, ctx.info)).allowed) {
      const error = t("login.rateLimited");
      return page<SignInPageProps>({ state: "start", next, email, error }, { status: 429 });
    }
    try {
      normalizeEmail(email);
    } catch (error) {
      if (!(error instanceof ValidationError)) throw error;
      const emailError = t("login.error.email");
      return page<SignInPageProps>({ state: "start", next, email, emailError }, { status: 400 });
    }
    // Never reveal whether the address is registered: the same page either way,
    // and without waiting for the mail, since the time it takes would tell.
    requestLogin(await getStore(), email, mailOptions(ctx), next)
      .catch((error) => console.error("Sign-in request failed:", error));
    return page<SignInPageProps>({ state: "sent", next, email });
  },
});

export default define.page<typeof handlers>(({ data }) => <SignInPage {...data} />);
