import { Calendar } from "@/islands/Calendar.tsx";
import { WelcomeTour } from "@/islands/WelcomeTour.tsx";
import { accessibleKeys } from "@/lib/access.ts";
import { cookieValue } from "@/lib/auth_cookies.ts";
import { getStore } from "@/lib/db.ts";
import { featureEnabled } from "@/lib/flags.ts";
import { ownPersonalGroup } from "@/lib/groups.ts";
import { publicOrigin } from "@/lib/env.ts";
import { LANG_COOKIE, parseLocale, t } from "@/lib/i18n.ts";
import { feedUrl } from "@/lib/members.ts";
import { passkeysFor } from "@/lib/passkeys.ts";
import { sessionViewer } from "@/lib/viewer_auth.ts";
import { calendarViewData } from "@/lib/view_data.ts";
import { define } from "@/utils.ts";
import { HttpError, page } from "fresh";

export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await sessionViewer(ctx.req, store);
    if (!viewer) throw new HttpError(404, t("calendar.error.requiresLink"));
    // The feed is fetched by a calendar app, without this cookie, so keep the
    // choice on the member. Only a choice: no cookie says nothing.
    const chosen = cookieValue(ctx.req, LANG_COOKIE);
    const locale = chosen ? parseLocale(chosen) : viewer.locale;
    if (locale !== viewer.locale) {
      await store.updateViewer(viewer.id, (current) => ({ ...current, locale }));
    }
    const calendar = await calendarViewData(store, viewer);
    const groups = await store.listGroups();
    const ownList = ownPersonalGroup(groups, viewer);
    // The welcome tour shows on the first visit — however the viewer got in
    // (invite or personal link) — until finishing/skipping stamps
    // `welcomedAt`. ?welcome=1 (the "Show welcome tour" menu item) replays it.
    const showWelcome = !viewer.welcomedAt || ctx.url.searchParams.get("welcome") === "1";
    return page({
      calendar,
      // Only someone they still have access to.
      me: calendar.people.find((person) => person.id === viewer.personId)?.id ?? null,
      viewerName: viewer.name,
      editUrl: viewer.isAdmin ? "/admin/" : undefined,
      saveUrl: "/api/people",
      eventsSaveUrl: "/api/events",
      // Undefined where the newsletter is not launched for this member.
      subscribed: await featureEnabled(store, "newsletter", viewer)
        ? Boolean(viewer.newsletter)
        : undefined,
      followedGroups: [...accessibleKeys(viewer, groups)],
      personalKey: ownList?.key ?? null,
      checklistDismissed: Boolean(viewer.checklistDismissedAt),
      welcome: showWelcome
        ? {
          feedUrl: feedUrl(viewer, publicOrigin(ctx.url)),
          hasEmail: Boolean(viewer.email),
          offerPasskey: (await passkeysFor(store, viewer)).length === 0,
        }
        : null,
    });
  },
});

export default define.page<typeof handlers>(({ data }) => (
  <>
    <title>{t("app.name")}</title>
    <Calendar
      {...data.calendar}
      viewerName={data.viewerName}
      me={data.me}
      editUrl={data.editUrl}
      saveUrl={data.saveUrl}
      eventsSaveUrl={data.eventsSaveUrl}
      subscribed={data.subscribed}
      followedGroups={data.followedGroups}
      personalKey={data.personalKey}
      checklistDismissed={data.checklistDismissed}
      logoutUrl="/logout"
    />
    {data.welcome && (
      <WelcomeTour
        viewerName={data.viewerName}
        feedUrl={data.welcome.feedUrl}
        hasEmail={data.welcome.hasEmail}
        offerPasskey={data.welcome.offerPasskey}
        subscribed={data.subscribed}
        groups={data.calendar.groups}
        followedGroups={data.followedGroups}
      />
    )}
  </>
));
