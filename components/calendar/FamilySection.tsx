import { familyOf, kinship } from "@/lib/calendar/family.ts";
import { nextOccurrence } from "@/lib/dates.ts";
import { t } from "@/lib/i18n.ts";
import type { ViewPerson } from "@/lib/view_data.ts";
import { PersonRow } from "@/components/calendar/PersonRow.tsx";

/** "Dere er søskenbarn", when you have said who you are and it is clear. */
export function KinshipLine({ me, person, people }: {
  me: string | null;
  person: ViewPerson;
  people: ViewPerson[];
}) {
  const kind = me && kinship(me, person.id, people);
  return kind ? <p class="mt-2 font-medium text-accent-2">{t(`kinship.${kind}`)}</p> : null;
}

/** Parents, partner, siblings and children, each a row that opens them. */
export function FamilySection({ person, people, todayKey, onOpen }: {
  person: ViewPerson;
  people: ViewPerson[];
  todayKey: string;
  onOpen: (person: ViewPerson) => void;
}) {
  const family = familyOf(person.id, people);
  const parts = (["parents", "partners", "siblings", "children"] as const)
    .filter((part) => family[part].length > 0);
  return (
    <>
      {parts.map((part) => (
        <section key={part} class="mt-4">
          <h3 class="kicker">{t(`family.${part}`)}</h3>
          <ul class="mt-1 grid gap-1">
            {family[part].map((relative) => (
              <li key={relative.id}>
                <PersonRow
                  person={relative}
                  dateKey={nextOccurrence(relative.date, todayKey)}
                  todayKey={todayKey}
                  onOpen={onOpen}
                />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
