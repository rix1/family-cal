import { t } from "@/lib/i18n.ts";
import type { ViewPerson } from "@/lib/view_data.ts";
import type { BirthdayEvent } from "@/lib/calendar/events.ts";
import { useState } from "preact/hooks";
import { PersonRow } from "@/components/calendar/PersonRow.tsx";
import { DiceIcon } from "@/components/calendar/icons.tsx";

/**
 * Birthdays just gone, for the ones you meant to congratulate. Only beside the
 * timeline on a wide screen; on a narrow one `ComingUp` switches to them.
 */
export function RecentlyCelebrated({ events, todayKey, onOpenPerson }: {
  events: BirthdayEvent[];
  todayKey: string;
  onOpenPerson: (person: ViewPerson) => void;
}) {
  if (!events.length) return null;
  return (
    <section class="max-lg:hidden">
      <h2 class="kicker px-2.5">{t("calendar.recentlyCelebrated")}</h2>
      <div class="mt-1 grid">
        {events.map((event) => (
          <PersonRow
            key={event.person.id}
            person={event.person}
            dateKey={event.date}
            todayKey={todayKey}
            onOpen={onOpenPerson}
          />
        ))}
      </div>
    </section>
  );
}

const INVITE_NAMES = 5;

/** A friendly ask for the birthdays nobody has filled in yet. */
export function MissingBirthdays({ people, onPick }: {
  people: ViewPerson[];
  onPick: (person: ViewPerson) => void;
}) {
  const [all, setAll] = useState(false);
  if (!people.length) return null;
  const shown = all || people.length <= INVITE_NAMES + 1 ? people : people.slice(0, INVITE_NAMES);
  return (
    <section class="rounded-xl bg-inset p-4">
      <h2 class="font-semibold">{t("calendar.missing.title")}</h2>
      <p class="mt-1 text-ink-2">{t("calendar.missing.body")}</p>
      <div class="mt-3 flex flex-wrap gap-2">
        {shown.map((person) => (
          <button
            key={person.id}
            type="button"
            class="chip"
            onClick={() => onPick(person)}
          >
            {person.name}
          </button>
        ))}
        {shown.length < people.length && (
          <button
            type="button"
            class="min-h-11 px-2 font-medium text-accent-2 underline underline-offset-2"
            onClick={() => setAll(true)}
          >
            {t("calendar.missing.more", { count: people.length - shown.length })}
          </button>
        )}
      </div>
    </section>
  );
}

export function QuizLink() {
  return (
    <a
      href="/recall/"
      class="flex items-center gap-3 rounded-xl border border-line-2 px-4 py-3 hover:bg-inset"
    >
      <span class="grid size-10 shrink-0 place-items-center rounded-lg bg-inset text-ink-2">
        <DiceIcon class="size-5" />
      </span>
      <span class="min-w-0 flex-1">
        <span class="block font-medium">{t("calendar.recall")}</span>
        <span class="block text-sm text-ink-3">{t("calendar.recallHint")}</span>
      </span>
    </a>
  );
}
