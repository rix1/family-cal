import { LinkedNotes, PersonDate } from "@/components/calendar/text.tsx";
import { groupDotClass } from "@/lib/group_colors.ts";
import { t } from "@/lib/i18n.ts";
import type { ViewEvent, ViewGroup, ViewPerson } from "@/lib/view_data.ts";

/** An event in the slide-over: when it was, whose it is, and the way to change it. */
export function EventDetail({ event, groups, personLookup, onOpenPerson, onEdit }: {
  event: ViewEvent;
  groups: Record<string, ViewGroup>;
  personLookup: Map<string, ViewPerson>;
  onOpenPerson: (person: ViewPerson) => void;
  onEdit?: () => void;
}) {
  return (
    <>
      <div class="mt-6 rounded-lg bg-inset p-3">
        <p class="kicker">{t("eventForm.date")}</p>
        <p class="mt-1 font-medium">
          <PersonDate value={event.date} />
        </p>
      </div>
      {event.notes && (
        <div class="mt-2 rounded-lg bg-inset p-3">
          <p class="kicker">{t("common.notes")}</p>
          <p class="mt-1.5 whitespace-pre-wrap leading-6 text-ink-2">
            <LinkedNotes
              text={event.notes}
              personLookup={personLookup}
              onOpenPerson={onOpenPerson}
            />
          </p>
        </div>
      )}
      <ul class="mt-4 grid gap-1.5" aria-label={t("eventForm.groups")}>
        {event.groups.filter((key) => key in groups).map((key) => (
          <li key={key} class="flex items-center gap-2 text-ink-2">
            <span
              class={`size-2 shrink-0 rounded-full ${groupDotClass(groups[key].color)}`}
              aria-hidden="true"
            />
            {groups[key].label}
          </li>
        ))}
      </ul>
      <div class="mt-6 grid gap-2 sm:mt-auto">
        {onEdit && (
          <button type="button" class="btn btn-ghost w-full" onClick={onEdit}>
            {t("calendar.editEvent")}
          </button>
        )}
        <a
          class="btn btn-ghost w-full"
          href={`/calendar/changes?event=${encodeURIComponent(event.id)}`}
        >
          {t("changes.title")}
        </a>
      </div>
    </>
  );
}
