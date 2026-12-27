import { ProfilePage, SwitchForm } from "@/components/ProfilePage.tsx";
import { getStore } from "@/lib/db.ts";
import { featureEnabled } from "@/lib/flags.ts";
import { t } from "@/lib/i18n.ts";
import { mailAddress } from "@/lib/members.ts";
import { clearNewsletterPreference, setNewsletterPreference } from "@/lib/newsletter.ts";
import { answerProfileForm } from "@/lib/profile_form.ts";
import { setReminders } from "@/lib/reminders.ts";
import { sessionViewer, signInFirst } from "@/lib/viewer_auth.ts";
import { define } from "@/utils.ts";
import { page } from "fresh";

/** The mail you get, of the kinds that are launched for you. */
export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await sessionViewer(ctx.req, store);
    if (!viewer) return signInFirst(ctx);
    const newsletter = await featureEnabled(store, "newsletter", viewer);
    const reminders = await featureEnabled(store, "reminders", viewer);
    if (!newsletter && !reminders) {
      return new Response(null, { status: 303, headers: { location: "/profile/" } });
    }
    return page({
      viewerName: viewer.name,
      isAdmin: viewer.isAdmin,
      email: viewer.email ?? "",
      emailVerified: mailAddress(viewer) !== null,
      // Undefined where the newsletter is not launched for this member.
      subscribed: newsletter ? Boolean(viewer.newsletter) : undefined,
      // Undefined where the reminders are not launched for this member.
      reminders: reminders ? Boolean(viewer.remindersSince) : undefined,
      saved: ctx.url.searchParams.get("saved"),
    });
  },
  POST: (ctx) =>
    answerProfileForm(ctx, "/profile/mail", async (action, { store, viewer }) => {
      if (action === "subscribe" || action === "unsubscribe") {
        if (!await featureEnabled(store, "newsletter", viewer)) return;
        if (action === "subscribe") {
          await setNewsletterPreference(store, viewer);
          return "subscribed";
        }
        await clearNewsletterPreference(store, viewer);
        return "unsubscribed";
      }
      if (action === "reminders-on" || action === "reminders-off") {
        if (!await featureEnabled(store, "reminders", viewer)) return;
        await setReminders(store, viewer, action === "reminders-on");
        return action;
      }
    }),
});

/** An address with ?saved= must not tell of a kind of mail this member doesn't have. */
function flash(
  saved: string | null,
  has: { newsletter: boolean; reminders: boolean },
): string | undefined {
  if (has.newsletter && saved === "subscribed") return t("profile.flash.subscribed");
  if (has.newsletter && saved === "unsubscribed") return t("profile.flash.unsubscribed");
  if (has.reminders && saved === "reminders-on") return t("profile.flash.remindersOn");
  if (has.reminders && saved === "reminders-off") return t("profile.flash.remindersOff");
}

export default define.page<typeof handlers>(({ data }) => {
  const newsletter = data.subscribed !== undefined;
  const reminders = data.reminders !== undefined;
  // Without a confirmed address, mail can only be switched off.
  const canSwitch = (on: boolean | undefined) => data.emailVerified || on;
  return (
    <ProfilePage
      title={t("profile.page.mail")}
      intro={data.emailVerified ? t("profile.mail.sentTo", { email: data.email }) : undefined}
      viewerName={data.viewerName}
      isAdmin={data.isAdmin}
      flash={flash(data.saved, { newsletter, reminders })}
    >
      {!data.emailVerified && (
        <section class="card mt-6 p-5 sm:p-6">
          <p class="leading-relaxed">
            {data.email
              ? t("profile.reminders.unconfirmed", { email: data.email })
              : t("profile.reminders.noEmail")}
          </p>
          {data.email && (
            <form method="post" action="/profile/" class="mt-3">
              <input type="hidden" name="action" value="verify-email" />
              <button type="submit" class="btn btn-ghost">{t("profile.emailVerify.send")}</button>
            </form>
          )}
        </section>
      )}

      {newsletter && (
        <section class="card mt-4 flex items-center justify-between gap-4 p-5 sm:p-6">
          <div class="min-w-0">
            <h2 class="font-semibold">{t("profile.newsletter.title")}</h2>
            <p class="mt-1 leading-relaxed text-ink-2">{t("profile.newsletter.body")}</p>
            <a
              href="/newsletter/example"
              target="_blank"
              rel="noopener noreferrer"
              class="inline-flex min-h-11 items-center font-medium text-accent-2 underline underline-offset-2"
            >
              {t("newsletter.example.link")}
            </a>
          </div>
          {canSwitch(data.subscribed) && (
            <SwitchForm
              on={data.subscribed!}
              action={data.subscribed ? "unsubscribe" : "subscribe"}
              aria-label={t("profile.newsletter.switchLabel")}
            />
          )}
        </section>
      )}

      {reminders && (
        <section class="card mt-4 flex items-center justify-between gap-4 p-5 sm:p-6">
          <div class="min-w-0">
            <h2 id="reminders-title" class="font-semibold">{t("profile.reminders.title")}</h2>
            <p class="mt-1 leading-relaxed text-ink-2">{t("profile.reminders.body")}</p>
          </div>
          {canSwitch(data.reminders) && (
            <SwitchForm
              on={data.reminders!}
              action={data.reminders ? "reminders-off" : "reminders-on"}
              aria-labelledby="reminders-title"
            />
          )}
        </section>
      )}
    </ProfilePage>
  );
});
