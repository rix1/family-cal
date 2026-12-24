import { t } from "@/lib/i18n.ts";
import { useEffect, useRef, useState } from "preact/hooks";

/** Deletes a person or an event, after asking about them by name. */
export function DeleteButton({ label, name, disabled, onDelete }: {
  label: string;
  name: string;
  disabled: boolean;
  onDelete: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const button = useRef<HTMLButtonElement | null>(null);
  // Going back and forth removes the button that had focus: hand it to the
  // safe answer, and back again.
  const asked = useRef(false);
  useEffect(() => {
    if (asking === asked.current) return;
    asked.current = asking;
    button.current?.focus();
  }, [asking]);
  if (!asking) {
    return (
      <button
        ref={button}
        type="button"
        class="btn btn-ghost text-danger"
        disabled={disabled}
        onClick={() => setAsking(true)}
      >
        {label}
      </button>
    );
  }
  return (
    <div role="group" aria-labelledby="delete-question" class="rounded-lg bg-danger-soft p-4">
      <p id="delete-question" class="font-medium text-danger">
        {t("delete.question", { name })}
      </p>
      <p class="mt-1 text-ink-2">{t("delete.canUndo")}</p>
      <div class="mt-3 grid grid-cols-2 gap-2">
        <button
          ref={button}
          type="button"
          class="btn btn-ghost"
          onClick={() => setAsking(false)}
        >
          {t("common.cancel")}
        </button>
        <button type="button" class="btn btn-danger" disabled={disabled} onClick={onDelete}>
          {t("delete.confirm")}
        </button>
      </div>
    </div>
  );
}
