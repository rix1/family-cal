import { getStore } from "@/lib/db.ts";
import { featureEnabled } from "@/lib/flags.ts";
import { t, translate } from "@/lib/i18n.ts";
import { memberIdFromLink, unsubscribeMember } from "@/lib/newsletter_unsubscribe.ts";
import type { Store } from "@/lib/store.ts";
import { define, type State } from "@/utils.ts";
import { HttpError, page } from "fresh";

/**
 * Checks the link and shows the page in the reader's language. It works at every
 * launch stage: whoever holds a signed link has had the newsletter. Anyone else
 * hears about the newsletter only once it is open to all.
 */
async function memberIdFor(ctx: { url: URL; state: State }, store: Store): Promise<string> {
  const id = await memberIdFromLink(ctx.url);
  if (!id) {
    const known = await featureEnabled(store, "newsletter", null);
    const key = known ? "newsletter.unsubscribe.invalid" : "error.notFound.message";
    throw new HttpError(404, translate(ctx.state.locale, key));
  }
  ctx.state.locale = (await store.getViewer(id))?.locale ?? ctx.state.locale;
  return id;
}

export const handlers = define.handlers({
  /** Changes nothing: mail scanners and link previews open every link they see. */
  async GET(ctx) {
    await memberIdFor(ctx, await getStore());
    return page({ done: false });
  },
  /** The button below, or a mail program's own. Those want an answer, not a redirect. */
  async POST(ctx) {
    const store = await getStore();
    await unsubscribeMember(store, await memberIdFor(ctx, store));
    return page({ done: true });
  },
});

export default define.page<typeof handlers>(({ data }) => (
  <>
    <title>{`${t("newsletter.unsubscribe.title")} | ${t("app.name")}`}</title>
    <meta name="robots" content="noindex" />
    <main class="mx-auto grid min-h-screen max-w-md content-center px-4 py-10">
      <div class="card grid gap-4 p-6">
        <h1 class="text-2xl font-semibold tracking-tight">{t("newsletter.unsubscribe.title")}</h1>
        {data.done
          ? (
            <>
              <p role="status" class="leading-relaxed">{t("newsletter.unsubscribe.done")}</p>
              <p class="leading-relaxed text-ink-2">
                {t("newsletter.unsubscribe.again")}{" "}
                <a href="/profile/" class="font-medium text-accent-2 underline underline-offset-2">
                  {t("newsletter.unsubscribe.profile")}
                </a>.
              </p>
            </>
          )
          : (
            // No action: it posts back to this address, signature included.
            <form method="post" class="grid gap-4">
              <p class="leading-relaxed">{t("newsletter.unsubscribe.ask")}</p>
              <button type="submit" class="btn btn-primary">
                {t("newsletter.unsubscribe.button")}
              </button>
            </form>
          )}
      </div>
    </main>
  </>
));
