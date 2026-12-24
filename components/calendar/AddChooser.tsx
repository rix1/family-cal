import { t } from "@/lib/i18n.ts";

export type AddChoice = "person" | "event";

/** First step of adding something: one tap on what it is, and on to its form. */
export function AddChooser({ choices, onChoose }: {
  choices: AddChoice[];
  onChoose: (choice: AddChoice) => void;
}) {
  return (
    <div class="mt-6 grid gap-3">
      {choices.map((choice) => (
        <button
          key={choice}
          type="button"
          onClick={() => onChoose(choice)}
          class="flex w-full items-start gap-4 rounded-xl border border-line-2 p-4 text-left hover:bg-inset"
        >
          <span class="grid size-12 shrink-0 place-items-center rounded-full bg-accent-soft text-accent-2">
            <svg
              class="size-6"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              {choice === "person"
                ? (
                  <>
                    <circle cx="12" cy="8" r="3.5" />
                    <path d="M5 20v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1" />
                  </>
                )
                : <path d="M4 5h16v15H4zM4 9h16M8 3v4M16 3v4M12 12v5M9.5 14.5h5" />}
            </svg>
          </span>
          <span class="min-w-0 flex-1">
            <span class="block text-lg font-semibold leading-snug">
              {t(`addChooser.${choice}`)}
            </span>
            <span class="mt-1 block text-ink-2">{t(`addChooser.${choice}.body`)}</span>
            {choice === "person" && (
              <span class="mt-2 block text-sm text-ink-3">{t("addChooser.person.note")}</span>
            )}
          </span>
        </button>
      ))}
    </div>
  );
}
