import { t } from "@/lib/i18n.ts";
import type { ViewEvent, ViewPerson } from "@/lib/view_data.ts";
import { longDateFormat, parseDate } from "@/lib/calendar/dates.ts";
import type { BirthdayEvent, CalendarEvent } from "@/lib/calendar/events.ts";
import { Avatar } from "@/components/Avatar.tsx";
import { ContactButtons } from "@/components/calendar/ContactButtons.tsx";
import { photoUrl } from "@/lib/photos.ts";
import { PersonRow } from "@/components/calendar/PersonRow.tsx";
import { TypeIcon } from "@/components/calendar/icons.tsx";

export const TODAY_HEADING_ID = "today-heading";

/** The date, and whatever makes it a special one. */
export function Today({ events, todayKey, onOpenPerson, onOpenEvent }: {
  /** Everything that falls on today, unfiltered. */
  events: CalendarEvent[];
  todayKey: string;
  onOpenPerson: (person: ViewPerson) => void;
  onOpenEvent: (event: ViewEvent) => void;
}) {
  const birthdays = events
    .filter((event): event is BirthdayEvent => event.type === "birthday")
    .sort((a, b) => Number(Boolean(a.person.died)) - Number(Boolean(b.person.died)));
  const holidays = events.filter((event) => event.type === "holiday");
  const occasions = events.filter((event) => event.type === "occasion");
  const quiet = [
    ...holidays.map((event) => event.name),
    ...(birthdays.length ? [] : [t("calendar.noBirthdayToday")]),
  ];
  return (
    <section aria-labelledby={TODAY_HEADING_ID}>
      <h1
        id={TODAY_HEADING_ID}
        tabIndex={-1}
        class="text-2xl font-semibold tracking-tight outline-none first-letter:uppercase"
      >
        {longDateFormat().format(parseDate(todayKey))}
      </h1>
      {quiet.length > 0 && <p class="mt-1 text-ink-2">{quiet.join(" · ")}</p>}
      {(birthdays.length > 0 || occasions.length > 0) && (
        <div class="mt-4 grid gap-2">
          {birthdays.map((event) => (
            <TodayBirthday key={event.person.id} event={event} onOpen={onOpenPerson} />
          ))}
          {occasions.map((event) => (
            <button
              key={event.occasion.id}
              type="button"
              onClick={() => onOpenEvent(event.occasion)}
              class="card flex w-full items-center gap-3 px-4 py-3 text-left"
            >
              <span class="grid size-10 shrink-0 place-items-center rounded-full bg-accent-soft text-accent-2">
                <TypeIcon type={event.kind} class="size-5" />
              </span>
              <span class="min-w-0">
                <span class="block font-semibold leading-snug">{event.name}</span>
                {Boolean(event.years) && (
                  <span class="block text-ink-2">
                    {event.years === 1
                      ? t("calendar.oneYear")
                      : t("calendar.nYears", { count: event.years! })}
                  </span>
                )}
              </span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function TodayBirthday({ event, onOpen }: {
  event: BirthdayEvent;
  onOpen: (person: ViewPerson) => void;
}) {
  const { person, age } = event;
  const gone = Boolean(person.died);
  return (
    <div
      class={`rounded-xl ${
        gone ? "border border-line bg-inset" : "bg-accent text-on-accent shadow-card"
      }`}
    >
      <button
        type="button"
        onClick={() => onOpen(person)}
        class="flex w-full items-center gap-3.5 rounded-xl px-4 py-4 text-left"
      >
        {person.photo ? <Avatar name={person.name} src={photoUrl(person)} class="size-14" /> : (
          <span
            class={`grid size-12 shrink-0 place-items-center rounded-full ${
              gone ? "bg-surface text-ink-2" : "bg-on-accent text-accent"
            }`}
          >
            <TypeIcon type={gone ? "memorial" : "birthday"} class="size-6" />
          </span>
        )}
        <span class="min-w-0 flex-1">
          <span class="block text-lg font-semibold leading-snug">
            {gone
              ? t("calendar.inMemoryOf", { name: person.name })
              : t("calendar.todayBirthday", { name: person.name })}
          </span>
          <span class={`mt-0.5 block ${gone ? "text-ink-2" : ""}`}>
            {gone
              ? age ? t("calendar.todayWouldHaveTurned", { age }) : t("calendar.todayTheirBirthday")
              : age
              ? t("calendar.age.turns", { age })
              : null}
          </span>
        </span>
      </button>
      {person.phone && !gone && (
        <div class="px-4 pb-4">
          <ContactButtons
            name={person.name}
            phone={person.phone}
            class="bg-on-accent text-accent focus-visible:outline-on-accent"
          />
        </div>
      )}
    </div>
  );
}

/** The next few birthdays after today, whoever they belong to. */
export function ComingUp({ events, todayKey, onOpenPerson }: {
  events: BirthdayEvent[];
  todayKey: string;
  onOpenPerson: (person: ViewPerson) => void;
}) {
  return (
    <section class="mt-6" aria-labelledby="coming-up-heading">
      <h2 id="coming-up-heading" class="text-lg font-semibold">{t("calendar.nextUp")}</h2>
      <div class="card mt-2 grid gap-1 p-2 sm:grid-cols-2">
        {events.length
          ? events.map((event, index) => (
            <PersonRow
              key={event.person.id}
              person={event.person}
              dateKey={event.date}
              todayKey={todayKey}
              now={index === 0}
              onOpen={onOpenPerson}
            />
          ))
          : <p class="px-2.5 py-3 text-ink-2 sm:col-span-2">{t("calendar.nothingUpcoming")}</p>}
      </div>
    </section>
  );
}
