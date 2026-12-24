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
    <div class="flex flex-wrap items-center gap-x-4 gap-y-3">
      <Avatar name={name} src={src} class="size-20 text-2xl" />
      <div class="flex flex-wrap gap-2">
        <label class="btn btn-ghost relative cursor-pointer focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent">
          {t(working ? "photo.working" : src ? "photo.change" : "photo.add")}
          <input
            type="file"
            accept="image/*"
            class="sr-only"
            disabled={working}
            onChange={(event) => choose(event.currentTarget)}
          />
        </label>
        {src && (
          <button type="button" class="btn btn-ghost" onClick={() => onChange(null)}>
            {t("photo.remove")}
          </button>
        )}
      </div>
      <p role="status" class="w-full font-medium text-danger empty:hidden">
        {failed && t("photo.unreadable")}
      </p>
    </div>
  );
}
