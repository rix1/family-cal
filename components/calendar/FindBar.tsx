import { t } from "@/lib/i18n.ts";
import type { ComingMonth } from "@/lib/calendar/timeline.ts";
import type { Ref } from "preact";
import { FilterDropdown, type FilterSection } from "@/components/calendar/FilterDropdown.tsx";
import { SearchIcon } from "@/components/calendar/icons.tsx";
import { MonthPicker } from "@/components/calendar/MonthPicker.tsx";

export type ListView = "calendar" | "people";

/** Search for anyone, go to a month, and choose what the list below shows. */
export function FindBar(
  { inputRef, query, onQuery, months, onMonth, view, onView, filters, filtered }: {
    inputRef: Ref<HTMLInputElement>;
    query: string;
    onQuery: (query: string) => void;
    months: ComingMonth[];
    onMonth: (month: ComingMonth) => void;
    view: ListView;
    onView: (view: ListView) => void;
    filters: FilterSection[];
    /** Whether the filter hides something it normally shows. */
    filtered: boolean;
  },
) {
  return (
    <section class="mt-8" style={{ scrollMarginTop: "calc(var(--header-h) + 1rem)" }}>
      <div class="flex items-end gap-2">
        <form
          role="search"
          class="min-w-0 flex-1"
          onSubmit={(event) => {
            // Results are already there; "Search" on a phone keyboard puts it away.
            event.preventDefault();
            (document.activeElement as HTMLElement | null)?.blur();
          }}
        >
          <label for="calendar-search" class="text-lg font-semibold">
            {t("calendar.search.label")}
          </label>
          <div class="relative mt-2">
            <SearchIcon class="pointer-events-none absolute left-3.5 top-1/2 size-5 -translate-y-1/2 text-ink-3" />
            <input
              id="calendar-search"
              ref={inputRef}
              type="search"
              value={query}
              onInput={(event) => onQuery(event.currentTarget.value)}
              placeholder={t("calendar.search.placeholder")}
              autocomplete="off"
              enterkeyhint="search"
              class="input min-h-12 pl-11"
            />
          </div>
        </form>
        <MonthPicker months={months} onMonth={onMonth} />
      </div>
      {!query.trim() && (
        <div class="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div
            role="group"
            aria-label={t("calendar.view.label")}
            class="flex rounded-xl border border-line-2 bg-surface p-0.5"
          >
            {(["calendar", "people"] as const).map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={view === key ? "true" : "false"}
                onClick={() => onView(key)}
                class={`min-h-11 rounded-[0.625rem] px-3.5 font-medium ${
                  view === key ? "bg-accent-soft text-accent-2" : "text-ink-2 hover:text-ink"
                }`}
              >
                {t(`calendar.view.${key}`)}
              </button>
            ))}
          </div>
          <FilterDropdown
            label={filtered ? t("calendar.filter.on") : t("calendar.filter")}
            active={filtered}
            sections={filters}
          />
        </div>
      )}
    </section>
  );
}
