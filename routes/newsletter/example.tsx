import { AppHeader } from "@/components/AppHeader.tsx";
import { getStore } from "@/lib/db.ts";
import { featureEnabled } from "@/lib/flags.ts";
import { t } from "@/lib/i18n.ts";
import { newsletterProfileUrl, renderNewsletterEmail } from "@/lib/newsletter.ts";
import { EXAMPLE_ISSUE } from "@/lib/newsletter_example.ts";
import { sessionViewer } from "@/lib/viewer_auth.ts";
import { define } from "@/utils.ts";
import { HttpError, page } from "fresh";

/**
 * Shows a made-up newsletter issue exactly as a real one lands in the inbox,
 * so members know what they're subscribing to. The
 * email renders in a sandboxed iframe so its inline styles stay isolated from
 * the page (and vice versa).
 */
export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await sessionViewer(ctx.req, store);
    if (!viewer) throw new HttpError(404, t("error.requiresLink"));
    if (!await featureEnabled(store, "newsletter", viewer)) {
      throw new HttpError(404, t("error.notFound.message"));
    }
    return page({
      viewerName: viewer.name,
      adminUrl: viewer.isAdmin ? "/admin/" : undefined,
      emailHtml: renderNewsletterEmail(EXAMPLE_ISSUE, newsletterProfileUrl()),
    });
  },
});

export default define.page<typeof handlers>(({ data }) => (
  <>
    <title>{`${t("newsletter.example.title")} | ${t("app.name")}`}</title>
    <div class="min-h-screen">
      <AppHeader
        title={t("newsletter.example.title")}
        viewerName={data.viewerName}
        adminUrl={data.adminUrl}
        logoutUrl="/logout"
      />
      <main class="mx-auto max-w-3xl px-4 pb-20 pt-8">
        <h1 class="text-2xl font-semibold tracking-tight">{t("newsletter.example.title")}</h1>
        <p class="mt-2 leading-relaxed text-ink-2">{t("newsletter.example.intro")}</p>
        <iframe
          srcdoc={data.emailHtml}
          sandbox=""
          title={t("newsletter.example.title")}
          class="mt-6 h-[75vh] w-full rounded-xl border border-line bg-white"
        />
      </main>
    </div>
  </>
));
