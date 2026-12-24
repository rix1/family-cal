import type { ComponentChildren } from "preact";

export interface FilterOption {
  key: string;
  label: string;
  disabled?: boolean;
}

export interface FilterSection {
  heading: string;
  options: FilterOption[];
  active: Set<string>;
  onToggle: (key: string) => void;
  footer?: ComponentChildren;
}

export function FilterDropdown({ label, active = false, sections }: {
  label: string;
  /** Lights the button up while the filter hides something. */
  active?: boolean;
  sections: FilterSection[];
}) {
  // Outside-click / Escape close is handled globally by PopoverBehavior (see the
  // `data-popover` attribute below).
  return (
    <details data-popover class="relative ml-auto">
      <summary
        class={`btn btn-ghost cursor-pointer list-none [&::-webkit-details-marker]:hidden ${
          active ? "border-accent bg-accent-soft text-accent-2" : ""
        }`}
      >
        <span>{label}</span>
        <svg
          class="size-3 text-ink-3"
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M2.5 4.5L6 8l3.5-3.5" />
        </svg>
      </summary>
      {
        /* The trigger sits at the right edge of its row, so the panel opens
         leftwards; the caps keep it inside the screen whatever the content. */
      }
      <div class="absolute right-0 z-30 mt-2 max-h-[70vh] w-max min-w-60 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border border-line bg-surface p-1.5 shadow-pop">
        {sections.map((section, index) => (
          <div
            key={section.heading}
            class={index === 0 ? "" : "mt-1 border-t border-line pt-1"}
          >
            <div class="kicker px-2.5 pb-1 pt-1.5">
              {section.heading}
            </div>
            {section.options.map((option) => (
              <label
                key={option.key}
                class={`flex min-h-11 items-center gap-3 rounded-lg px-2.5 py-2 font-medium ${
                  option.disabled
                    ? "cursor-not-allowed text-ink-3"
                    : "cursor-pointer hover:bg-inset"
                }`}
              >
                <input
                  type="checkbox"
                  checked={section.active.has(option.key)}
                  disabled={option.disabled}
                  onChange={() => section.onToggle(option.key)}
                  class="size-5 shrink-0 accent-accent"
                />
                <span>{option.label}</span>
              </label>
            ))}
            {section.footer && (
              <div class="mt-1 border-t border-line px-2.5 pb-1 pt-2">{section.footer}</div>
            )}
          </div>
        ))}
      </div>
    </details>
  );
}
