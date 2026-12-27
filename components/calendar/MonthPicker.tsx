import { localizedMonthNames } from "@/lib/dates.ts";
import { dateLocale, t } from "@/lib/i18n.ts";
import type { ComingMonth } from "@/lib/calendar/timeline.ts";
import { CalendarIcon } from "@/components/calendar/icons.tsx";

/**
 * A square button that opens the coming twelve months, to go straight to one.
 * Closing on a click outside or Escape is handled by PopoverBehavior.
 */
export function MonthPicker({ months, onMonth }: {
  months: ComingMonth[];
  onMonth: (month: ComingMonth) => void;
}) {
  const names = localizedMonthNames(dateLocale());
  const years = [...new Set(months.map((month) => month.year))];
  return (
    <details data-popover class="relative shrink-0">
      <summary
        aria-label={t("calendar.goToMonth")}
        class="btn btn-ghost size-12 cursor-pointer list-none p-0 [&::-webkit-details-marker]:hidden"
      >
        <CalendarIcon class="size-5 text-ink-2" />
      </summary>
      <div class="absolute right-0 z-30 mt-2 max-h-[70vh] w-80 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border border-line bg-surface p-1.5 shadow-pop">
        {years.map((year) => (
          <div key={year} role="group" aria-label={String(year)}>
            <p class="kicker px-2.5 pb-1 pt-1.5" aria-hidden="true">{year}</p>
            <div class="grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-1">
              {months.filter((month) => month.year === year).map((month) => (
                <button
                  key={month.key}
                  type="button"
                  disabled={month.empty}
                  onClick={(event) => {
                    event.currentTarget.closest("details")?.removeAttribute("open");
                    onMonth(month);
                  }}
                  class="min-h-11 rounded-lg px-1 text-center font-medium first-letter:uppercase enabled:hover:bg-inset disabled:cursor-not-allowed disabled:font-normal disabled:text-ink-3"
                >
                  {names[month.month - 1]}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </details>
  );
}
