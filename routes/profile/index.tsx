import { Chevron, ProfilePage } from "@/components/ProfilePage.tsx";
import { accessibleKeys, visibleGroups } from "@/lib/access.ts";
import { getStore } from "@/lib/db.ts";
import { feedEtag, feedOptionsForViewer } from "@/lib/feed.ts";
import { feedSyncState } from "@/lib/feed_activity.ts";
import { feedStatus } from "@/lib/feed_status.ts";
import { featureEnabled } from "@/lib/flags.ts";
import { ownPersonalGroup } from "@/lib/groups.ts";
import { dateLocale, t } from "@/lib/i18n.ts";
import { mailOptions, requestEmailVerification } from "@/lib/login.ts";
import { mailAddress } from "@/lib/members.ts";
import { isPersonalGroup } from "@/lib/model.ts";
import { answerProfileForm } from "@/lib/profile_form.ts";
import { sessionsOf, sessionViewer, signInFirst } from "@/lib/viewer_auth.ts";
import { define } from "@/utils.ts";
import { page } from "fresh";

/**
 * The profile: who you are, and one row for each thing you can choose, saying
 * how it is now. The choices themselves are on pages of their own.
 */
export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await sessionViewer(ctx.req, store);
    if (!viewer) return signInFirst(ctx);
    const groups = await store.listGroups();
    const [feedActivity, currentEtag, sessions, newsletter, reminders] = await Promise.all([
      store.getFeedActivity(viewer.feedToken),
      feedEtag(store, feedOptionsForViewer(viewer, groups)),
      sessionsOf(store, viewer),
      featureEnabled(store, "newsletter", viewer),
      featureEnabled(store, "reminders", viewer),
    ]);
    const ownList = ownPersonalGroup(groups, viewer);
    const accessible = accessibleKeys(viewer, groups);
    const wholeFamily = viewer.follow === "all";
    return page({
      viewerName: viewer.name,
      isAdmin: viewer.isAdmin,
      email: viewer.email ?? "",
      emailVerified: mailAddress(viewer) !== null,
      wholeFamily,
      // By name, apart from the branches that "the whole family" already covers.
      follows: visibleGroups(groups, viewer)
        .filter((group) => group !== ownList && accessible.has(group.key))
        .filter((group) => !wholeFamily || isPersonalGroup(group))
        .map((group) => group.label),
      sync: feedSyncState(feedActivity, currentEtag),
      // Undefined where neither kind is launched for this member.
      mail: newsletter || reminders
        ? {
          newsletter: newsletter && Boolean(viewer.newsletter),
          reminders: reminders && Boolean(viewer.remindersSince),
        }
        : undefined,
      devices: sessions.length,
      saved: ctx.url.searchParams.get("saved"),
    });
  },
  POST: (ctx) =>
    answerProfileForm(ctx, "/profile/", async (action, { store, viewer }) => {
      if (action !== "verify-email") return;
      if (viewer.emailVerifiedAt) return "verify-done";
      const sent = await requestEmailVerification(store, viewer, mailOptions(ctx));
      return sent ? "verify-sent" : "verify-failed";
    }),
});

function flash(saved: string | null): string | undefined {
  if (saved === "verify-sent") return t("profile.flash.verifySent");
  if (saved === "verify-done") return t("profile.flash.verifyDone");
  if (saved === "verify-failed") return t("profile.flash.verifyFailed");
}

/** Leads to the page where something is chosen, and says how it is now. */
function Row({ href, title, now }: { href: string; title: string; now: string }) {
  return (
    <li class="border-t border-line first:border-t-0">
      <a
        href={href}
        class="flex min-h-16 items-center justify-between gap-4 px-5 py-3 hover:bg-inset/60 sm:px-6"
      >
        <span class="min-w-0">
          <span class="block font-semibold">{title}</span>
          <span class="mt-0.5 block text-ink-2">{now}</span>
        </span>
        <Chevron class="text-ink-3" />
      </a>
    </li>
  );
}

export default define.page<typeof handlers>(({ data }) => {
  const list = (names: string[]) => new Intl.ListFormat(dateLocale()).format(names);
  const follows = [...data.wholeFamily ? [t("groupPicker.all")] : [], ...data.follows];
  const mail = [
    ...data.mail?.newsletter ? [t("profile.newsletter.title")] : [],
    ...data.mail?.reminders ? [t("profile.mail.reminders")] : [],
  ];
  return (
    <ProfilePage
      viewerName={data.viewerName}
      isAdmin={data.isAdmin}
      flash={flash(data.saved)}
    >
      <section class="card mt-6 px-5 py-5 sm:px-6">
        <p class="text-lg font-semibold">{data.viewerName}</p>
        <p class="wrap-anywhere text-ink-2">{data.email || t("profile.email.none")}</p>
        {data.email && !data.emailVerified && (
          <form method="post" class="mt-1">
            <input type="hidden" name="action" value="verify-email" />
            <p class="text-ink-2">{t("profile.emailVerify.notYet")}</p>
            <button
              type="submit"
              class="min-h-11 text-left font-medium text-accent-2 underline underline-offset-2"
            >
              {t("profile.emailVerify.send")}
            </button>
          </form>
        )}
        <p class="mt-2 text-sm text-ink-3">{t("profile.contactAdmin")}</p>
      </section>

      <ul class="card mt-4 overflow-hidden">
        <Row
          href="/profile/family"
          title={t("profile.page.family")}
          now={follows.length ? list(follows) : t("profile.family.none")}
        />
        <Row
          href="/profile/calendar"
          title={t("profile.page.calendar")}
          now={feedStatus(data.sync).label}
        />
        {data.mail && (
          <Row
            href="/profile/mail"
            title={t("profile.page.mail")}
            now={mail.length ? list(mail) : t("profile.mail.none")}
          />
        )}
        <Row
          href="/profile/sign-in"
          title={t("profile.page.signIn")}
          now={data.devices === 0
            ? t("profile.signIns.empty")
            : data.devices === 1
            ? t("profile.devices.one")
            : t("profile.devices.other", { count: data.devices })}
        />
      </ul>
    </ProfilePage>
  );
});
