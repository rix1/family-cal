import { Avatar } from "@/components/Avatar.tsx";
import { t } from "@/lib/i18n.ts";
import { resizePhoto } from "@/lib/resize_photo.ts";
import { useState } from "preact/hooks";

/** Choose, change or remove a photo. Nothing is stored until the form is saved. */
export function PhotoField({ name, src, onChange }: {
  name: string;
  src: string | null;
  /** The new photo as a `data:` URL, or null to remove it. */
  onChange: (photo: string | null) => void;
}) {
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState(false);

  async function choose(input: HTMLInputElement) {
    const file = input.files?.[0];
    if (!file) return;
    setWorking(true);
    setFailed(false);
    try {
      onChange(await resizePhoto(file));
    } catch {
      setFailed(true);
    } finally {
      setWorking(false);
      input.value = ""; // so the same file can be chosen again
    }
  }

  return (
    <div>
      <div class="flex items-center gap-5">
        {/* The photo and the words beside it are one thing to press. */}
        <label class="group flex min-h-11 cursor-pointer items-center gap-4 rounded-lg focus-within:outline-2 focus-within:outline-offset-4 focus-within:outline-accent">
          <span class="relative shrink-0">
            {src
              ? (
                <>
                  <Avatar name={name} src={src} class="size-20 text-2xl" />
                  <span class="absolute -bottom-0.5 -right-0.5 grid size-8 place-items-center rounded-full border border-line-2 bg-surface text-ink-2 group-hover:text-ink">
                    <CameraIcon class="size-4" />
                  </span>
                </>
              )
              : (
                <span class="grid size-20 place-items-center rounded-full border border-dashed border-line-2 bg-inset text-ink-2 group-hover:text-ink">
                  <CameraIcon class="size-7" />
                </span>
              )}
          </span>
          <span class="font-medium text-accent-2 underline-offset-2 group-hover:underline">
            {t(working ? "photo.working" : src ? "photo.change" : "photo.add")}
          </span>
          <input
            type="file"
            accept="image/*"
            class="sr-only"
            disabled={working}
            onChange={(event) => choose(event.currentTarget)}
          />
        </label>
        {src && !working && (
          <button
            type="button"
            class="min-h-11 text-ink-2 underline-offset-2 hover:underline"
            aria-label={t("photo.remove")}
            onClick={() => onChange(null)}
          >
            {t("relatives.remove")}
          </button>
        )}
      </div>
      <p role="status" class="mt-3 font-medium text-danger empty:hidden">
        {failed && t("photo.unreadable")}
      </p>
    </div>
  );
}

/** From Lucide (https://lucide.dev, ISC license). */
function CameraIcon({ class: cls }: { class: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      class={cls}
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M13.997 4a2 2 0 0 1 1.76 1.05l.486.9A2 2 0 0 0 18.003 7H20a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1.997a2 2 0 0 0 1.759-1.048l.489-.904A2 2 0 0 1 10.004 4z" />
      <circle cx="12" cy="13" r="3" />
    </svg>
  );
}
