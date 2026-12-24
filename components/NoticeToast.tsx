export interface Notice {
  message: string;
  /** Takes back what the message is about. */
  undo?: { label: string; run: () => void };
}

/** How long a notice stays: long enough to read, and to reach the button when there is one. */
export function noticeMs(notice: Notice): number {
  return notice.undo ? 12_000 : 4000;
}

/** A short message at the bottom of the page, with a button to undo what it says. */
export function NoticeToast({ notice }: { notice: Notice | null }) {
  return (
    <div
      role="status"
      aria-live="polite"
      class={`toast fixed bottom-4 left-1/2 z-50 flex w-max max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-3 ${
        notice ? "visible" : ""
      }`}
    >
      <span>{notice?.message}</span>
      {notice?.undo && (
        <button type="button" class="toast-action" onClick={notice.undo.run}>
          {notice.undo.label}
        </button>
      )}
    </div>
  );
}
