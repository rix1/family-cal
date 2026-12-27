import { t } from "@/lib/i18n.ts";
import { nextSort, PEOPLE_ORDERS, type PeopleSort } from "@/lib/calendar/people_sort.ts";
import { ArrowUpIcon } from "@/components/calendar/icons.tsx";

/** The order of the people below. Pressing the chosen one turns it around. */
export function PeopleSortBar({ sort, onSort }: {
  sort: PeopleSort;
  onSort: (sort: PeopleSort) => void;
}) {
  return (
    <div
      role="group"
      aria-label={t("calendar.sort.label")}
      class="mb-1 flex flex-wrap items-center gap-x-1"
    >
      {PEOPLE_ORDERS.map((by) => {
        const chosen = sort.by === by;
        return (
          <button
            key={by}
            type="button"
            aria-pressed={chosen ? "true" : "false"}
            onClick={() => onSort(nextSort(sort, by))}
            class={`flex min-h-11 items-center gap-1.5 rounded-lg px-2.5 text-sm hover:bg-inset ${
              chosen ? "font-medium text-accent-2" : "text-ink-2"
            }`}
          >
            {t(`calendar.sort.${by}`)}
            {chosen && (
              <>
                <span>{t(`calendar.sort.${by}.${sort.reversed ? "reversed" : "usual"}`)}</span>
                <ArrowUpIcon class={`size-3.5 ${sort.reversed ? "" : "rotate-180"}`} />
              </>
            )}
          </button>
        );
      })}
    </div>
  );
}
