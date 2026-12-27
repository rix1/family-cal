import { AppHeader } from "@/components/AppHeader.tsx";
import { type Notice, noticeMs, NoticeToast } from "@/components/NoticeToast.tsx";
import type { EventSaved } from "@/islands/EventForm.tsx";
import type { PersonSaved } from "@/islands/PersonForm.tsx";
import { nextOccurrence, osloTodayKey } from "@/lib/dates.ts";
import { retainAvailable, toggleSelection } from "@/lib/filter_selection.ts";
import { t } from "@/lib/i18n.ts";
import { namesOf } from "@/lib/calendar/people.ts";
import { sendJson } from "@/components/send_json.tsx";
import type { FamilyEvent, RecordKind } from "@/lib/model.ts";
import {
  type CalendarViewData,
  eventToView,
  type ViewEvent,
  type ViewPerson,
} from "@/lib/view_data.ts";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { addDays, firstOfMonthOffset, parseDate, toKey } from "@/lib/calendar/dates.ts";
import { missingBirthdays, recentBirthdays, upcomingBirthdays } from "@/lib/calendar/birthdays.ts";
import { buildRawEvents, filterEvents } from "@/lib/calendar/events.ts";
import { typeLabel } from "@/lib/calendar/labels.ts";
import { personDetail } from "@/lib/calendar/people.ts";
import { type PeopleSort, sortPeople } from "@/lib/calendar/people_sort.ts";
import { searchEvents, searchPeople } from "@/lib/calendar/search.ts";
import { type ComingMonth, comingMonths, timelineMonths } from "@/lib/calendar/timeline.ts";
import { ActionBar } from "@/components/calendar/ActionBar.tsx";
import { ChangesLink } from "@/components/calendar/ChangesLink.tsx";
import { MissingBirthdays, QuizLink, RecentlyCelebrated } from "@/components/calendar/Extras.tsx";
import { FindBar, type ListView } from "@/components/calendar/FindBar.tsx";
import { PlusIcon, SearchIcon } from "@/components/calendar/icons.tsx";
import { PeopleList, SearchResults } from "@/components/calendar/PeopleList.tsx";
import { PeopleSortBar } from "@/components/calendar/PeopleSortBar.tsx";
import { PrintLink } from "@/components/calendar/PrintLink.tsx";
import { PersonSheet } from "@/components/calendar/PersonSheet.tsx";
import { Timeline } from "@/components/calendar/timeline.tsx";
import { ComingUp, Today, TODAY_HEADING_ID } from "@/components/calendar/Today.tsx";
import { Welcome } from "@/components/calendar/Welcome.tsx";
import { useSheet } from "@/components/calendar/useSheet.ts";
import { useTimelineWindow } from "@/components/calendar/useTimelineWindow.ts";

const UPCOMING_COUNT = 6;
const RECENT_COUNT = 4;
const RECENT_DAYS = 60;

/** "Gått bort" is opt-in, so the calendar is about celebrating by default. */
const shownByDefault = (type: string) => type !== "memorial";

interface CalendarProps extends CalendarViewData {
  viewerName: string;
  /** The person who is this viewer, once they have said so. */
  me?: string | null;
  editUrl?: string;
  saveUrl?: string;
  /** Editor endpoint for adding a single event (`/api/events`). */
  eventsSaveUrl?: string;
  logoutUrl?: string;
  /** Groups this viewer follows; groups outside this set show disabled in the filter. */
  followedGroups: string[];
  /** The viewer's own personal-list key, or null until its first use creates it. */
  personalKey?: string | null;
  /** Set until they have closed the welcome screen. */
  welcome?: { offerPasskey: boolean } | null;
}

/**
 * The front page. Top to bottom: today, the next birthdays, search and filter,
 * and the timeline; everything else comes after, or beside it on a wide screen.
 * Today and the next birthdays always cover everyone you follow. Search does
 * too; the filter only narrows the timeline and the list of people.
 */
export function Calendar({
  viewerName,
  groups: initialGroups,
  people: initialPeople,
  holidays,
  events: initialOccasions,
  me: initialMe = null,
  editUrl,
  saveUrl,
  eventsSaveUrl,
  logoutUrl,
  followedGroups: initialFollowedGroups,
  personalKey: initialPersonalKey = null,
  welcome = null,
}: CalendarProps) {
  // Groups and the follow-list are state: saving a person can create a new
  // branch or the viewer's personal list, and both must appear (followed and
  // filter-active) without a reload.
  const [groups, setGroups] = useState(initialGroups);
  const [followedGroups, setFollowedGroups] = useState(initialFollowedGroups);
  const [personalKey, setPersonalKey] = useState(initialPersonalKey);
  const [people, setPeople] = useState(initialPeople);
  const [savedMe, setMe] = useState(initialMe);
  const [occasions, setOccasions] = useState(initialOccasions);
  const [welcoming, setWelcoming] = useState(welcome !== null);
  const [signedOut, setSignedOut] = useState(false);
  const [query, setQuery] = useState("");
  const [listView, setListView] = useState<ListView>("calendar");
  const [sort, setSort] = useState<PeopleSort>({ by: "name", reversed: false });
  const [notice, setNotice] = useState<Notice | null>(null);
  const searchInput = useRef<HTMLInputElement | null>(null);
  const undoButton = useRef<HTMLButtonElement | null>(null);
  const sheet = useSheet({ undoButton });
  const timeline = useTimelineWindow();

  // Phones keep a page open for days. Coming back to it on a new day must not
  // show yesterday as today. The day is Oslo's, on the server and in the browser.
  const [todayKey, setTodayKey] = useState(() => osloTodayKey());
  useEffect(() => {
    const refresh = () => setTodayKey(osloTodayKey());
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, []);
  const today = useMemo(() => parseDate(todayKey), [todayKey]);
  const currentYear = today.getFullYear();

  const allTypes = useMemo(
    () => [
      ...new Set([
        "birthday",
        ...(people.some((person) => person.died) ? ["memorial"] : []),
        ...occasions.map((occasion) => occasion.kind),
        "holiday",
      ]),
    ],
    [people, occasions],
  );
  const [activeTypes, setActiveTypes] = useState(() => new Set(allTypes.filter(shownByDefault)));
  const [activeGroups, setActiveGroups] = useState(() => new Set(followedGroups));
  // The first wedding in the family, or one that came back with "Angre", has to
  // show without anyone finding it in the filter.
  const knownTypes = useRef(new Set(allTypes));
  useEffect(() => {
    const added = allTypes.filter((type) => !knownTypes.current.has(type));
    if (!added.length) return;
    for (const type of added) knownTypes.current.add(type);
    setActiveTypes((current) => new Set([...current, ...added.filter(shownByDefault)]));
  }, [allTypes]);
  useEffect(() => {
    setActiveGroups((current) => retainAvailable(current, Object.keys(groups)));
  }, [groups]);
  const filtered = allTypes.some((type) => activeTypes.has(type) !== shownByDefault(type)) ||
    followedGroups.some((key) => key in groups && !activeGroups.has(key));

  // Someone deleted is nobody to be, until they are brought back.
  const me = people.some((person) => person.id === savedMe) ? savedMe : null;
  const personLookup = useMemo(
    () => new Map(people.map((person) => [person.id.toLowerCase(), person])),
    [people],
  );

  // One year back and one ahead at the least, so what's next and what's just
  // been are always there, whatever stretch the timeline shows.
  const { range } = timeline;
  const rawEvents = useMemo(() => {
    const start = firstOfMonthOffset(today, range.first).getFullYear();
    const end = firstOfMonthOffset(today, range.first + range.count - 1).getFullYear();
    return buildRawEvents(
      people,
      holidays,
      occasions,
      Math.min(currentYear - 1, start),
      Math.max(currentYear + 1, end),
    );
  }, [people, holidays, occasions, today, range]);

  const upcoming = upcomingBirthdays(rawEvents, todayKey, UPCOMING_COUNT);
  const recentStart = toKey(addDays(today, -RECENT_DAYS));
  const recent = recentBirthdays(rawEvents, recentStart, todayKey, RECENT_COUNT);
  const missing = missingBirthdays(people);

  const timelineEvents = useMemo(
    () => filterEvents(rawEvents, activeGroups, activeTypes),
    [rawEvents, activeGroups, activeTypes],
  );
  const months = useMemo(
    () => timelineMonths(timelineEvents, range, today),
    [timelineEvents, range, today],
  );
  const listedPeople = useMemo(
    () =>
      sortPeople(
        people
          .filter((person) => activeGroups.has(person.affiliation))
          .filter((person) => !person.died || activeTypes.has("memorial")),
        sort,
      ),
    [people, activeGroups, activeTypes, sort],
  );

  const searching = query.trim() !== "";
  const showingTimeline = !searching && listView === "calendar";

  function takeAwayNotice() {
    // The button to undo goes with it, and must not take the focus along.
    if (undoButton.current && undoButton.current === document.activeElement) sheet.returnFocus();
    setNotice(null);
  }
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(takeAwayNotice, noticeMs(notice));
    return () => clearTimeout(timer);
  }, [notice]);

  const openPerson = (person: ViewPerson) => sheet.show({ kind: "person", person });
  const openEvent = (event: ViewEvent) => sheet.show({ kind: "event", event });
  const openAdd = saveUrl || eventsSaveUrl ? () => sheet.show({ kind: "choose" }) : undefined;

  // Someone being read about is shown as they are now, also after an undo that
  // was about a relative. A form keeps what it started from, to tell what is changed.
  const { view } = sheet;
  const shownInSheet = view?.kind === "person"
    ? { ...view, person: people.find(({ id }) => id === view.person.id) ?? view.person }
    : view;

  /** Put a saved record into a list, or take a deleted one out of it. */
  function replaced<T extends { id: string }>(list: T[], id: string, record: T | null): T[] {
    if (!record) return list.filter((other) => other.id !== id);
    return list.some((other) => other.id === id)
      ? list.map((other) => other.id === id ? record : other)
      : [...list, record];
  }

  /** Say what was done, with a button that takes it back when something was changed. */
  function announce(
    message: string,
    kind: RecordKind,
    id: string,
    change: number | null,
  ) {
    const undo = change === null
      ? undefined
      : { label: t("changes.undo"), run: () => undoChange(kind, id, change) };
    setNotice({ message, undo });
  }

  async function undoChange(kind: RecordKind, id: string, change: number) {
    takeAwayNotice(); // so a second press can't undo twice
    const sent = await sendJson<{ record: unknown; missed: string[]; people?: ViewPerson[] }>(
      "/api/changes",
      "POST",
      { kind, id, change },
      { nothingTyped: true },
    );
    if (!sent.answer) return setNotice({ message: sent.error });
    const { record, missed, people: now } = sent.answer;
    if (now) setPeople(now);
    else {
      const event = record ? eventToView(record as FamilyEvent) : null;
      setOccasions((current) => replaced(current, id, event));
    }
    // What the sheet shows of it is how it was before the undo, or is gone.
    sheet.closeIf((view) =>
      "person" in view
        ? view.person.id === id || now?.every((person) => person.id !== view.person.id) === true
        : "event" in view && view.event.id === id
    );
    setNotice({
      message: missed.length
        ? t("changes.undonePartly", { names: namesOf(missed, now ?? []) })
        : t("changes.undone"),
    });
    // Undoing something that was added removes its card, which may have had focus.
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) sheet.returnFocus();
    });
  }

  function onPersonSaved({ person: saved, people, change, group }: PersonSaved) {
    setPeople(people);
    if (group) {
      // The save created (or resolved to) a group this page didn't know about:
      // register it, follow it, and switch it on in the filter so the person
      // just added is immediately visible.
      const { key, ...view } = group;
      setGroups((current) => ({ ...current, [key]: view }));
      setFollowedGroups((current) => current.includes(key) ? current : [...current, key]);
      setActiveGroups((current) => new Set(current).add(key));
      if (group.kind === "personal") setPersonalKey(key);
    }
    openPerson(saved); // the sheet stays open; its body swaps to the detail view
    // A brand-new list or branch is the teachable moment — say what it means.
    const message = group?.kind === "personal"
      ? t("calendar.toast.savedOwnList", { name: saved.name })
      : group
      ? t("calendar.toast.savedNewBranch", { name: saved.name, group: group.label })
      : t("calendar.toast.saved", { name: saved.name });
    announce(message, "person", saved.id, change);
  }

  /** Returns whether it was saved; if not, the page says why. */
  async function saveMe(personId: string | null): Promise<boolean> {
    try {
      const response = await fetch("/api/me", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ personId }),
      });
      setSignedOut(response.status === 401);
      if (response.ok) {
        setMe(personId);
        return true;
      }
      if (response.status !== 401) {
        setNotice({ message: t("common.error.saveFailed", { status: response.status }) });
      }
    } catch {
      setNotice({ message: t("common.error.network") });
    }
    return false;
  }

  function onPersonDeleted({ person: { id, name }, people, change }: PersonSaved) {
    setPeople(people);
    sheet.close();
    announce(t("calendar.toast.deleted", { name }), "person", id, change);
  }

  function onEventSaved({ event: saved, change }: EventSaved) {
    const isNew = !occasions.some((occasion) => occasion.id === saved.id);
    setOccasions((current) => replaced(current, saved.id, saved));
    sheet.close();
    const message = isNew
      ? t("calendar.toast.added", { title: saved.title })
      : t("calendar.toast.saved", { name: saved.title });
    announce(message, "event", saved.id, change);
  }

  function onEventDeleted({ event: { id, title }, change }: EventSaved) {
    setOccasions((current) => replaced(current, id, null));
    sheet.close();
    announce(t("calendar.toast.deleted", { name: title }), "event", id, change);
  }

  // "Show in timeline": bring the timeline up with the right month in it, and
  // scroll once the sheet has closed and the page can move again.
  const scrollTarget = useRef<ViewPerson | null>(null);
  function showPersonInTimeline(person: ViewPerson) {
    const next = nextOccurrence(person.date, todayKey);
    if (!next) return;
    const [year, month] = next.split("-").map(Number);
    timeline.include((year - currentYear) * 12 + (month - 1 - today.getMonth()));
    setQuery("");
    setListView("calendar");
    // Whoever was asked for has to be there, whatever the filter hides.
    setActiveGroups((current) => new Set(current).add(person.affiliation));
    setActiveTypes((current) =>
      new Set(current).add("birthday").add(person.died ? "memorial" : "birthday")
    );
    scrollTarget.current = person;
    sheet.close();
  }
  useEffect(() => {
    const person = scrollTarget.current;
    if (!person || sheet.view) return;
    scrollTarget.current = null;
    const next = nextOccurrence(person.date, todayKey);
    const target = document.getElementById(`event-${person.id}-${next}`) ??
      document.getElementById(`day-${next}`);
    requestAnimationFrame(() => {
      target?.querySelector("button")?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "center", behavior: "smooth" });
    });
  }, [sheet.view]);

  // Going to a month: bring it into the timeline, and scroll once it is there.
  const [askedMonth, setAskedMonth] = useState<ComingMonth | null>(null);
  function goToMonth(month: ComingMonth) {
    timeline.include(month.offset);
    setQuery("");
    setListView("calendar");
    setAskedMonth({ ...month }); // a new one each time, so the same month can be asked for again
  }
  useEffect(() => {
    if (!askedMonth) return;
    const section = document.getElementById(`month-${askedMonth.key}`);
    section?.querySelector("h2")?.focus({ preventScroll: true });
    section?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [askedMonth]);

  function goToSearch() {
    // Focus first, inside the tap, or iPhones won't bring up the keyboard.
    searchInput.current?.focus({ preventScroll: true });
    searchInput.current?.closest("section")?.scrollIntoView({ block: "start" });
  }

  function goToToday() {
    globalThis.scrollTo({ top: 0, behavior: "smooth" });
    document.getElementById(TODAY_HEADING_ID)?.focus({ preventScroll: true });
  }

  function closeWelcome() {
    setWelcoming(false);
    document.getElementById(TODAY_HEADING_ID)?.focus({ preventScroll: true });
    // Closing it can also be leaving the page, through one of its links.
    fetch("/api/welcome", { method: "POST", keepalive: true })
      .catch(() => {/* worst case: it shows once more */});
  }

  const list = { groups, todayKey, onOpenPerson: openPerson };

  return (
    <>
      <AppHeader
        viewerName={viewerName}
        current="calendar"
        adminUrl={editUrl}
        logoutUrl={logoutUrl}
        menuChildren={
          <>
            <ChangesLink />
            <PrintLink />
          </>
        }
      >
        <button
          type="button"
          onClick={goToSearch}
          aria-label={t("calendar.search")}
          class="btn btn-ghost min-w-11 px-2.5"
        >
          <SearchIcon class="size-5" />
          <span class="max-sm:hidden">{t("calendar.search")}</span>
        </button>
        {openAdd && (
          <button type="button" onClick={openAdd} class="btn btn-primary max-sm:hidden">
            <PlusIcon /> {t("calendar.add")}
          </button>
        )}
      </AppHeader>

      <main class="mx-auto grid max-w-5xl grid-cols-1 gap-x-10 gap-y-10 px-4 pb-28 pt-5 sm:pb-20 sm:pt-8 lg:grid-cols-[minmax(0,1fr)_19rem]">
        <div>
          <Today
            events={rawEvents.filter((event) => event.date === todayKey)}
            todayKey={todayKey}
            onOpenPerson={openPerson}
            onOpenEvent={openEvent}
          />

          {followedGroups.length === 0
            ? (
              <p class="mt-6 rounded-xl border border-accent/40 bg-accent-soft px-4 py-3 leading-relaxed text-accent-2">
                <span class="font-semibold">{t("calendar.noGroups.title")}</span>{" "}
                {t("calendar.noGroups.before")}{" "}
                <a href="/profile/" class="font-semibold underline underline-offset-2">
                  {t("about.profileLink")}
                </a>.
              </p>
            )
            : (
              <ComingUp
                events={upcoming}
                recent={recent}
                todayKey={todayKey}
                onOpenPerson={openPerson}
              />
            )}

          <FindBar
            inputRef={searchInput}
            query={query}
            onQuery={setQuery}
            months={comingMonths(timelineEvents, today)}
            onMonth={goToMonth}
            view={listView}
            onView={setListView}
            filtered={filtered}
            filters={[
              {
                heading: t("calendar.filter.events"),
                options: allTypes.map((type) => ({ key: type, label: typeLabel(type) })),
                active: activeTypes,
                onToggle: (type) => setActiveTypes((current) => toggleSelection(current, type)),
              },
              {
                heading: t("calendar.filter.groups"),
                options: Object.entries(groups).map(([key, group]) => ({
                  key,
                  label: group.label,
                  disabled: !followedGroups.includes(key),
                })),
                active: activeGroups,
                onToggle: (key) => setActiveGroups((current) => toggleSelection(current, key)),
                footer: (
                  <p class="text-sm leading-relaxed text-ink-3">
                    {t("calendar.filter.groupsFooter")}{" "}
                    <a
                      href="/profile/"
                      class="font-medium text-accent-2 underline underline-offset-2"
                    >
                      {t("about.profileLink")}
                    </a>.
                  </p>
                ),
              },
            ]}
          />

          {searching && (
            <SearchResults
              {...list}
              query={query}
              people={searchPeople(people, query)}
              events={searchEvents(rawEvents, query, todayKey)}
              onOpenEvent={openEvent}
              onClear={() => {
                setQuery("");
                searchInput.current?.focus();
              }}
              onAdd={openAdd}
            />
          )}

          {!searching && listView === "people" && (
            <div class="mt-4">
              {listedPeople.length > 1 && <PeopleSortBar sort={sort} onSort={setSort} />}
              <PeopleList
                {...list}
                people={listedPeople}
                empty={t(filtered ? "calendar.emptyTimeline" : "calendar.noPeople")}
              />
            </div>
          )}

          {showingTimeline && (
            <div class="mt-4">
              {timeline.canShowEarlier && (
                <button
                  type="button"
                  onClick={timeline.showEarlier}
                  class="btn btn-ghost mb-4 w-full"
                >
                  {t("calendar.showEarlier")}
                </button>
              )}
              <Timeline
                months={months}
                empty={t(filtered ? "calendar.emptyTimeline" : "calendar.emptyMonths")}
                ctx={{
                  todayKey,
                  groups,
                  personLookup,
                  onOpenPerson: openPerson,
                  onOpenEvent: openEvent,
                }}
              />
              <button type="button" onClick={timeline.showLater} class="btn btn-ghost mt-8 w-full">
                {t("calendar.showLater")}
              </button>
            </div>
          )}
        </div>

        <aside class="grid content-start gap-6" aria-label={t("calendar.more")}>
          <RecentlyCelebrated events={recent} todayKey={todayKey} onOpenPerson={openPerson} />
          {saveUrl && (
            <MissingBirthdays
              people={missing}
              onPick={(person) => sheet.show({ kind: "edit", person })}
            />
          )}
          <QuizLink />
        </aside>
      </main>

      {shownInSheet && (
        <PersonSheet
          view={shownInSheet}
          open={sheet.open}
          closing={sheet.closing}
          detail={"person" in shownInSheet
            ? personDetail(shownInSheet.person, people, currentYear, todayKey)
            : null}
          groups={groups}
          followed={followedGroups}
          people={people}
          me={me}
          onMe={async (personId) => {
            if (await saveMe(personId)) {
              setNotice({ message: t(personId ? "me.saved" : "me.removed") });
            }
          }}
          signedOut={signedOut}
          personalKey={personalKey}
          saveUrl={saveUrl}
          eventsSaveUrl={eventsSaveUrl}
          editUrl={editUrl}
          todayKey={todayKey}
          personLookup={personLookup}
          onView={sheet.show}
          onClose={sheet.leave}
          askFirst={sheet.askFirst}
          onPersonSaved={onPersonSaved}
          onPersonDeleted={onPersonDeleted}
          onEventSaved={onEventSaved}
          onEventDeleted={onEventDeleted}
          onShowInTimeline={showPersonInTimeline}
          closeButtonRef={sheet.closeButton}
          undoButton={undoButton}
        />
      )}

      {welcoming && (
        <Welcome
          viewerName={viewerName}
          people={people}
          me={me}
          onMe={saveMe}
          signedOut={signedOut}
          offerPasskey={welcome?.offerPasskey ?? false}
          onClose={closeWelcome}
        />
      )}

      <ActionBar onAdd={openAdd} onToday={goToToday} />

      <NoticeToast notice={notice} undoButton={undoButton} class="bottom-20 sm:bottom-4" />
    </>
  );
}
