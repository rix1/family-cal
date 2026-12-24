import { t } from "@/lib/i18n.ts";
import { CheckIcon } from "@/components/calendar/icons.tsx";

/** The first-days checklist, until every member has dismissed it for themselves. */
export function GettingStarted({ followsGroups, subscribed, onDismiss }: {
  followsGroups: boolean;
  /** Undefined where the monthly email is not launched for this member. */
  subscribed?: boolean;
  onDismiss: () => void;
}) {
  const items = [
    { label: t("calendar.checklist.groups"), done: followsGroups },
    { label: t("calendar.checklist.feed"), done: false },
    ...(subscribed === undefined
      ? []
      : [{ label: t("calendar.checklist.email"), done: subscribed }]),
  ];
  return (
    <section class="rounded-xl border border-accent/30 bg-accent-soft px-4 py-3">
      <div class="flex items-center justify-between gap-2">
        <h2 class="font-semibold text-accent-2">{t("calendar.checklist.title")}</h2>
        <button
          type="button"
          class="min-h-11 px-1 text-sm font-medium text-ink-3 hover:text-ink"
          onClick={onDismiss}
        >
          {t("calendar.checklist.later")}
        </button>
      </div>
      <ul class="grid">
        {items.map((item) => (
          <li key={item.label}>
            <a
              href="/profile/"
              class="flex min-h-11 items-center gap-2.5 rounded-md px-1.5 py-1 hover:bg-surface"
            >
              {item.done
                ? (
                  <span class="grid size-5 shrink-0 place-items-center rounded-full bg-accent text-on-accent">
                    <CheckIcon class="size-3" />
                  </span>
                )
                : <span class="size-5 shrink-0 rounded-full border-2 border-field" />}
              <span class={item.done ? "text-ink-3 line-through" : "font-medium text-ink"}>
                {item.label}
              </span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
