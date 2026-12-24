import { searchPeople } from "@/lib/calendar/search.ts";
import { t } from "@/lib/i18n.ts";
import type { ViewPerson } from "@/lib/view_data.ts";
import { PersonDate } from "@/components/calendar/text.tsx";
import { SignedOutNotice } from "@/components/SignedOutNotice.tsx";
import { useFocusTrap } from "@/components/useFocusTrap.ts";
import { browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { useEffect, useRef, useState } from "preact/hooks";

const MAX_MATCHES = 3;
const LINK = "flex min-h-11 items-center font-medium text-accent-2 underline underline-offset-2";

/**
 * The one screen a new member meets, once: what this is, that they can add and
 * correct, and one thing to do now. Saying who you are is that thing, because
 * it makes the rest personal. Leaving, whichever way, is for good.
 */
export function Welcome({ viewerName, people, me, onMe, signedOut, offerPasskey, onClose }: {
  viewerName: string;
  people: ViewPerson[];
  /** The person who is the viewer, or null until they have said so. */
  me: string | null;
  onMe: (personId: string | null) => void;
  /** Choosing failed because the device has been signed out. */
  signedOut: boolean;
  offerPasskey: boolean;
  onClose: () => void;
}) {
  const living = people.filter((person) => !person.died);
  // Most people are in here under the name they joined with.
  const [query, setQuery] = useState(() =>
    searchPeople(living, viewerName).length ? viewerName : ""
  );
  const [canUsePasskey, setCanUsePasskey] = useState(false);
  const dialog = useRef<HTMLElement | null>(null);
  const title = useRef<HTMLHeadingElement | null>(null);
  useFocusTrap(dialog);

  useEffect(() => {
    // The server can't know what this browser supports.
    setCanUsePasskey(browserSupportsWebAuthn());
    title.current?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const mine = people.find((person) => person.id === me);
  // Answering, or taking it back, removes the button that was pressed.
  const answer = useRef<HTMLDivElement | null>(null);
  const answered = useRef(mine?.id);
  useEffect(() => {
    if (answered.current === mine?.id) return;
    answered.current = mine?.id;
    answer.current?.focus();
  }, [mine?.id]);
  const matches = searchPeople(living, query).slice(0, MAX_MATCHES);

  return (
    <div class="fixed inset-0 z-50 grid place-items-center bg-black/40 p-3">
      <section
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="welcome-title"
        class="card max-h-full w-full max-w-md overflow-y-auto p-5 sm:p-8"
      >
        <h2
          ref={title}
          id="welcome-title"
          tabIndex={-1}
          class="text-2xl font-semibold tracking-tight outline-none"
        >
          {t("welcome.title", { name: viewerName.split(" ")[0] || viewerName })}
        </h2>
        <p class="mt-2 leading-relaxed text-ink-2">{t("welcome.what")}</p>
        <p class="mt-2 leading-relaxed text-ink-2">{t("welcome.contribute")}</p>

        {living.length > 0 && (
          <div
            ref={answer}
            tabIndex={-1}
            class="mt-4 rounded-xl bg-accent-soft p-4 outline-none"
          >
            {mine
              ? (
                <div role="status">
                  <p class="font-semibold">{t("welcome.youAre", { name: mine.name })}</p>
                  <p class="mt-1 text-ink-2">{t("welcome.youAre.body")}</p>
                  <button type="button" class={LINK} onClick={() => onMe(null)}>
                    {t("me.notMe")}
                  </button>
                </div>
              )
              : (
                <>
                  <label for="welcome-me" class="font-semibold">{t("welcome.who")}</label>
                  <p id="welcome-me-hint" class="mt-1 text-ink-2">{t("welcome.who.hint")}</p>
                  <input
                    id="welcome-me"
                    type="search"
                    class="input mt-2"
                    value={query}
                    placeholder={t("calendar.search.placeholder")}
                    autocomplete="off"
                    aria-describedby="welcome-me-hint"
                    onInput={(event) => setQuery(event.currentTarget.value)}
                  />
                  {query.trim() !== "" && (
                    <ul class="mt-2 grid gap-2">
                      {matches.map((person) => (
                        <li key={person.id}>
                          <button
                            type="button"
                            class="flex min-h-11 w-full flex-wrap items-center justify-between gap-x-3 rounded-lg border border-field bg-surface px-3 py-2 text-left hover:bg-inset"
                            onClick={() => onMe(person.id)}
                          >
                            <span>
                              <span class="block font-medium">{person.name}</span>
                              {person.date && (
                                <span class="block text-sm text-ink-3">
                                  <PersonDate value={person.date} />
                                </span>
                              )}
                            </span>
                            <span class="font-medium text-accent-2">{t("me.thisIsMe")}</span>
                          </button>
                        </li>
                      ))}
                      {matches.length === 0 && <li class="text-ink-2">{t("welcome.who.none")}</li>}
                    </ul>
                  )}
                </>
              )}
            {signedOut && (
              <p role="alert" class="mt-3 font-medium text-danger">
                <SignedOutNotice nothingTyped />
              </p>
            )}
          </div>
        )}

        <button type="button" class="btn btn-primary btn-lg mt-4 w-full" onClick={onClose}>
          {t("welcome.close")}
        </button>
        <div class="mt-2 grid">
          <a href="/about?open=phone#phone" class={LINK} onClick={onClose}>{t("welcome.phone")}</a>
          {offerPasskey && canUsePasskey && (
            <a href="/profile/#quick-sign-in" class={LINK} onClick={onClose}>
              {t("profile.passkeys.add")}
            </a>
          )}
        </div>
      </section>
    </div>
  );
}
