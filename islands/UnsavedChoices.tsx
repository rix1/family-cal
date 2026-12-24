import { useEffect, useRef } from "preact/hooks";

/**
 * Inside a form with boxes to tick, on a page with other forms. Pressing a
 * button in one of those saves the ticks first, so they aren't lost when the
 * page loads again. Leaving in another way, the browser asks.
 */
export function UnsavedChoices() {
  const place = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    const form = place.current!.closest("form")!;
    let done = false;
    let saving = false;
    const unsaved = () =>
      !done &&
      [...form.querySelectorAll("input")].some((input) => input.checked !== input.defaultChecked);

    async function onSubmit(event: SubmitEvent) {
      if (event.target === form) done = true;
      if (!unsaved()) return;
      event.preventDefault();
      if (saving) return;
      saving = true;
      const other = event.target as HTMLFormElement;
      // Not `form.action`: that is the field with that name.
      const saved = await fetch(location.href, { method: "POST", body: new FormData(form) })
        .then(({ url }) => new URL(url).searchParams.get("saved") === "groups", () => false);
      saving = false;
      // If it didn't work, sending the form itself shows why.
      if (!saved) return form.requestSubmit();
      done = true;
      other.requestSubmit(event.submitter);
    }
    const onLeave = (event: BeforeUnloadEvent) => {
      if (unsaved()) event.preventDefault();
    };
    // Back on a page the browser had kept, after leaving it.
    const onShow = () => done = false;
    document.addEventListener("submit", onSubmit);
    addEventListener("beforeunload", onLeave);
    addEventListener("pageshow", onShow);
    return () => {
      document.removeEventListener("submit", onSubmit);
      removeEventListener("beforeunload", onLeave);
      removeEventListener("pageshow", onShow);
    };
  }, []);
  return <span ref={place} hidden />;
}
