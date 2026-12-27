import { ProfilePage } from "@/components/ProfilePage.tsx";
import { CopyButton } from "@/islands/CopyButton.tsx";
import { deviceLabel } from "@/lib/audit.ts";
import { getStore } from "@/lib/db.ts";
import { publicOrigin } from "@/lib/env.ts";
import { feedEtag, feedOptionsForViewer } from "@/lib/feed.ts";
import { feedSyncState } from "@/lib/feed_activity.ts";
import { feedStatus } from "@/lib/feed_status.ts";
import { t } from "@/lib/i18n.ts";
import { feedUrl, replaceFeedToken } from "@/lib/members.ts";
import { answerProfileForm } from "@/lib/profile_form.ts";
import { sessionViewer, signInFirst } from "@/lib/viewer_auth.ts";
import { define } from "@/utils.ts";
import { page } from "fresh";

/** The birthdays in the calendar people already use, by the way that suits their device. */
export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await sessionViewer(ctx.req, store);
    if (!viewer) return signInFirst(ctx);
    const [feedActivity, currentEtag] = await Promise.all([
      store.getFeedActivity(viewer.feedToken),
      feedEtag(store, feedOptionsForViewer(viewer, await store.listGroups())),
    ]);
    const device = deviceLabel(ctx.req.headers.get("user-agent"));
    return page({
      viewerName: viewer.name,
      isAdmin: viewer.isAdmin,
      feedUrl: feedUrl(viewer, publicOrigin(ctx.url)),
      sync: feedSyncState(feedActivity, currentEtag),
      device: device === "iPhone" || device === "iPad"
        ? "iphone" as const
        : device === "Android"
        ? "android" as const
        : "computer" as const,
      saved: ctx.url.searchParams.get("saved"),
    });
  },
  POST: (ctx) =>
    answerProfileForm(ctx, "/profile/calendar", async (action, { store, viewer }) => {
      if (action !== "replace-calendar-link") return;
      await replaceFeedToken(store, viewer);
      return "calendar-link";
    }),
});

export default define.page<typeof handlers>(({ data }) => {
  const { device } = data;
  const status = data.sync.state === "never" ? null : feedStatus(data.sync);
  const google = (cls: string) => (
    <a
      class={`btn ${cls}`}
      href={`https://calendar.google.com/calendar/r?cid=${encodeURIComponent(data.feedUrl)}`}
      target="_blank"
      rel="noopener noreferrer"
    >
      {t("profile.feed.google")}
    </a>
  );
  const apple = (cls: string) => (
    <a class={`btn ${cls}`} href={data.feedUrl.replace(/^https?:/, "webcal:")}>
      {t("profile.feed.apple")}
    </a>
  );
  return (
    <ProfilePage
      title={t("profile.page.calendar")}
      intro={t("profile.feed.body")}
      viewerName={data.viewerName}
      isAdmin={data.isAdmin}
      flash={data.saved === "calendar-link" ? t("profile.flash.feedReplaced") : undefined}
    >
      <section class="card mt-6 grid gap-5 p-5 sm:p-6">
        {status && (
          <div class="flex items-start gap-2.5 rounded-lg bg-inset px-3 py-2.5">
            <span class={`mt-1.5 size-2 shrink-0 rounded-full ${status.dot}`} />
            <p class="leading-relaxed text-ink-2">
              <strong class="font-medium">{status.label}.</strong> {status.body}
            </p>
          </div>
        )}

        {device === "iphone" && (
          <>
            {apple("btn-primary btn-lg w-full")}
            <p class="leading-relaxed text-ink-2">{t("help.phone.iphone.3")}</p>
          </>
        )}
        {device === "android" && (
          <ol class="grid list-decimal gap-2 pl-6 leading-relaxed">
            <li>{t("help.phone.android.1")}</li>
            <li>
              {t("help.phone.android.2", {
                page: t("profile.page.calendar"),
                google: t("profile.feed.google"),
              })}
            </li>
            <li>{t("help.phone.android.3")}</li>
          </ol>
        )}
        {device === "computer" && (
          <div class="flex flex-wrap gap-2">
            {google("btn-primary")}
            {apple("btn-ghost")}
          </div>
        )}
      </section>

      <details class="card mt-4 px-5 sm:px-6">
        <summary class="flex min-h-14 cursor-pointer items-center font-semibold">
          {t("profile.feed.more")}
        </summary>
        <div class="grid gap-5 pb-6">
          {device !== "computer" && (
            <div class="flex flex-wrap gap-2">
              {google("btn-ghost")}
              {device === "android" && apple("btn-ghost")}
            </div>
          )}
          <div>
            <div class="flex items-center gap-2">
              <input
                readonly
                value={data.feedUrl}
                aria-label={t("profile.feed.urlLabel")}
                class="input font-mono"
              />
              <CopyButton
                value={data.feedUrl}
                label={t("profile.feed.copy")}
                copiedLabel={t("common.copied")}
              />
            </div>
            <p class="mt-2 text-sm leading-relaxed text-ink-3">{t("profile.feed.private")}</p>
          </div>
          <form method="post" class="grid justify-items-start gap-3 border-t border-line pt-5">
            <input type="hidden" name="action" value="replace-calendar-link" />
            <p class="leading-relaxed text-ink-2">{t("profile.feed.replace.body")}</p>
            <button type="submit" class="btn btn-ghost">{t("profile.feed.replace.button")}</button>
          </form>
        </div>
      </details>

      <a
        href="/about?open=phone#phone"
        class="mt-3 inline-flex min-h-11 items-center font-medium text-accent-2 underline underline-offset-2"
      >
        {t("profile.feed.help")}
      </a>
    </ProfilePage>
  );
});
