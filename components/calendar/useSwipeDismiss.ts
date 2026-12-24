import type { RefObject } from "preact";
import { useEffect, useRef } from "preact/hooks";

/**
 * Swipe-down-to-dismiss for the mobile bottom-sheet, modeled on Vaul's drawer
 * physics (github.com/emilkowalski/vaul): the sheet follows the finger once
 * its content sits at the top, drags above the open position meet logarithmic
 * resistance, and release closes on flick velocity (>0.4 px/ms) or distance
 * (>25% of the sheet) — anything less springs back on Vaul's ease curve. The
 * backdrop dim follows the drag so letting go mid-way reads as reversible.
 *
 * Touch events over pointer events on purpose: iOS only honors preventDefault
 * from a non-passive touchmove listener, and the undecided phase must claim
 * downward moves before Safari starts rubber-banding the scroller.
 */
const EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
const VELOCITY_THRESHOLD = 0.4; // px/ms — a flick closes regardless of distance
const CLOSE_THRESHOLD = 0.25; // fraction of sheet height dragged
const SLOP = 6; // px of movement before committing to drag vs. scroll

export function useSwipeDismiss(
  sheet: RefObject<HTMLElement>,
  backdrop: RefObject<HTMLElement>,
  /** Returns false when the sheet stays open after all. */
  onClose: () => boolean,
) {
  // The latest close callback without re-wiring listeners each render.
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const el = sheet.current;
    const dim = backdrop.current;
    if (!el || !dim) return;

    let tracking = false;
    let decided = false;
    let dragging = false;
    let startY = 0;
    let startT = 0;
    let offset = 0;

    // A scrolled scroller between the finger and the sheet (the sheet body
    // itself, or e.g. an overflowing textarea) owns the gesture until it is
    // back at its top — the same walk Vaul does.
    function scrolledAncestor(target: EventTarget | null): boolean {
      let node = target instanceof Element ? target : null;
      while (node && node !== el!.parentElement) {
        if (node.scrollHeight > node.clientHeight + 1 && node.scrollTop > 0) return true;
        node = node.parentElement;
      }
      return false;
    }

    function onStart(event: TouchEvent) {
      // Bottom-sheet mode only; from sm up the sheet is a side panel.
      tracking = event.touches.length === 1 &&
        !globalThis.matchMedia("(min-width: 640px)").matches;
      if (!tracking) return;
      decided = false;
      dragging = false;
      offset = 0;
      startY = event.touches[0].clientY;
      startT = performance.now();
    }

    function onMove(event: TouchEvent) {
      if (!tracking || event.touches.length !== 1) return;
      const y = event.touches[0].clientY;
      let dy = y - startY;
      if (!decided) {
        // Downward with everything at the top can only mean dismiss; claim it
        // now — once iOS starts overscrolling, preventDefault stops working.
        const dismissable = dy > 0 && !scrolledAncestor(event.target);
        if (dismissable) event.preventDefault();
        if (Math.abs(dy) < SLOP) return;
        decided = true;
        dragging = dismissable && !globalThis.getSelection()?.toString();
        if (!dragging) return;
        // Re-anchor so the sheet doesn't jump by the slop distance.
        startY = y;
        startT = performance.now();
        dy = 0;
        el!.style.transition = "none";
        dim!.style.transition = "none";
      }
      if (!dragging) return;
      event.preventDefault();
      // Above the open position: Vaul's dampenValue, 8·(ln(v+1)−2), which
      // holds the sheet still for small pulls then creeps up logarithmically.
      offset = dy >= 0 ? dy : Math.min(-(8 * (Math.log(-dy + 1) - 2)), 0);
      el!.style.transform = `translate3d(0, ${offset}px, 0)`;
      const progress = Math.max(offset, 0) / el!.getBoundingClientRect().height;
      dim!.style.backgroundColor = `rgb(0 0 0 / ${(0.3 * (1 - progress)).toFixed(3)})`;
    }

    function onEnd() {
      tracking = false;
      if (!dragging) return;
      dragging = false;
      const height = el!.getBoundingClientRect().height;
      const velocity = offset / Math.max(performance.now() - startT, 1);
      const away = offset > 0 &&
        (velocity > VELOCITY_THRESHOLD || offset > height * CLOSE_THRESHOLD);
      if (away && close.current()) {
        // Finish the exit from where the finger let go. 190ms matches the
        // owner's close timer, which unmounts the sheet when it fires.
        el!.style.transition = `transform 190ms ${EASE}`;
        el!.style.transform = `translate3d(0, ${height}px, 0)`;
        return;
      }
      // Staying open: spring back and hand control to the classes.
      const reduced = globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const duration = reduced ? "1ms" : `500ms ${EASE}`;
      el!.style.transition = `transform ${duration}`;
      el!.style.transform = "";
      dim!.style.transition = `background-color ${duration}`;
      dim!.style.backgroundColor = "";
      setTimeout(() => {
        if (dragging) return;
        el!.style.transition = "";
        dim!.style.transition = "";
      }, 520);
    }

    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: false });
    el.addEventListener("touchend", onEnd);
    el.addEventListener("touchcancel", onEnd);
    return () => {
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onEnd);
    };
  }, []);
}
