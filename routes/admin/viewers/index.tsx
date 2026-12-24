import { AdminShell } from "@/components/AdminShell.tsx";
import { accessibleGroups, visibleGroups } from "@/lib/access.ts";
import { adminDenied, adminViewer } from "@/lib/admin_auth.ts";
import { relativeTime } from "@/lib/dates.ts";
import { getStore } from "@/lib/db.ts";
import { lastSubscriptionFetch } from "@/lib/feed_activity.ts";
import { isPersonalGroup, viewerIsActive } from "@/lib/model.ts";
import { define } from "@/utils.ts";
import { page } from "fresh";

export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await adminViewer(ctx.req, store);
    if (!viewer) return adminDenied();
    const [members, groups, feedActivities] = await Promise.all([
      store.listViewers(),
      store.listGroups(),
      store.listFeedActivities(),
    ]);
    const params = ctx.url.searchParams;
    const activityByFeedToken = new Map(feedActivities.map((item) => [item.feedToken, item]));
    const query = params.get("q")?.trim().toLocaleLowerCase() ?? "";
    const status = params.get("status") ?? "all";
    const permission = params.get("permission") ?? "all";
    const group = params.get("group") ?? "all";
    // Lists members have kept to themselves are not an admin's to know about.
    const shown = visibleGroups(groups, viewer);
    const rows = members.map((item) => {
      const activity = activityByFeedToken.get(item.feedToken);
      return {
        id: item.id,
        name: item.name,
        email: item.email ?? "",
        createdAt: item.createdAt,
        isAdmin: item.isAdmin,
        isActive: viewerIsActive(item),
        followsAll: item.follow === "all",
        groups: accessibleGroups(item, shown),
        lastSync: activity ? lastSubscriptionFetch(activity) : null,
      };
    }).filter((item) => {
      const matchesQuery = !query ||
        `${item.name} ${item.email}`.toLocaleLowerCase().includes(query);
      const matchesStatus = status === "all" || item.isActive === (status === "active");
      const matchesPermission = permission === "all" || item.isAdmin === (permission === "admin");
      const matchesGroup = group === "all" ||
        (group === "none"
          ? item.groups.length === 0
          : item.groups.some(({ key }) => key === group));
      return matchesQuery && matchesStatus && matchesPermission && matchesGroup;
    }).sort((a, b) => a.name.localeCompare(b.name, "nb"));
    return page({
      viewer,
      viewers: rows,
      total: members.length,
      groups: shown,
      filters: { query: params.get("q") ?? "", status, permission, group },
    });
  },
});

const AGENT_LABELS: Record<string, string> = {
  google: "Google",
  apple: "Apple",
  outlook: "Outlook",
};

export default define.page<typeof handlers>(({ data }) => {
  const { filters } = data;
  const filtered = data.viewers.length < data.total;
  return (
    <>
      <title>Members | Family Calendar Admin</title>
      <AdminShell current="viewers" viewerName={data.viewer.name} calendarUrl="/calendar/">
        <div class="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 class="text-2xl font-semibold tracking-tight">Members</h1>
            <p class="mt-1 text-ink-2">
              Everyone with their own access to the calendar. Choose one to change something.
            </p>
          </div>
          <a href="/admin/viewers/new" class="btn btn-primary">New member</a>
        </div>

        <details class="card mt-6" open={filtered}>
          <summary class="cursor-pointer px-4 py-2.5 font-medium">
            Search and filter
          </summary>
          <form method="get" class="grid gap-3 px-4 pb-4 sm:grid-cols-2 xl:grid-cols-4">
            <label class="grid gap-1.5">
              <span class="kicker">Search</span>
              <input name="q" value={filters.query} placeholder="Name or email" class="input" />
            </label>
            <label class="grid gap-1.5">
              <span class="kicker">Access</span>
              <select name="status" class="input">
                <option value="all" selected={filters.status === "all"}>All</option>
                <option value="active" selected={filters.status === "active"}>Has access</option>
                <option value="expired" selected={filters.status === "expired"}>No access</option>
              </select>
            </label>
            <label class="grid gap-1.5">
              <span class="kicker">Role</span>
              <select name="permission" class="input">
                <option value="all" selected={filters.permission === "all"}>All</option>
                <option value="admin" selected={filters.permission === "admin"}>
                  Administrator
                </option>
                <option value="view" selected={filters.permission === "view"}>Member</option>
              </select>
            </label>
            <label class="grid gap-1.5">
              <span class="kicker">Follows</span>
              <select name="group" class="input">
                <option value="all" selected={filters.group === "all"}>Anything</option>
                <option value="none" selected={filters.group === "none"}>Nothing</option>
                {data.groups.map((item) => (
                  <option value={item.key} selected={filters.group === item.key}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <div class="flex gap-2 sm:col-span-full">
              <button type="submit" class="btn btn-primary">Filter</button>
              <a href="/admin/viewers/" class="btn btn-ghost">Clear</a>
            </div>
          </form>
        </details>

        <ul class="mt-6 grid gap-3">
          {data.viewers.map((item) => (
            <li key={item.id}>
              <a
                href={`/admin/viewers/${encodeURIComponent(item.id)}`}
                class="card block p-4 hover:border-ink-3"
              >
                <span class="flex flex-wrap items-center gap-2">
                  <span class="font-semibold">{item.name}</span>
                  {item.isAdmin && <span class="badge bg-gold-soft text-gold">Administrator</span>}
                  {!item.isActive && <span class="badge bg-inset text-ink-2">No access</span>}
                </span>
                <span class="mt-1 block break-words text-ink-2">
                  {item.email || "No email address"}
                </span>
                <span class="mt-1 block text-sm text-ink-3">
                  Follows {[
                    ...(item.followsAll ? ["the whole family"] : []),
                    ...item.groups
                      .filter((group) => !item.followsAll || isPersonalGroup(group))
                      .map((group) => group.label),
                  ].join(", ") || "nothing"}
                </span>
                <span class="block text-sm text-ink-3">
                  {item.lastSync
                    ? `Calendar app: ${
                      AGENT_LABELS[item.lastSync.agent] ?? item.lastSync.agent
                    }, updated ${relativeTime(item.lastSync.lastFetchAt, new Date(), "en-GB")}`
                    : "No calendar app"}
                  {item.createdAt &&
                    ` · Member since ${new Date(item.createdAt).toLocaleDateString("en-GB")}`}
                </span>
              </a>
            </li>
          ))}
        </ul>
        {!data.viewers.length && (
          <p class="px-4 py-8 text-center text-ink-3">No members match this.</p>
        )}
      </AdminShell>
    </>
  );
});
