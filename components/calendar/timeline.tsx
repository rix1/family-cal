import { groupDotClass } from "@/lib/group_colors.ts";
import { t } from "@/lib/i18n.ts";
import type { ViewEvent, ViewGroup, ViewPerson } from "@/lib/view_data.ts";
import { monthFormat, parseDate, weekdayFormat } from "@/lib/calendar/dates.ts";
import { ageText, type CalendarEvent } from "@/lib/calendar/events.ts";
import type { TimelineMonth } from "@/lib/calendar/timeline.ts";
import { occasionLabel } from "@/lib/calendar/labels.ts";
import { SparkIcon, TypeIcon } from "@/components/calendar/icons.tsx";
import { LinkedNotes, PersonDate } from "@/components/calendar/text.tsx";

/** Context every card needs: the day anchor, badges, and mention links. */
export interface TimelineContext {
  todayKey: string;
  groups: Record<string, ViewGroup>;
  /** Roster keyed by lowercased person id, for resolving @-mentions. */
  personLookup: Map<string, ViewPerson>;
  onOpenPerson: (person: ViewPerson) => void;
  onOpenEvent: (event: ViewEvent) => void;
}

/**
 * Whole-card click handler: the full surface opens the person (a name-sized
 * tap target is too small on phones), but clicks that land on a nested
 * link/button — an @-mention in the notes — keep their own action.
 */
function openFromCard(event: MouseEvent, open: () => void) {
  if ((event.target as HTMLElement).closest("a, button")) return;
  open();
}

/**
 * The group as a quiet last line: a solid dot in the group's color plus the
 * label. Replaces the old right-aligned pill, which fought the name row for
 * width on phones; the dot keeps a fixed left position for easy scanning.
 */
function GroupLine({ group }: { group: ViewGroup }) {
  return (
    <p class="mt-1.5 flex items-center gap-1.5 text-sm font-medium text-ink-3">
      <span
        class={`size-2 shrink-0 rounded-full ${groupDotClass(group.color)}`}
        aria-hidden="true"
      />
      {group.label}
    </p>
  );
}

function EventCard({ event, ctx }: { event: CalendarEvent; ctx: TimelineContext }) {
  const { groups, personLookup, onOpenPerson, onOpenEvent } = ctx;
  if (event.type === "holiday") {
    return (
      <div class="rounded-lg bg-inset px-3.5 py-2.5">
        <p class="font-medium text-ink-2">{event.name}</p>
      </div>
    );
  }
  if (event.type === "occasion") {
    const yearsText = event.years && event.years > 0
      ? (event.years === 1 ? t("calendar.oneYear") : t("calendar.nYears", { count: event.years }))
      : "";
    return (
      <div
        id={`event-${event.occasion.id}-${event.date}`}
        class="card flex cursor-pointer items-start gap-3 p-3"
        onClick={(e) => openFromCard(e, () => onOpenEvent(event.occasion))}
      >
        <div class="grid size-10 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent-2">
          <TypeIcon type={event.kind} />
        </div>
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-2">
            <button
              type="button"
              class="text-left font-semibold hover:underline"
              onClick={() => onOpenEvent(event.occasion)}
            >
              {event.name}
            </button>
            <span class="badge bg-inset text-ink-2">{occasionLabel(event.kind)}</span>
          </div>
          <p class="mt-0.5 text-ink-2">
            {yearsText}
            {yearsText && event.occasion.notes && " · "}
            {event.occasion.notes
              ? (
                <LinkedNotes
                  text={event.occasion.notes}
                  personLookup={personLookup}
                  onOpenPerson={onOpenPerson}
                />
              )
              : !yearsText && occasionLabel(event.kind)}
          </p>
        </div>
      </div>
    );
  }
  if (event.type === "memorial") {
    const group = groups[event.person.affiliation];
    // "i 2003, 22 år siden" — the death is a full YYYY-MM-DD date by model rule.
    const deathYear = Number(event.person.died!.slice(0, 4));
    const yearsSince = Number(event.date.slice(0, 4)) - deathYear;
    const sinceText = yearsSince === 1
      ? t("calendar.deathAnniversaryYears.one", { year: deathYear })
      : yearsSince > 1
      ? t("calendar.deathAnniversaryYears.other", { year: deathYear, count: yearsSince })
      : "";
    return (
      <div
        id={`event-${event.person.id}-${event.date}-memorial`}
        class="card group flex cursor-pointer items-start gap-3 p-3"
        onClick={(e) => openFromCard(e, () => onOpenPerson(event.person))}
      >
        <div class="grid size-10 shrink-0 place-items-center rounded-lg bg-inset text-ink-2">
          <TypeIcon type="memorial" />
        </div>
        <div class="min-w-0 flex-1">
          <button
            type="button"
            class="text-left font-semibold group-hover:underline"
            onClick={() => onOpenPerson(event.person)}
          >
            {t("calendar.inMemoryOf", { name: event.person.name })}
          </button>
          <p class="mt-0.5 text-ink-2">
            {t("calendar.deathAnniversary")}
            {sinceText && ` — ${sinceText}`}
            {event.person.notes && (
              <>
                {" · "}
                <LinkedNotes
                  text={event.person.notes}
                  personLookup={personLookup}
                  onOpenPerson={onOpenPerson}
                />
              </>
            )}
          </p>
          {group && <GroupLine group={group} />}
        </div>
      </div>
    );
  }
  const group = groups[event.person.affiliation];
  const age = ageText(event, ctx.todayKey);
  const notes = event.person.notes;
  return (
    <div
      id={`event-${event.person.id}-${event.date}`}
      class="card group flex cursor-pointer items-start gap-3 p-3"
      onClick={(e) => openFromCard(e, () => onOpenPerson(event.person))}
    >
      <div
        class={`grid size-10 shrink-0 place-items-center rounded-lg ${
          event.flare ? "bg-gold-soft text-gold" : "bg-accent-soft text-accent-2"
        }`}
      >
        <TypeIcon type={event.person.died ? "memorial" : event.type} />
      </div>
      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-center gap-2">
          <button
            type="button"
            class="text-left font-semibold group-hover:underline"
            onClick={() => onOpenPerson(event.person)}
          >
            {event.name}
          </button>
          {event.flare && (
            <span class="badge bg-gold-soft text-gold">
              <SparkIcon /> {event.age}
            </span>
          )}
        </div>
        <p class="mt-0.5 text-ink-2">
          {age}
          {age && notes && " · "}
          {notes
            ? <LinkedNotes text={notes} personLookup={personLookup} onOpenPerson={onOpenPerson} />
            : !age && t("calendar.birthday")}
        </p>
        {group && <GroupLine group={group} />}
      </div>
    </div>
  );
}

/** The months, each with a heading that stays put while you scroll through it. */
export function Timeline({ months, ctx, empty }: {
  months: TimelineMonth[];
  ctx: TimelineContext;
  /** Said when there is nothing in any of the months. */
  empty: string;
}) {
  if (months.every((month) => month.days.every(([, events]) => !events.length))) {
    return (
      <p class="rounded-xl border border-dashed border-line-2 p-6 text-center text-ink-2">
        {empty}
      </p>
    );
  }
  return (
    <div class="space-y-8">
      {months.map((month) => (
        <section
          key={month.key}
          id={`month-${month.key}`}
          style={{ scrollMarginTop: "var(--header-h)" }}
        >
          <h2
            tabIndex={-1}
            class="sticky top-[var(--header-h)] z-10 -mx-4 border-b border-line bg-page/90 px-4 py-2.5 text-lg font-semibold outline-none backdrop-blur-md first-letter:uppercase lg:mx-0 lg:px-0"
          >
            {monthFormat().format(month.date)}
          </h2>
          <div class="mt-4 space-y-4">
            {month.days.map(([date, events]) => (
              <DayGroup key={date} dateKey={date} dayEvents={events} ctx={ctx} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

/** One timeline day: the date column plus its stack of event cards. */
function DayGroup({
  dateKey,
  dayEvents,
  ctx,
}: {
  dateKey: string;
  dayEvents: CalendarEvent[];
  ctx: TimelineContext;
}) {
  const isToday = dateKey === ctx.todayKey;
  const d = parseDate(dateKey);
  return (
    <div
      id={`day-${dateKey}`}
      class="grid gap-x-4 gap-y-2 sm:grid-cols-[5.5rem_minmax(0,1fr)]"
      style={{ scrollMarginTop: "calc(var(--header-h) + 3.75rem)" }}
    >
      <PersonDate
        value={dateKey}
        class="flex items-center gap-2 sm:flex-col sm:items-end sm:gap-1 sm:pt-2.5 sm:text-right"
      >
        <span
          class={`text-xl font-semibold leading-none tabular-nums ${
            isToday ? "text-accent-2" : "text-ink"
          }`}
        >
          {d.getDate()}
        </span>
        <span class={`kicker ${isToday ? "text-accent-2" : ""}`}>
          {weekdayFormat().format(d)}
        </span>
        {isToday && (
          <span class="badge bg-accent text-on-accent sm:mt-1">
            {t("calendar.today")}
          </span>
        )}
      </PersonDate>
      <div class="space-y-2">
        {dayEvents.length
          ? (
            dayEvents.map((event) => (
              <EventCard
                key={`${event.type}-${event.date}-${event.name}`}
                event={event}
                ctx={ctx}
              />
            ))
          )
          : (
            <div class="rounded-lg border border-dashed border-line-2 px-3.5 py-3 text-sm text-ink-3">
              {t("calendar.nothingToday")}
            </div>
          )}
      </div>
    </div>
  );
}
