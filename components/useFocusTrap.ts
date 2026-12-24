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

/** Keeps Tab and Shift+Tab inside an open dialog for as long as it is mounted. */
export function useFocusTrap(dialog: RefObject<HTMLElement>) {
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const el = dialog.current;
      if (event.key !== "Tab" || !el) return;
      const items = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)]
        .filter((item) => item.getClientRects().length > 0);
      if (!items.length) return;
      const active = document.activeElement;
      const outside = !el.contains(active);
      const leaving = event.shiftKey ? active === items[0] : active === items.at(-1);
      if (!outside && !leaving) return;
      event.preventDefault();
      (event.shiftKey ? items.at(-1)! : items[0]).focus();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);
}
