import { useEffect, useRef } from "preact/hooks";

/**
 * Inside a form that needs no answer from the reader: sends it as soon as the
 * page is looked at. Mail scanners that only fetch the page don't get this far,
 * and the form keeps its button for browsers where this doesn't run.
 */
export function SubmitAtOnce() {
  const place = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    let sent = false;
    const send = () => {
      if (sent || document.visibilityState !== "visible") return;
      sent = true;
      place.current?.closest("form")?.requestSubmit();
    };
    send();
    // Loaded ahead of time, or in a tab behind this one.
    document.addEventListener("visibilitychange", send);
    return () => document.removeEventListener("visibilitychange", send);
  }, []);
  return <span ref={place} hidden />;
}
