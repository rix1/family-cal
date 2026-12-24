import { TextField } from "@/components/TextField.tsx";
import type { BranchInput } from "@/lib/branches.ts";
import { GROUP_COLORS } from "@/lib/group_colors.ts";

/** Name, description and colour of a branch. The badge follows the chosen colour. */
export function BranchFields({ typed, mistake }: { typed: BranchInput; mistake?: string }) {
  return (
    <>
      <TextField
        name="label"
        label="Name"
        value={typed.label}
        error={mistake}
        required
        autocomplete="off"
        focus={Boolean(mistake)}
      />
      <TextField
        name="description"
        label="Description (optional)"
        value={typed.description}
        hint="Who belongs here, in one sentence. Shown when people choose what to follow."
        autocomplete="off"
      />
      <fieldset>
        <legend class="font-medium">Colour</legend>
        <div class="mt-1 flex flex-wrap">
          {GROUP_COLORS.map((color) => (
            <label class="grid size-11 cursor-pointer place-items-center">
              <input
                type="radio"
                name="color"
                value={color.key}
                checked={typed.color === color.key}
                class="peer sr-only"
              />
              <span
                class={`block size-6 rounded-full border-2 opacity-60 transition peer-checked:opacity-100 peer-checked:ring-2 peer-checked:ring-ink peer-checked:ring-offset-2 peer-checked:ring-offset-surface peer-focus-visible:ring-2 peer-focus-visible:ring-accent ${color.bg} ${color.border}`}
              />
              <span class="sr-only">{color.label}</span>
            </label>
          ))}
        </div>
        <p class="mt-2">
          <span class="badge group-preview">{typed.label || "How it looks"}</span>
        </p>
      </fieldset>
    </>
  );
}
