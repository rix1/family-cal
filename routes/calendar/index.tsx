import { Calendar } from "@/islands/Calendar.tsx";
import { accessibleKeys } from "@/lib/access.ts";
import { cookieValue } from "@/lib/auth_cookies.ts";
import { getStore } from "@/lib/db.ts";
import { ownPersonalGroup } from "@/lib/groups.ts";
import { LANG_COOKIE, parseLocale, t } from "@/lib/i18n.ts";
import { passkeyOfferDue } from "@/lib/passkeys.ts";
import { sessionViewer, signInFirst } from "@/lib/viewer_auth.ts";
import { calendarViewData } from "@/lib/view_data.ts";
import { define } from "@/utils.ts";
import { page } from "fresh";

export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await sessionViewer(ctx.req, store);
    if (!viewer) return signInFirst(ctx);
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
    return page({
      calendar,
      // Only someone they still have access to.
      me: calendar.people.find((person) => person.id === viewer.personId)?.id ?? null,
      viewerName: viewer.name,
      editUrl: viewer.isAdmin ? "/admin/" : undefined,
      saveUrl: "/api/people",
      eventsSaveUrl: "/api/events",
      followedGroups: [...accessibleKeys(viewer, groups)],
      personalKey: ownList?.key ?? null,
      // On the first visit, however they got in, until they close it.
      welcome: viewer.welcomedAt ? null : { offerPasskey: await passkeyOfferDue(store, viewer) },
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
      followedGroups={data.followedGroups}
      personalKey={data.personalKey}
      welcome={data.welcome}
      logoutUrl="/logout"
    />
  </>
));
