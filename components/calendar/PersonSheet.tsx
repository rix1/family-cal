import { EventForm, type EventSaved } from "@/islands/EventForm.tsx";
import { PersonForm, type PersonSaved } from "@/islands/PersonForm.tsx";
import { AddChooser } from "@/components/calendar/AddChooser.tsx";
import { SignedOutNotice } from "@/components/SignedOutNotice.tsx";
import { EventDetail } from "@/components/calendar/EventDetail.tsx";
import { UnsavedQuestion } from "@/components/calendar/UnsavedQuestion.tsx";
import { groupBadgeClass } from "@/lib/group_colors.ts";
import { t } from "@/lib/i18n.ts";
import type { ViewGroup, ViewPerson } from "@/lib/view_data.ts";
import type { MutableRef } from "preact/hooks";
import type { Ref, RefObject } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { relativeLabel } from "@/lib/calendar/dates.ts";
import { occasionLabel } from "@/lib/calendar/labels.ts";
import type { PersonDetail } from "@/lib/calendar/people.ts";
import { Avatar } from "@/components/Avatar.tsx";
import { ContactButtons } from "@/components/calendar/ContactButtons.tsx";
import { readablePhone } from "@/lib/phone.ts";
import { photoUrl } from "@/lib/photos.ts";
import { FamilySection, KinshipLine } from "@/components/calendar/FamilySection.tsx";
import { LinkedNotes, PersonDate, plainNotes } from "@/components/calendar/text.tsx";
import { useFocusTrap } from "@/components/useFocusTrap.ts";
import type { SheetView } from "@/components/calendar/useSheet.ts";
import { useSwipeDismiss } from "@/components/calendar/useSwipeDismiss.ts";

/** Leaving the page itself, where the browser asks in its own words. */
const warnBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();

/**
 * The slide-over that shows a person or an event, and doubles as the add/edit
 * form: `view` says which, and changing it swaps the body in place. The
 * open/closing state lives with `useSheet` in the Calendar island.
 */
export function PersonSheet({
  view,
  open,
  closing,
  detail,
  groups,
  followed,
  people,
  me,
  onMe,
  signedOut,
  personalKey,
  saveUrl,
  eventsSaveUrl,
  editUrl,
  todayKey,
  personLookup,
  onView,
  onClose,
  askFirst,
  onPersonSaved,
  onPersonDeleted,
  onEventSaved,
  onEventDeleted,
  onShowInTimeline,
  closeButtonRef,
  undoButton,
}: {
  view: SheetView;
  open: boolean;
  closing: boolean;
  /** Derived facts about the person shown; null while adding. */
  detail: PersonDetail | null;
  groups: Record<string, ViewGroup>;
  /** Keys of the groups the viewer follows. */
  followed: string[];
  people: ViewPerson[];
  /** The person who is the viewer, or null until they have said so. */
  me: string | null;
  onMe: (personId: string | null) => void;
  /** Saving that failed because the device has been signed out. */
  signedOut: boolean;
  personalKey: string | null;
  saveUrl?: string;
  eventsSaveUrl?: string;
  editUrl?: string;
  todayKey: string;
  /** Roster keyed by lowercased person id, for resolving @-mentions. */
  personLookup: Map<string, ViewPerson>;
  onView: (view: SheetView) => void;
  /** Returns false when the sheet stays open, because `askFirst` was set. */
  onClose: () => boolean;
  askFirst: MutableRef<(() => void) | null>;
  onPersonSaved: (saved: PersonSaved) => void;
  onPersonDeleted: (deleted: PersonSaved) => void;
  onEventSaved: (saved: EventSaved) => void;
  onEventDeleted: (deleted: EventSaved) => void;
  onShowInTimeline: (person: ViewPerson) => void;
  closeButtonRef: Ref<HTMLButtonElement>;
  /** Takes back the last thing done; outside the sheet, but still within reach. */
  undoButton: RefObject<HTMLButtonElement>;
}) {
  const person = "person" in view ? view.person : null;
  const event = "event" in view ? view.event : null;
  const group = person ? groups[person.affiliation] : undefined;
  const onOpenPerson = (next: ViewPerson) => onView({ kind: "person", person: next });
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLElement | null>(null);
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  useSwipeDismiss(sheetRef, backdropRef, onClose);
  useFocusTrap(sheetRef, undoButton);

  // A tap beside the sheet or a swipe is easily made by accident, so it can't
  // take what was typed along without asking.
  const [asking, setAsking] = useState(false);
  const typingIn = useRef<Element | null>(null);
  function onEdited() {
    askFirst.current ??= () => {
      if (!sheetRef.current?.querySelector("[role=alertdialog]")) {
        typingIn.current = document.activeElement;
      }
      setAsking(true);
    };
    addEventListener("beforeunload", warnBeforeUnload);
  }
  function keepWriting() {
    setAsking(false);
    if (typingIn.current instanceof HTMLElement) typingIn.current.focus();
  }
  function discard() {
    askFirst.current = null;
    onClose();
  }
  useEffect(() => () => {
    askFirst.current = null;
    setAsking(false);
    removeEventListener("beforeunload", warnBeforeUnload);
  }, [view.kind, person?.id, event?.id]);

  // Swapping the body (chooser to form, one person to another) removes the
  // control that had focus. Start the new content from its title instead of
  // dropping the reader back at the top of the page behind.
  useEffect(() => {
    const sheet = sheetRef.current;
    if (!open || !sheet) return;
    sheet.scrollTop = 0;
    if (!sheet.contains(document.activeElement)) titleRef.current?.focus();
  }, [view.kind, person?.id, event?.id]);

  const heading = {
    person: { kicker: t("calendar.person"), title: person?.name },
    edit: { kicker: t("calendar.editPerson"), title: person?.name },
    event: { kicker: event && occasionLabel(event.kind), title: event?.title },
    "edit-event": { kicker: t("calendar.editEvent"), title: event?.title },
    choose: { kicker: t("addChooser.kicker"), title: t("addChooser.title") },
    "add-person": { kicker: t("personForm.add"), title: t("calendar.newPerson") },
    "add-event": { kicker: t("eventForm.submit"), title: t("calendar.newEvent") },
  }[view.kind];

  return (
    <div
      ref={backdropRef}
      class={`backdrop fixed inset-0 z-40 flex items-end bg-black/30 sm:items-stretch sm:justify-end ${
        closing ? "is-closing" : ""
      }`}
      onClick={onClose}
    >
      <aside
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="person-detail-title"
        class={`sheet flex max-h-[88vh] w-full flex-col overflow-y-auto rounded-t-2xl border-t border-line bg-surface p-6 shadow-pop sm:max-h-none sm:w-[26rem] sm:rounded-none sm:border-t-0 sm:border-l ${
          open ? "is-open" : ""
        }`}
        onClick={(event) => event.stopPropagation()}
      >
        <div class="mx-auto mb-4 h-1 w-10 rounded-full bg-line-2 sm:hidden" />
        <div class="flex items-start justify-between gap-4">
          {view.kind === "person" && person && (
            <Avatar name={person.name} src={photoUrl(person)} class="size-16 text-xl" />
          )}
          <div class="min-w-0 flex-1">
            <p class="kicker">{heading.kicker}</p>
            <h2
              ref={titleRef}
              id="person-detail-title"
              tabIndex={-1}
              class="mt-1 text-xl font-semibold tracking-tight outline-none"
            >
              {heading.title}
            </h2>
            {view.kind === "person" && group && (
              <span class={`badge mt-1.5 ${groupBadgeClass(group.color)}`}>
                {group.label}
              </span>
            )}
            {view.kind === "person" && person && (
              <KinshipLine me={me} person={person} people={people} />
            )}
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            class="-mr-1.5 -mt-1.5 grid size-11 shrink-0 place-items-center rounded-full border border-line-2 bg-surface text-ink-2 hover:bg-inset hover:text-ink"
            onClick={onClose}
            aria-label={t("common.close")}
          >
            <svg
              class="size-4"
              viewBox="0 0 14 14"
              fill="none"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linecap="round"
              aria-hidden="true"
            >
              <path d="M2 2l10 10M12 2L2 12" />
            </svg>
          </button>
        </div>

        {asking && <UnsavedQuestion onStay={keepWriting} onLeave={discard} />}

        {view.kind === "choose"
          ? (
            <AddChooser
              choices={[
                ...(saveUrl ? ["person" as const] : []),
                ...(eventsSaveUrl ? ["event" as const] : []),
              ]}
              onChoose={(choice) => onView({ kind: `add-${choice}` })}
            />
          )
          : view.kind === "event" && event
          ? (
            <EventDetail
              event={event}
              groups={groups}
              personLookup={personLookup}
              onOpenPerson={onOpenPerson}
              onEdit={eventsSaveUrl ? () => onView({ kind: "edit-event", event }) : undefined}
            />
          )
          : (view.kind === "add-event" || view.kind === "edit-event") && eventsSaveUrl
          ? (
            <EventForm
              event={event}
              groups={groups}
              followed={followed}
              people={people}
              saveUrl={eventsSaveUrl}
              onSaved={onEventSaved}
              onEdited={onEdited}
              onDeleted={onEventDeleted}
              onCancel={() => onView(event ? { kind: "event", event } : { kind: "choose" })}
            />
          )
          : (view.kind === "edit" || view.kind === "add-person") && saveUrl
          ? (
            <PersonForm
              person={person}
              groups={groups}
              personalKey={personalKey}
              people={people}
              saveUrl={saveUrl}
              onSaved={onPersonSaved}
              onEdited={onEdited}
              onDeleted={onPersonDeleted}
              onCancel={() => onView(person ? { kind: "person", person } : { kind: "choose" })}
            />
          )
          : person && detail
          ? (
            <>
              {person.phone && !person.died && (
                <div class="mt-5">
                  <p class="mb-2 text-lg tabular-nums">{readablePhone(person.phone)}</p>
                  <ContactButtons name={person.name} phone={person.phone} />
                </div>
              )}
              <dl class="mt-6 grid grid-cols-2 gap-2">
                <div class="rounded-lg bg-inset p-3">
                  <dt class="kicker">{t("personForm.born")}</dt>
                  <dd class="mt-1 font-medium tabular-nums">
                    <PersonDate value={detail.born} />
                  </dd>
                </div>
                <div class="rounded-lg bg-inset p-3">
                  <dt class="kicker">
                    {person.died ? t("calendar.wouldBeThisYear") : t("calendar.ageThisYear")}
                  </dt>
                  <dd class="mt-1 font-medium tabular-nums">
                    {detail.age ?? t("common.unknown")}
                  </dd>
                </div>
                {person.died && (
                  <>
                    <div class="rounded-lg bg-inset p-3">
                      <dt class="kicker">{t("personForm.died")}</dt>
                      <dd class="mt-1 font-medium tabular-nums">
                        <PersonDate value={person.died} />
                      </dd>
                    </div>
                    <div class="rounded-lg bg-inset p-3">
                      <dt class="kicker">{t("calendar.ageAtDeath")}</dt>
                      <dd class="mt-1 font-medium tabular-nums">
                        {detail.ageAtDeath ?? t("common.unknown")}
                      </dd>
                    </div>
                  </>
                )}
                <div class="col-span-2 rounded-lg bg-inset p-3">
                  <dt class="kicker">{t("calendar.nextBirthday")}</dt>
                  <dd class="mt-1 font-medium tabular-nums">
                    {detail.next
                      ? (
                        <>
                          <PersonDate value={detail.next} /> ·{" "}
                          {relativeLabel(detail.next, todayKey)}
                        </>
                      )
                      : t("common.unknown")}
                  </dd>
                </div>
                {detail.nextMemorial && (
                  <div class="col-span-2 rounded-lg bg-inset p-3">
                    <dt class="kicker">{t("calendar.nextRemembrance")}</dt>
                    <dd class="mt-1 font-medium tabular-nums">
                      <PersonDate value={detail.nextMemorial} /> ·{" "}
                      {relativeLabel(detail.nextMemorial, todayKey)}
                    </dd>
                  </div>
                )}
              </dl>

              <FamilySection
                person={person}
                people={people}
                todayKey={todayKey}
                onOpen={onOpenPerson}
              />

              <div class="mt-4 rounded-lg bg-inset p-3">
                <p class="kicker">{t("common.notes")}</p>
                <p class="mt-1.5 whitespace-pre-wrap leading-6 text-ink-2">
                  {person.notes
                    ? (
                      <LinkedNotes
                        text={person.notes}
                        personLookup={personLookup}
                        onOpenPerson={onOpenPerson}
                      />
                    )
                    : t("calendar.noNotes")}
                </p>
              </div>

              {detail.mentionedBy.length > 0 && (
                <div class="mt-4">
                  <p class="kicker">
                    {t("calendar.mentionedBy", { count: detail.mentionedBy.length })}
                  </p>
                  <ul class="mt-2 grid gap-0.5">
                    {detail.mentionedBy.map(({ person: mentioner, age }) => (
                      <li key={mentioner.id}>
                        <button
                          type="button"
                          onClick={() => onOpenPerson(mentioner)}
                          class="flex min-h-11 w-full items-center gap-3 rounded-md px-1.5 py-1.5 text-left hover:bg-inset"
                        >
                          <span class="min-w-0 flex-1">
                            <span class="block font-medium">{mentioner.name}</span>
                            {mentioner.notes && (
                              <span class="line-clamp-2 text-sm text-ink-3">
                                {plainNotes(mentioner.notes, personLookup)}
                              </span>
                            )}
                          </span>
                          <span class="shrink-0 tabular-nums text-ink-3">
                            {age === null
                              ? "—"
                              : age === 1
                              ? t("calendar.oneYear")
                              : t("calendar.nYears", { count: age })}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div class="mt-6 grid gap-2 sm:mt-auto">
                {signedOut && (
                  <p
                    role="alert"
                    class="rounded-lg bg-danger-soft px-3 py-2 font-medium text-danger"
                  >
                    <SignedOutNotice nothingTyped />
                  </p>
                )}
                {(me === person.id || (me === null && !person.died)) && (
                  <button
                    type="button"
                    class="btn btn-ghost w-full"
                    onClick={() => onMe(me === null ? person.id : null)}
                  >
                    {t(me === null ? "me.thisIsMe" : "me.notMe")}
                  </button>
                )}
                {saveUrl && (
                  <button
                    type="button"
                    class="btn btn-ghost w-full"
                    onClick={() => onView({ kind: "edit", person })}
                  >
                    {t("calendar.editPerson")}
                  </button>
                )}
                {!saveUrl && editUrl && (
                  <a
                    class="btn btn-ghost w-full"
                    href={`${editUrl}?person=${encodeURIComponent(person.id)}`}
                  >
                    {t("calendar.editPerson")}
                  </a>
                )}
                <a
                  class="btn btn-ghost w-full"
                  href={`/calendar/changes?person=${encodeURIComponent(person.id)}`}
                >
                  {t("changes.title")}
                </a>
                {detail.next && (
                  <button
                    type="button"
                    class="btn btn-primary w-full"
                    onClick={() => onShowInTimeline(person)}
                  >
                    {t("calendar.showInTimeline")}
                  </button>
                )}
              </div>
            </>
          )
          : null}
      </aside>
    </div>
  );
}
