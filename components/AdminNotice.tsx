import type { ComponentChildren } from "preact";

/** What just happened, on top of an admin page until the next visit. */
export function AdminNotice({ children }: { children: ComponentChildren }) {
  return (
    <p role="status" class="mt-6 rounded-lg bg-accent-soft px-4 py-3 font-medium text-accent-2">
      {children}
    </p>
  );
}
