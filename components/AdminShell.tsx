import { AppHeader } from "@/components/AppHeader.tsx";
import type { ComponentChildren } from "preact";

interface Props {
  current:
    | "home"
    | "people"
    | "events"
    | "groups"
    | "viewers"
    | "invites"
    | "newsletters"
    | "features"
    | "audit";
  viewerName: string;
  calendarUrl?: string;
  children: ComponentChildren;
}

const nav = [
  ["home", "/admin/", "Overview"],
  ["people", "/admin/people/", "People"],
  ["events", "/admin/events/", "Events"],
  ["groups", "/admin/groups/", "Branches"],
  ["viewers", "/admin/viewers/", "Members"],
  ["invites", "/admin/invites/", "Invites"],
  ["newsletters", "/admin/newsletters/", "Newsletters"],
  ["features", "/admin/features/", "Features"],
  ["audit", "/admin/audit/", "Audit"],
] as const;

export function AdminShell({ current, viewerName, calendarUrl, children }: Props) {
  return (
    <div class="min-h-screen">
      <AppHeader
        title="Administration"
        viewerName={viewerName}
        current="admin"
        calendarUrl={calendarUrl}
        adminUrl="/admin/"
        logoutUrl="/logout"
        wide
      />
      <div class="mx-auto grid max-w-7xl md:min-h-[calc(100vh-var(--header-h))] md:grid-cols-[13rem_1fr]">
        <aside class="border-b border-line px-3 py-4 md:border-b-0 md:border-r md:py-6">
          <nav class="flex gap-1 overflow-x-auto md:grid" aria-label="Admin">
            {nav.map(([key, href, label]) => (
              <a
                key={key}
                href={href}
                aria-current={current === key ? "page" : undefined}
                class={`flex min-h-11 items-center whitespace-nowrap rounded-lg px-3 py-1.5 transition-colors ${
                  current === key
                    ? "bg-inset font-semibold text-ink"
                    : "font-medium text-ink-2 hover:bg-inset hover:text-ink"
                }`}
              >
                {label}
              </a>
            ))}
          </nav>
        </aside>
        <div class="min-w-0 p-4 sm:p-8">{children}</div>
      </div>
    </div>
  );
}
