import { AppHeader, MenuIcon } from "@/components/AppHeader.tsx";
import type { SavedGroup } from "@/islands/PersonForm.tsx";
import { nextOccurrence, osloTodayKey } from "@/lib/dates.ts";
import { retainAvailable, toggleSelection } from "@/lib/filter_selection.ts";
import { t } from "@/lib/i18n.ts";
import { signInUrl } from "@/lib/return_path.ts";
import type { CalendarViewData, ViewEvent, ViewPerson } from "@/lib/view_data.ts";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { addDays, firstOfMonthOffset, parseDate, toKey } from "@/lib/calendar/dates.ts";
import { missingBirthdays, recentBirthdays, upcomingBirthdays } from "@/lib/calendar/birthdays.ts";
import { buildRawEvents, filterEvents } from "@/lib/calendar/events.ts";
import { typeLabel } from "@/lib/calendar/labels.ts";
import { personDetail } from "@/lib/calendar/people.ts";
import { searchEvents, searchPeople } from "@/lib/calendar/search.ts";
import { timelineMonths } from "@/lib/calendar/timeline.ts";
import { ActionBar } from "@/components/calendar/ActionBar.tsx";
import { MissingBirthdays, QuizLink, RecentlyCelebrated } from "@/components/calendar/Extras.tsx";
import { FindBar, type ListView } from "@/components/calendar/FindBar.tsx";
import { GettingStarted } from "@/components/calendar/GettingStarted.tsx";
import { PlusIcon, SearchIcon } from "@/components/calendar/icons.tsx";
import { PeopleList, SearchResults } from "@/components/calendar/PeopleList.tsx";
import { PrintLink } from "@/components/calendar/PrintLink.tsx";
import { PersonSheet } from "@/components/calendar/PersonSheet.tsx";
import { Timeline } from "@/components/calendar/timeline.tsx";
import { ComingUp, Today, TODAY_HEADING_ID } from "@/components/calendar/Today.tsx";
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
  /** Whether this viewer has opted into the monthly email. Undefined hides every mention of it. */
  subscribed?: boolean;
  /** Groups this viewer follows; groups outside this set show disabled in the filter. */
  followedGroups: string[];
  /** The viewer's own personal-list key, or null until its first use creates it. */
  personalKey?: string | null;
  /** Whether the getting-started checklist was dismissed ("I'll do this later"). */
  checklistDismissed?: boolean;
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
  subscribed,
  followedGroups: initialFollowedGroups,
  personalKey: initialPersonalKey = null,
  checklistDismissed: initialChecklistDismissed = false,
}: CalendarProps) {
  // Groups and the follow-list are state: saving a person can create a new
  // branch or the viewer's personal list, and both must appear (followed and
  // filter-active) without a reload.
  const [groups, setGroups] = useState(initialGroups);
  const [followedGroups, setFollowedGroups] = useState(initialFollowedGroups);
  const [personalKey, setPersonalKey] = useState(initialPersonalKey);
  const [people, setPeople] = useState(initialPeople);
  const [me, setMe] = useState(initialMe);
  const [occasions, setOccasions] = useState(initialOccasions);
  const [checklistDismissed, setChecklistDismissed] = useState(initialChecklistDismissed);
  const [query, setQuery] = useState("");
  const [listView, setListView] = useState<ListView>("calendar");
  const [toast, setToast] = useState("");
  const searchInput = useRef<HTMLInputElement | null>(null);
  const sheet = useSheet();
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
  useEffect(() => {
    setActiveTypes((current) => retainAvailable(current, allTypes));
  }, [allTypes]);
  useEffect(() => {
    setActiveGroups((current) => retainAvailable(current, Object.keys(groups)));
  }, [groups]);
  const filtered = allTypes.some((type) => activeTypes.has(type) !== shownByDefault(type)) ||
    followedGroups.some((key) => key in groups && !activeGroups.has(key));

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

  const months = useMemo(
    () => timelineMonths(filterEvents(rawEvents, activeGroups, activeTypes), range, today),
    [rawEvents, activeGroups, activeTypes, range, today],
  );
  const listedPeople = useMemo(
    () =>
      people
        .filter((person) => activeGroups.has(person.affiliation))
        .filter((person) => !person.died || activeTypes.has("memorial"))
        .sort((a, b) => a.name.localeCompare(b.name, "nb")),
    [people, activeGroups, activeTypes],
  );

  const searching = query.trim() !== "";
  const showingTimeline = !searching && listView === "calendar";

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 6000);
    return () => clearTimeout(timer);
  }, [toast]);

  const openPerson = (person: ViewPerson) => sheet.show({ kind: "person", person });
  const openAdd = saveUrl || eventsSaveUrl ? () => sheet.show({ kind: "choose" }) : undefined;

  function onPersonSaved(saved: ViewPerson, everyone: ViewPerson[], newGroup?: SavedGroup) {
    setPeople(everyone);
    if (newGroup) {
      // The save created (or resolved to) a group this page didn't know about:
      // register it, follow it, and switch it on in the filter so the person
      // just added is immediately visible.
      const { key, ...view } = newGroup;
      setGroups((current) => ({ ...current, [key]: view }));
      setFollowedGroups((current) => current.includes(key) ? current : [...current, key]);
      setActiveGroups((current) => new Set(current).add(key));
      if (newGroup.kind === "personal") setPersonalKey(key);
    }
    openPerson(saved); // the sheet stays open; its body swaps to the detail view
    // A brand-new list or branch is the teachable moment — say what it means.
    setToast(
      newGroup?.kind === "personal"
        ? t("calendar.toast.savedOwnList", { name: saved.name })
        : newGroup
        ? t("calendar.toast.savedNewBranch", { name: saved.name, group: newGroup.label })
        : t("calendar.toast.saved", { name: saved.name }),
    );
  }

  async function saveMe(personId: string | null) {
    try {
      const response = await fetch("/api/me", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ personId }),
      });
      // Nothing typed here to lose, so sign-in can take over the page.
      if (response.status === 401) return location.assign(signInUrl(location.pathname));
      if (!response.ok) {
        return setToast(t("common.error.saveFailed", { status: response.status }));
      }
      setMe(personId);
      setToast(t(personId ? "me.saved" : "me.removed"));
    } catch {
      setToast(t("common.error.network"));
    }
  }

  function onEventSaved(saved: ViewEvent) {
    setOccasions((current) => [...current, saved]);
    setToast(t("calendar.toast.added", { title: saved.title }));
    sheet.close();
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
    requestAnimationFrame(() => target?.scrollIntoView({ block: "center", behavior: "smooth" }));
  }, [sheet.view]);

  function goToSearch() {
    // Focus first, inside the tap, or iPhones won't bring up the keyboard.
    searchInput.current?.focus({ preventScroll: true });
    searchInput.current?.closest("section")?.scrollIntoView({ block: "start" });
  }

  function goToToday() {
    globalThis.scrollTo({ top: 0, behavior: "smooth" });
    document.getElementById(TODAY_HEADING_ID)?.focus({ preventScroll: true });
  }

  function dismissChecklist() {
    setChecklistDismissed(true);
    fetch("/api/welcome", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "dismiss-checklist" }),
    }).catch(() => {/* worst case: the card shows again */});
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
            <PrintLink />
            <a href="/calendar/?welcome=1">
              <MenuIcon>
                <path d="M20 12a8 8 0 1 1-2.5-5.8M18.8 3V8.2H14" />
              </MenuIcon>
              {t("calendar.showTour")}
            </a>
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
            : <ComingUp events={upcoming} todayKey={todayKey} onOpenPerson={openPerson} />}

          <FindBar
            inputRef={searchInput}
            query={query}
            onQuery={setQuery}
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
              onClear={() => {
                setQuery("");
                searchInput.current?.focus();
              }}
              onAdd={openAdd}
            />
          )}

          {!searching && listView === "people" && (
            <div class="mt-4">
              <PeopleList {...list} people={listedPeople} />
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
                ctx={{ todayKey, groups, personLookup, onOpenPerson: openPerson }}
              />
              <button type="button" onClick={timeline.showLater} class="btn btn-ghost mt-8 w-full">
                {t("calendar.showLater")}
              </button>
            </div>
          )}
        </div>

        <aside class="grid content-start gap-6" aria-label={t("calendar.more")}>
          {!checklistDismissed && (
            <GettingStarted
              followsGroups={followedGroups.length > 0}
              subscribed={subscribed}
              onDismiss={dismissChecklist}
            />
          )}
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

      {sheet.view && (
        <PersonSheet
          view={sheet.view}
          open={sheet.open}
          closing={sheet.closing}
          detail={"person" in sheet.view
            ? personDetail(sheet.view.person, people, currentYear, todayKey)
            : null}
          groups={groups}
          people={people}
          me={me}
          onMe={saveMe}
          personalKey={personalKey}
          saveUrl={saveUrl}
          eventsSaveUrl={eventsSaveUrl}
          editUrl={editUrl}
          todayKey={todayKey}
          personLookup={personLookup}
          onView={sheet.show}
          onClose={sheet.close}
          onPersonSaved={onPersonSaved}
          onEventSaved={onEventSaved}
          onShowInTimeline={showPersonInTimeline}
          closeButtonRef={sheet.closeButton}
        />
      )}

      <ActionBar onAdd={openAdd} onToday={goToToday} />

      <div
        role="status"
        aria-live="polite"
        class={`toast fixed bottom-20 left-1/2 z-50 w-max max-w-[calc(100%-2rem)] -translate-x-1/2 sm:bottom-4 ${
          toast ? "visible" : ""
        }`}
      >
        {toast}
      </div>
    </>
  );
}
