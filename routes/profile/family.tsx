import { GroupPicker } from "@/components/GroupPicker.tsx";
import { ProfilePage, SwitchForm } from "@/components/ProfilePage.tsx";
import { UnsavedChoices } from "@/islands/UnsavedChoices.tsx";
import { accessibleKeys, visibleGroups } from "@/lib/access.ts";
import { getStore } from "@/lib/db.ts";
import { featureEnabled } from "@/lib/flags.ts";
import { ownPersonalGroup } from "@/lib/groups.ts";
import { t } from "@/lib/i18n.ts";
import { followFromForm, setFollow } from "@/lib/members.ts";
import { memberNamesByGroup } from "@/lib/people.ts";
import { answerProfileForm } from "@/lib/profile_form.ts";
import { sessionViewer, signInFirst } from "@/lib/viewer_auth.ts";
import { define } from "@/utils.ts";
import { page } from "fresh";

/** Whom you see, and whether others may see your own list. */
export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await sessionViewer(ctx.req, store);
    if (!viewer) return signInFirst(ctx);
    const [groups, people] = await Promise.all([store.listGroups(), store.listPeople()]);
    const ownList = ownPersonalGroup(groups, viewer);
    // Your own list isn't something you choose to follow; you always have it.
    const followable = visibleGroups(groups, viewer).filter((group) => group !== ownList);
    const followableKeys = new Set(followable.map((group) => group.key));
    return page({
      viewerName: viewer.name,
      isAdmin: viewer.isAdmin,
      newsletter: await featureEnabled(store, "newsletter", viewer),
      groups: followable,
      ownList: ownList ? { label: ownList.label, listed: Boolean(ownList.listed) } : null,
      members: memberNamesByGroup(
        people.filter((person) => followableKeys.has(person.affiliation)),
      ),
      followsAll: viewer.follow === "all",
      followedGroups: [...accessibleKeys(viewer, groups)],
      saved: ctx.url.searchParams.get("saved"),
    });
  },
  POST: (ctx) =>
    answerProfileForm(ctx, "/profile/family", async (action, { store, viewer, form }) => {
      if (action === "groups") {
        const { follow, followLists } = followFromForm(form);
        await setFollow(store, viewer, follow, followLists);
        return "groups";
      }
      if (action === "share-list" || action === "unshare-list") {
        const ownList = ownPersonalGroup(await store.listGroups(), viewer);
        if (!ownList) return;
        const listed = action === "share-list";
        await store.updateGroups((groups) =>
          groups.map((group) => group.key === ownList.key ? { ...group, listed } : group)
        );
        await store.appendAudit({
          at: new Date().toISOString(),
          actor: viewer.name,
          action: listed ? "share_list" : "unshare_list",
          detail: `${listed ? "Shared" : "Unshared"} personal list "${ownList.label}"`,
          groups: [ownList.key],
        });
        return listed ? "shared" : "unshared";
      }
    }),
});

function flash(saved: string | null): string | undefined {
  if (saved === "groups") return t("profile.flash.groups");
  if (saved === "shared") return t("profile.flash.shared");
  if (saved === "unshared") return t("profile.flash.unshared");
}

export default define.page<typeof handlers>(({ data }) => (
  <ProfilePage
    title={t("profile.page.family")}
    intro={data.newsletter ? t("profile.groups.hint.newsletter") : t("profile.groups.hint")}
    viewerName={data.viewerName}
    isAdmin={data.isAdmin}
    flash={flash(data.saved)}
  >
    <form method="post" class="card mt-6 grid gap-4 p-5 sm:p-6">
      <input type="hidden" name="action" value="groups" />
      <GroupPicker
        groups={data.groups}
        members={data.members}
        whole={data.followsAll}
        selected={data.followedGroups}
      />
      <button type="submit" class="btn btn-primary justify-self-start">
        {t("profile.groups.save")}
      </button>
      <UnsavedChoices />
    </form>

    {data.ownList && (
      <section class="card mt-4 flex items-center justify-between gap-4 p-5 sm:p-6">
        <div class="min-w-0">
          <h2 class="font-semibold">
            {t("profile.shareList.title", { label: data.ownList.label })}
          </h2>
          <p class="mt-1 leading-relaxed text-ink-2">
            {data.ownList.listed ? t("profile.shareList.onHint") : t("profile.shareList.offHint")}
          </p>
        </div>
        <SwitchForm
          on={data.ownList.listed}
          action={data.ownList.listed ? "unshare-list" : "share-list"}
          aria-label={t("profile.shareList.switchLabel")}
        />
      </section>
    )}
  </ProfilePage>
));
