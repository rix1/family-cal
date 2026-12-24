import { CardPage } from "@/components/CardPage.tsx";
import { PasskeyButton } from "@/islands/PasskeyButton.tsx";
import { getStore } from "@/lib/db.ts";
import { t } from "@/lib/i18n.ts";
import { declinePasskeyOffer, passkeyOfferDue } from "@/lib/passkeys.ts";
import { HOME, signInUrl } from "@/lib/return_path.ts";
import { nextPath, sessionViewer } from "@/lib/viewer_auth.ts";
import { define } from "@/utils.ts";
import { page } from "fresh";

function redirect(location: string): Response {
  return new Response(null, { status: 303, headers: { location } });
}

/**
 * The stop between getting in and the page they came for: offer the quicker way
 * of signing in to someone who doesn't have it, once. For someone who joined
 * without an email this is also where they learn how to get back in. Every
 * answer leads on to `next`, and so does opening it with nothing to offer.
 */
export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await sessionViewer(ctx.req, store);
    if (!viewer) return redirect(signInUrl(nextPath(ctx)));
    const next = nextPath(ctx) ?? HOME;
    if (!await passkeyOfferDue(store, viewer)) return redirect(next);
    return page({ next, hasEmail: Boolean(viewer.email) });
  },
  async POST(ctx) {
    const store = await getStore();
    const viewer = await sessionViewer(ctx.req, store);
    if (!viewer) return redirect(signInUrl(nextPath(ctx)));
    await declinePasskeyOffer(store, viewer);
    return redirect(nextPath(ctx) ?? HOME);
  },
});

export default define.page<typeof handlers>(({ data: { next, hasEmail } }) => (
  <CardPage title={hasEmail ? t("login.passkey.offer.title") : t("noEmail.title")}>
    <p class="mt-3 leading-relaxed text-ink-2">
      {hasEmail ? t("login.passkey.offer.body") : t("noEmail.body")}
    </p>
    <div class="mt-6 grid gap-5">
      <PasskeyButton
        mode="register"
        class="btn btn-primary btn-lg w-full"
        next={next}
        whenUnsupported={hasEmail ? "leave" : "hide"}
      />
      {!hasEmail && <p class="leading-relaxed text-ink-2">{t("noEmail.askInviter")}</p>}
      <form method="post">
        <button type="submit" class="btn btn-ghost w-full">
          {hasEmail ? t("login.passkey.offer.later") : t("noEmail.continue")}
        </button>
      </form>
    </div>
    <p class="mt-5 text-sm leading-relaxed text-ink-3">{t("login.passkey.offer.note")}</p>
  </CardPage>
));
