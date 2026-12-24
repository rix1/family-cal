import { viewerInitials } from "@/components/AppHeader.tsx";
import { useEffect, useState } from "preact/hooks";

/** A round photo, or initials without one. Decorative: the name stands next to it. */
export function Avatar({ name, src, class: cls }: {
  name: string;
  src: string | null;
  class: string;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  return src && !failed
    ? (
      <img
        src={src}
        alt=""
        onError={() => setFailed(true)}
        class={`shrink-0 rounded-full bg-inset object-cover ${cls}`}
      />
    )
    : (
      <span
        aria-hidden="true"
        class={`grid shrink-0 place-items-center rounded-full bg-accent-soft font-semibold text-accent-2 ${cls}`}
      >
        {viewerInitials(name)}
      </span>
    );
}
