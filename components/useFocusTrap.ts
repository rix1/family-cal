import type { RefObject } from "preact";
import { useEffect } from "preact/hooks";

const FOCUSABLE = [
  "a[href]",
  "button:not(:disabled)",
  "input:not(:disabled)",
  "select:not(:disabled)",
  "textarea:not(:disabled)",
  "summary",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

/**
 * Keeps Tab and Shift+Tab inside an open dialog for as long as it is mounted.
 * `also` is a button outside it that can be reached all the same, after the last
 * one inside, for as long as it is on the page.
 */
export function useFocusTrap(dialog: RefObject<HTMLElement>, also?: RefObject<HTMLElement>) {
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const el = dialog.current;
      if (event.key !== "Tab" || !el) return;
      const inside = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)]
        .filter((item) => item.getClientRects().length > 0);
      const extra = also?.current;
      const items = extra ? [...inside, extra] : inside;
      if (!items.length) return;
      const active = document.activeElement;
      const at = items.findIndex((item) => item === active);
      // Between two of the dialog's own the browser finds the way itself.
      const next = at + (event.shiftKey ? -1 : 1);
      if (at === -1 ? el.contains(active) : next >= 0 && next < inside.length && active !== extra) {
        return;
      }
      event.preventDefault();
      const target = at === -1 ? (event.shiftKey ? -1 : 0) : next % items.length;
      items.at(target)!.focus();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);
}
