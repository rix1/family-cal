import type { ViewEvent, ViewPerson } from "@/lib/view_data.ts";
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

const CLOSE_MS = 190; // the slide-out in styles.css

/**
 * The slide-over's life cycle: enter and exit animation, scroll lock, Escape,
 * and handing focus back to whatever opened it.
 */
export function useSheet() {
  const [view, setView] = useState<SheetView | null>(null);
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const closeButton = useRef<HTMLButtonElement | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const timer = useRef<number | null>(null);

  function show(next: SheetView) {
    if (timer.current !== null) {
      // Caught on its way out: keep the sheet and slide it back in.
      clearTimeout(timer.current);
      timer.current = null;
      setClosing(false);
      setOpen(true);
    }
    // Moving on from an open sheet keeps the original trigger, so focus lands
    // back there in the end.
    if (!view) {
      trigger.current = document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    }
    setView(next);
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
      if (event.key === "Escape") close();
    }
    globalThis.addEventListener("keydown", onKeyDown);
    return () => {
      cancelAnimationFrame(raf);
      document.body.style.overflow = previousOverflow;
      globalThis.removeEventListener("keydown", onKeyDown);
      trigger.current?.focus({ preventScroll: true });
    };
  }, [shown]);

  useEffect(() => () => {
    if (timer.current !== null) clearTimeout(timer.current);
  }, []);

  return { view, open, closing, show, close, closeButton };
}
