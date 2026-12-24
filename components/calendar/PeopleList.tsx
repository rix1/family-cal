import { nextOccurrence } from "@/lib/dates.ts";
import { t } from "@/lib/i18n.ts";
import type { ViewEvent, ViewGroup, ViewPerson } from "@/lib/view_data.ts";
import type { SharedEvent } from "@/lib/calendar/search.ts";
import { relativeLabel } from "@/lib/calendar/dates.ts";
import { DateTile, PersonRow } from "@/components/calendar/PersonRow.tsx";
import { PlusIcon } from "@/components/calendar/icons.tsx";

interface ListProps {
  people: ViewPerson[];
  groups: Record<string, ViewGroup>;
  todayKey: string;
  onOpenPerson: (person: ViewPerson) => void;
}

/** People with their next birthday, in the order given; `empty` is said when there are none. */
export function PeopleList({ people, groups, todayKey, onOpenPerson, empty }: ListProps & {
  empty?: string;
}) {
  if (!people.length) {
    return (
      <p class="rounded-xl border border-dashed border-line-2 p-6 text-center text-ink-2">
        {empty}
      </p>
    );
  }
  return (
    <ul class="card grid gap-1 p-2">
      {people.map((person) => (
        <li key={person.id}>
          <PersonRow
            person={person}
            dateKey={nextOccurrence(person.date, todayKey)}
            todayKey={todayKey}
            group={groups[person.affiliation]}
            onOpen={onOpenPerson}
          />
        </li>
      ))}
    </ul>
  );
}

/** What the search found: people first, then holidays and family events. */
export function SearchResults({ query, events, onOpenEvent, onClear, onAdd, ...list }: ListProps & {
  query: string;
  events: SharedEvent[];
  onOpenEvent: (event: ViewEvent) => void;
  onClear: () => void;
  onAdd?: () => void;
}) {
  const count = list.people.length + events.length;
  return (
    <section class="mt-3" aria-label={t("calendar.search.results")}>
      <div class="mb-1 flex items-center justify-between gap-3">
        <p role="status" class="text-ink-2">
          {count === 0
            ? t("calendar.search.none", { query: query.trim() })
            : count === 1
            ? t("calendar.search.one")
            : t("calendar.search.count", { count })}
        </p>
        <button
          type="button"
          onClick={onClear}
          class="min-h-11 shrink-0 px-1 font-medium text-accent-2 underline underline-offset-2"
        >
          {t("calendar.search.clear")}
        </button>
      </div>
      {list.people.length > 0 && <PeopleList {...list} />}
      {events.length > 0 && (
        <ul class="card mt-2 grid gap-1 p-2">
          {events.map((event) => {
            const row = (
              <>
                <DateTile dateKey={event.date} class="bg-inset" />
                <span class="min-w-0">
                  <span class="block font-semibold leading-snug">{event.name}</span>
                  <span class="mt-0.5 block text-ink-2 first-letter:uppercase">
                    {relativeLabel(event.date, list.todayKey)}
                  </span>
                </span>
              </>
            );
            const cls = "flex w-full items-center gap-3.5 px-2.5 py-2 text-left";
            return (
              <li key={`${event.name}-${event.date}`}>
                {event.type === "occasion"
                  ? (
                    <button
                      type="button"
                      class={`${cls} rounded-lg hover:bg-inset/60`}
                      onClick={() => onOpenEvent(event.occasion)}
                    >
                      {row}
                    </button>
                  )
                  : <div class={cls}>{row}</div>}
              </li>
            );
          })}
        </ul>
      )}
      {count === 0 && onAdd && (
        <button type="button" class="btn btn-ghost mt-2" onClick={onAdd}>
          <PlusIcon /> {t("calendar.search.add")}
        </button>
      )}
    </section>
  );
}
