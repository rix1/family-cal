import { dateKey, osloToday } from "@/lib/dates.ts";
import { holidayNameKey, holidaysForYears } from "@/lib/holidays.ts";
import { accessibleKeys, visibleGroups } from "@/lib/access.ts";
import {
  type FamilyEvent,
  type GroupInfo,
  isPersonalGroup,
  type Person,
  type Viewer,
} from "@/lib/model.ts";
import { toViewPerson } from "@/lib/calendar/people.ts";
import { visiblePeople } from "@/lib/relations.ts";
import type { Store } from "@/lib/store.ts";

export interface ViewGroup {
  label: string;
  color: string;
  /** "personal" marks a viewer-created list; absent means family branch. */
  kind?: "personal";
  /** A list that others can follow. */
  shared?: true;
}

export interface ViewPerson {
  id: string;
  name: string;
  /** `YYYY-MM-DD`, `MM-DD` when the birth year is unknown, or "". */
  date: string;
  type: "birthday";
  affiliation: string;
  notes: string;
  died: string;
  phone?: string;
  /** Id of their photo; `photoUrl` makes the address. */
  photo?: string;
  /** The viewer added them, and may move them to a list of their own. */
  addedByMe?: true;
  /** Ids of relatives the viewer has access to as well; absent when there are none. */
  parents?: string[];
  partners?: string[];
}

export interface ViewHoliday {
  date: string;
  /** Translation key, so the name follows the language of the page. */
  nameKey: string;
}

/** An explicit life event (wedding, baptism, ...); all recur yearly. */
export interface ViewEvent {
  id: string;
  kind: string;
  title: string;
  /** `YYYY-MM-DD` (legacy data may be a year-less `MM-DD`). */
  date: string;
  /** Visibility tags, for the client-side group filter. */
  groups: string[];
  notes: string;
}

export interface CalendarViewData {
  groups: Record<string, ViewGroup>;
  people: ViewPerson[];
  holidays: ViewHoliday[];
  events: ViewEvent[];
}

function groupsToMap(groups: GroupInfo[]): Record<string, ViewGroup> {
  return Object.fromEntries(groups.map((g) => [
    g.key,
    {
      label: g.label,
      color: g.color,
      ...(isPersonalGroup(g) ? { kind: "personal" as const } : {}),
      ...(g.listed ? { shared: true as const } : {}),
    },
  ]));
}

/** Every person `viewer` has access to, as the pages show them. */
export async function viewPeople(store: Store, viewer: Viewer): Promise<ViewPerson[]> {
  const accessible = accessibleKeys(viewer, await store.listGroups());
  return await peopleToView(store, viewer, await store.listPeople(), accessible);
}

async function peopleToView(
  store: Store,
  viewer: Viewer,
  people: Person[],
  accessible: Set<string>,
): Promise<ViewPerson[]> {
  const visible = visiblePeople(people, (person) => accessible.has(person.affiliation));
  const adders = await store.addedBy(visible.map(({ id }) => id));
  return visible.map((person) => ({
    ...toViewPerson(person),
    ...(adders.get(person.id) === viewer.id ? { addedByMe: true as const } : {}),
  }));
}

function holidayWindow(): ViewHoliday[] {
  const { year } = osloToday();
  return holidaysForYears(year - 5, year + 50).map((h) => ({
    date: dateKey(h.date),
    nameKey: holidayNameKey(h),
  }));
}

export function eventToView(event: FamilyEvent): ViewEvent {
  return {
    id: event.id,
    kind: event.kind,
    title: event.title,
    date: event.date,
    groups: event.groups,
    notes: event.notes || "",
  };
}

/** What `viewer` sees: people and events in the groups they have access to. */
export async function calendarViewData(store: Store, viewer: Viewer): Promise<CalendarViewData> {
  const [groups, people, events] = await Promise.all([
    store.listGroups(),
    store.listPeople(),
    store.listEvents(),
  ]);
  const accessible = accessibleKeys(viewer, groups);
  return {
    // The filter names branches and shared lists the viewer doesn't follow too,
    // disabled; other people's private lists aren't mentioned at all.
    groups: groupsToMap(visibleGroups(groups, viewer)),
    // A person belongs to one group; an event can surface to several.
    people: await peopleToView(store, viewer, people, accessible),
    holidays: holidayWindow(),
    events: events.filter((event) => event.groups.some((g) => accessible.has(g))).map(eventToView),
  };
}
