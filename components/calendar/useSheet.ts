import type { ViewEvent, ViewPerson } from "@/lib/view_data.ts";
import { TODAY_HEADING_ID } from "@/components/calendar/Today.tsx";
import { BackButton } from "@/lib/calendar/back_button.ts";
import type { RefObject } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";

/** What the slide-over shows. Going from one to another swaps its body in place. */
export type SheetView =
  | { kind: "person"; person: ViewPerson }
  | { kind: "edit"; person: ViewPerson }
  | { kind: "event"; event: ViewEvent }
  | { kind: "edit-event"; event: ViewEvent }
  | { kind: "choose" }
  | { kind: "add-person" }
  | { kind: "add-event" };

/** Where the reader was on the page when the sheet opened. */
interface Place {
  opener: HTMLElement;
  /** The heading above the opener, for when the opener itself is gone. */
  heading: HTMLElement | null;
}

function currentPlace(): Place | null {
  const opener = document.activeElement;
  // Safari gives a clicked button no focus, so there may be no place to keep.
  if (!(opener instanceof HTMLElement) || opener === document.body) return null;
  return { opener, heading: opener.closest("section")?.querySelector("h1, h2") ?? null };
}

const CLOSE_MS = 190; // the slide-out in styles.css

/**
 * The slide-over's life cycle: enter and exit animation, scroll lock, Escape,
 * the phone's back button, and handing focus back to whatever opened it. Deleting someone also removes
 * the card that opened them; then it goes to the button that takes it back, or
 * to the heading above where the card was.
 */
export function useSheet({ undoButton }: { undoButton: RefObject<HTMLButtonElement> }) {
  const [view, setView] = useState<SheetView | null>(null);
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const closeButton = useRef<HTMLButtonElement | null>(null);
  const place = useRef<Place | null>(null);
  // Set by a form with something in it: asks first, and keeps the sheet open.
  const askFirst = useRef<(() => void) | null>(null);
  const timer = useRef<number | null>(null);
  // For what happens later than the render it was started from, like an answer
  // from the server.
  const latest = useRef(view);
  latest.current = view;

  function show(next: SheetView) {
    if (timer.current !== null) {
      // Caught on its way out: keep the sheet and slide it back in.
      clearTimeout(timer.current);
      timer.current = null;
      setClosing(false);
      setOpen(true);
    }
    // Moving on from an open sheet keeps the original place, so focus lands
    // back there in the end.
    if (!view) place.current = currentPlace();
    setView(next);
    backButton.current?.opened();
  }

  function close() {
    if (timer.current !== null) return;
    setOpen(false);
    setClosing(true);
    timer.current = setTimeout(() => {
      timer.current = null;
      setView(null);
      setClosing(false);
    }, CLOSE_MS);
  }

  /** Put focus where the reader was, for when what has it is about to go away. */
  function returnFocus() {
    if (closeButton.current?.isConnected) return closeButton.current.focus();
    if (!place.current) return;
    const { opener, heading } = place.current;
    const target = [opener, heading, document.getElementById(TODAY_HEADING_ID)]
      .find((element) => element?.isConnected);
    if (target && target !== opener) target.tabIndex = -1; // headings take no focus otherwise
    target?.focus({ preventScroll: true });
  }

  /**
   * Close the sheet if what it shows is no longer so. A form with something in
   * it stays: what is typed there is not to be lost.
   */
  function closeIf(outdated: (view: SheetView) => boolean) {
    if (latest.current && outdated(latest.current) && !askFirst.current) close();
  }

  /** The reader's way out, by any road. Returns false when the sheet stays, to ask. */
  function leave(): boolean {
    if (askFirst.current) {
      askFirst.current();
      return false;
    }
    close();
    return true;
  }

  const backButton = useRef<BackButton | null>(null);
  useEffect(() => {
    // `leave` uses only what stays the same from one render to the next.
    const button = backButton.current = new BackButton(history, leave);
    const onPopState = ({ state }: PopStateEvent) => button.moved(state);
    globalThis.addEventListener("popstate", onPopState);
    button.start();
    return () => globalThis.removeEventListener("popstate", onPopState);
  }, []);

  const shown = view !== null;
  useEffect(() => {
    if (!shown) return;
    const raf = requestAnimationFrame(() => {
      setOpen(true);
      // A form that opens straight away has already put focus in its first field.
      const button = closeButton.current;
      if (!button?.closest("[role=dialog]")?.contains(document.activeElement)) button?.focus();
    });
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") leave();
    }
    globalThis.addEventListener("keydown", onKeyDown);
    return () => {
      cancelAnimationFrame(raf);
      document.body.style.overflow = previousOverflow;
      globalThis.removeEventListener("keydown", onKeyDown);
      backButton.current?.closed();
      if (place.current?.opener.isConnected === false && undoButton.current) {
        undoButton.current.focus();
      } else returnFocus();
    };
  }, [shown]);

  useEffect(() => () => {
    if (timer.current !== null) clearTimeout(timer.current);
  }, []);

  return {
    view,
    open,
    closing,
    show,
    close,
    closeIf,
    leave,
    askFirst,
    closeButton,
    returnFocus,
  };
}
