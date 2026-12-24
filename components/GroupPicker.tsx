import { t } from "@/lib/i18n.ts";
import { type GroupInfo, isPersonalGroup } from "@/lib/model.ts";

interface Props {
  groups: GroupInfo[];
  /** Member names per group key, for the expandable preview under each card. */
  members: Record<string, string[]>;
  /** Whether they follow the whole family, rather than the branches in `selected`. */
  whole: boolean;
  /** Group keys rendered pre-checked. */
  selected: string[];
}

/**
 * For choosing whom to follow: the whole family, or some of its branches as
 * checkbox cards, with an expandable member preview so newcomers can see who a
 * "branch" actually is. Used by the profile editor and the invite page, and
 * read by `followFromForm`.
 *
 * The whole family is a choice of its own, since it differs from every branch
 * ticked: it includes those that come later. Lists others have shared get
 * their own small heading, and go with either choice.
 */
export function GroupPicker({ groups, members, whole, selected }: Props) {
  const branches = groups.filter((group) => !isPersonalGroup(group));
  const shared = groups.filter(isPersonalGroup);
  return (
    <div class="group/picker grid gap-2">
      <FamilyChoice
        value="all"
        checked={whole}
        label={t("groupPicker.all")}
        hint={t("groupPicker.allHint")}
      />
      <FamilyChoice
        value="some"
        checked={!whole}
        label={t("groupPicker.some")}
        hint={t("groupPicker.someHint")}
      />
      <div class="group-has-[[name=family][value=all]:checked]/picker:hidden">
        <GroupCards name="groups" groups={branches} members={members} selected={selected} />
      </div>
      {shared.length > 0 && (
        <>
          <h4 class="kicker mt-2">{t("groupPicker.sharedLists")}</h4>
          <GroupCards name="lists" groups={shared} members={members} selected={selected} />
        </>
      )}
    </div>
  );
}

function FamilyChoice(
  { value, checked, label, hint }: {
    value: "all" | "some";
    checked: boolean;
    label: string;
    hint: string;
  },
) {
  return (
    <label class="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-line-2 px-3 py-2.5 font-medium hover:bg-inset has-checked:border-accent has-checked:bg-accent-soft has-checked:text-accent-2">
      <input
        type="radio"
        name="family"
        value={value}
        checked={checked}
        class="mt-0.5 size-5 shrink-0 accent-accent"
      />
      <span class="min-w-0">
        <span class="block">{label}</span>
        <span class="mt-0.5 block text-sm font-normal leading-relaxed text-ink-3">{hint}</span>
      </span>
    </label>
  );
}

function GroupCards(
  { name, groups, members, selected }: {
    name: string;
    groups: GroupInfo[];
    members: Record<string, string[]>;
    selected: string[];
  },
) {
  return (
    <div class="grid gap-2 sm:grid-cols-2">
      {groups.map((group) => {
        const names = members[group.key] ?? [];
        return (
          <div class="rounded-lg border border-line-2 has-checked:border-accent has-checked:bg-accent-soft">
            <label class="flex min-h-11 cursor-pointer items-start gap-3 rounded-t-lg px-3 py-2.5 font-medium hover:bg-inset has-checked:text-accent-2">
              <input
                type="checkbox"
                name={name}
                value={group.key}
                checked={selected.includes(group.key)}
                class="mt-0.5 size-5 shrink-0 accent-accent"
              />
              <span class="min-w-0">
                <span class="block">{group.label}</span>
                {group.description && (
                  <span class="mt-0.5 block text-sm font-normal leading-relaxed text-ink-3">
                    {group.description}
                  </span>
                )}
              </span>
            </label>
            {names.length
              ? (
                <details class="border-t border-line-2/60 px-3">
                  <summary class="cursor-pointer py-3 text-sm font-medium text-ink-3 hover:text-ink-2">
                    {names.length === 1
                      ? t("profile.groups.memberOne")
                      : t("profile.groups.memberCount", { count: names.length })}
                  </summary>
                  <p class="pb-3 text-sm font-normal leading-relaxed text-ink-2">
                    {names.join(", ")}
                  </p>
                </details>
              )
              : (
                <p class="border-t border-line-2/60 px-3 py-3 text-sm text-ink-3">
                  {t("profile.groups.membersNone")}
                </p>
              )}
          </div>
        );
      })}
    </div>
  );
}
