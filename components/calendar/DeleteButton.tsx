import { t } from "@/lib/i18n.ts";
import { useState } from "preact/hooks";

/** Deletes a person or an event, after asking about them by name. */
export function DeleteButton({ label, name, disabled, onDelete }: {
  label: string;
  name: string;
  disabled: boolean;
  onDelete: () => void;
}) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button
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
          // Takes over the focus from the button that asked.
          ref={(button) => button?.focus()}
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
