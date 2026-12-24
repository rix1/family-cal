import type { ComponentChildren, Ref } from "preact";

export interface Notice {
  message: ComponentChildren;
  /** Takes back what the message is about. */
  undo?: { label: string; run: () => void };
}

/** How long a notice stays: long enough to read, and to reach the button when there is one. */
export function noticeMs(notice: Notice): number {
  if (typeof notice.message !== "string") return 30_000; // a way to sign in again
  return notice.undo ? 20_000 : 6000;
}

/** A short message at the bottom of the page, with a button to undo what it says. */
export function NoticeToast({ notice, undoButton, class: position = "bottom-4" }: {
  notice: Notice | null;
  undoButton?: Ref<HTMLButtonElement>;
  /** Where it sits above the bottom edge. */
  class?: string;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      class={`toast fixed ${position} left-1/2 z-50 flex w-max max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-3 ${
        notice ? "visible" : ""
      }`}
    >
      <span>{notice?.message}</span>
      {notice?.undo && (
        <button ref={undoButton} type="button" class="toast-action" onClick={notice.undo.run}>
          {notice.undo.label}
        </button>
      )}
    </div>
  );
}
