import { BrandMark } from "@/components/AppHeader.tsx";
import { PasskeyButton } from "@/islands/PasskeyButton.tsx";
import { getStore } from "@/lib/db.ts";
import { t } from "@/lib/i18n.ts";
import { declinePasskeyOffer, passkeyOfferDue } from "@/lib/passkeys.ts";
import { sessionViewer } from "@/lib/viewer_auth.ts";
import { define } from "@/utils.ts";
import { page } from "fresh";

function redirect(location: string): Response {
  return new Response(null, { status: 303, headers: { location } });
}

/**
 * The stop between an emailed sign-in link and the calendar: offer a passkey
 * to someone who has none, once. Adding it or answering "not now" both lead on
 * to the calendar, and so does opening this page when there is nothing to offer.
 */
export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await sessionViewer(ctx.req, store);
    if (!viewer) return redirect("/login");
    if (!await passkeyOfferDue(store, viewer)) return redirect("/calendar/");
    return page({});
  },
  async POST(ctx) {
    const store = await getStore();
    const viewer = await sessionViewer(ctx.req, store);
    if (!viewer) return redirect("/login");
    await declinePasskeyOffer(store, viewer);
    return redirect("/calendar/");
  },
});

export default define.page<typeof handlers>(() => (
  <>
    <title>{`${t("login.passkey.offer.title")} | ${t("app.name")}`}</title>
    <main class="grid min-h-screen place-items-center px-4 py-12">
      <div class="w-full max-w-md">
        <div class="card p-6 sm:p-8">
          <BrandMark />
          <p class="kicker mt-8">{t("login.passkey.offer.kicker")}</p>
          <h1 class="mt-2 text-2xl font-semibold tracking-tight">
            {t("login.passkey.offer.title")}
          </h1>
          <p class="mt-3 leading-relaxed text-ink-2">
            {t("login.passkey.offer.body")}
          </p>
          <div class="mt-6 grid gap-3">
            <PasskeyButton
              mode="register"
              class="btn btn-primary w-full"
              next="/calendar/"
              skipUnsupported
            />
            <form method="post">
              <button type="submit" class="btn btn-ghost w-full">
                {t("login.passkey.offer.later")}
              </button>
            </form>
          </div>
          <p class="mt-6 border-t border-line pt-5 text-sm leading-relaxed text-ink-3">
            {t("login.passkey.offer.note")}
          </p>
        </div>
      </div>
    </main>
  </>
));
