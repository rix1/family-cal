import { AppHeader } from "@/components/AppHeader.tsx";
import { t } from "@/lib/i18n.ts";
import type { ComponentChildren } from "preact";

/** The frame around the profile and the pages under it, which have a way back up. */
export function ProfilePage({ title, intro, viewerName, isAdmin, flash, children }: {
  /** Of a page under the profile; the profile itself leaves it out. */
  title?: string;
  intro?: string;
  viewerName: string;
  isAdmin: boolean;
  /** What was just done, if anything. */
  flash?: string;
  children: ComponentChildren;
}) {
  const heading = title ?? t("profile.title");
  return (
    <>
      <title>{`${heading} | ${t("app.name")}`}</title>
      <div class="min-h-screen">
        <AppHeader
          title={heading}
          viewerName={viewerName}
          current="profile"
          adminUrl={isAdmin ? "/admin/" : undefined}
          logoutUrl="/logout"
        />
        <main class={`mx-auto max-w-2xl px-4 pb-20 ${title ? "pt-4" : "pt-8"}`}>
          {title && (
            <a
              href="/profile/"
              class="mb-1 inline-flex min-h-11 items-center gap-1.5 font-medium text-accent-2 underline-offset-2 hover:underline"
            >
              <Chevron class="rotate-180" />
              {t("profile.back")}
            </a>
          )}
          <h1 class="text-2xl font-semibold tracking-tight">{heading}</h1>
          {intro && <p class="mt-2 leading-relaxed text-ink-2">{intro}</p>}
          {flash && (
            <p
              role="status"
              class="mt-6 rounded-xl border border-accent/40 bg-accent-soft px-4 py-3 font-medium text-accent-2"
            >
              {flash}
            </p>
          )}
          {children}
        </main>
      </div>
    </>
  );
}

/** Points onwards to a page, or back when turned around. */
export function Chevron({ class: cls = "" }: { class?: string }) {
  return (
    <svg
      class={`size-4 shrink-0 ${cls}`}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.6"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M6 3.5 10.5 8 6 12.5" />
    </svg>
  );
}

/** A switch that saves when it is pressed. */
export function SwitchForm({ on, action, ...label }: {
  on: boolean;
  /** What pressing it asks for. */
  action: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
}) {
  return (
    <form method="post" class="shrink-0">
      <input type="hidden" name="action" value={action} />
      <button
        type="submit"
        role="switch"
        aria-checked={on ? "true" : "false"}
        class="switch"
        {...label}
      />
    </form>
  );
}
