import type { MonthWindow } from "@/lib/calendar/timeline.ts";
import { useLayoutEffect, useRef, useState } from "preact/hooks";

/** Few enough that what follows the timeline is within reach on a phone. */
const INITIAL_MONTHS = 4;
const STEP = 6;
const PAST_STEP = 12;
const MAX_PAST_MONTHS = 120;

/** Which months are rendered, and the ways to get more of them. */
export function useTimelineWindow() {
  const [range, setRange] = useState<MonthWindow>({ first: 0, count: INITIAL_MONTHS });
  const restore = useRef<{ y: number; height: number } | null>(null);

  function showLater() {
    setRange((current) => ({ ...current, count: current.count + STEP }));
  }

  function showEarlier() {
    restore.current = { y: globalThis.scrollY, height: document.documentElement.scrollHeight };
    setRange(({ first, count }) => {
      const added = Math.min(PAST_STEP, MAX_PAST_MONTHS + first);
      return { first: first - added, count: count + added };
    });
  }

  /** Make sure the month at `offset` from this one is rendered. */
  function include(offset: number) {
    setRange((current) => ({
      ...current,
      count: Math.max(current.count, offset - current.first + 1),
    }));
  }

  // Earlier months grow the page above the reader; keep what they were looking
  // at where it was.
  useLayoutEffect(() => {
    if (!restore.current) return;
    const { y, height } = restore.current;
    restore.current = null;
    globalThis.scrollTo({
      top: y + document.documentElement.scrollHeight - height,
      behavior: "instant",
    });
  }, [range.first]);

  return {
    range,
    showLater,
    showEarlier,
    include,
    canShowEarlier: range.first > -MAX_PAST_MONTHS,
  };
}
