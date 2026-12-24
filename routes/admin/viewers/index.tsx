import { AdminShell } from "@/components/AdminShell.tsx";
import { ConfirmPopover } from "@/components/ConfirmPopover.tsx";
import { CopyButton } from "@/islands/CopyButton.tsx";
import { Toast } from "@/islands/Toast.tsx";
import { accessibleGroups, visibleGroups } from "@/lib/access.ts";
import { adminDenied, adminViewer } from "@/lib/admin_auth.ts";
import { relativeTime } from "@/lib/dates.ts";
import { getStore } from "@/lib/db.ts";
import { lastSubscriptionFetch } from "@/lib/feed_activity.ts";
import { publicOrigin } from "@/lib/env.ts";
import { createPersonalLink } from "@/lib/login.ts";
import { createMember, followFromKeys, removeAccess } from "@/lib/members.ts";
import { isPersonalGroup, type Viewer, viewerIsActive } from "@/lib/model.ts";
import type { Store } from "@/lib/store.ts";
import { ValidationError } from "@/lib/people.ts";
import { define } from "@/utils.ts";
import { HttpError, page } from "fresh";

/** Everything the page shows; `link` is there only in the answer to the request that made it. */
async function viewersPage(
  store: Store,
  viewer: Viewer,
  params: URLSearchParams,
  link: { name: string; url: string } | null = null,
) {
  const [viewers, groups, feedActivities] = await Promise.all([
    store.listViewers(),
    store.listGroups(),
    store.listFeedActivities(),
  ]);
  const activityByFeedToken = new Map(feedActivities.map((item) => [item.feedToken, item]));
  const query = params.get("q")?.trim().toLocaleLowerCase() ?? "";
  const status = params.get("status") ?? "all";
  const permission = params.get("permission") ?? "all";
  const group = params.get("group") ?? "all";
  const rows = viewers.map((item) => {
    const activity = activityByFeedToken.get(item.feedToken);
    return {
      id: item.id,
      name: item.name,
      email: item.email ?? "",
      createdAt: item.createdAt,
      isAdmin: item.isAdmin,
      isActive: viewerIsActive(item),
      followsAll: item.follow === "all",
      groups: accessibleGroups(item, groups),
      lastSync: activity ? lastSubscriptionFetch(activity) : null,
    };
  }).filter((item) => {
    const matchesQuery = !query ||
      `${item.name} ${item.email}`.toLocaleLowerCase().includes(query);
    const matchesStatus = status === "all" || item.isActive === (status === "active");
    const matchesPermission = permission === "all" || item.isAdmin === (permission === "admin");
    const matchesGroup = group === "all" ||
      (group === "none" ? item.groups.length === 0 : item.groups.some(({ key }) => key === group));
    return matchesQuery && matchesStatus && matchesPermission && matchesGroup;
  }).sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
  const created = viewers.find((item) => item.id === params.get("created"));
  return page({
    viewer,
    viewers: rows,
    groups: visibleGroups(groups),
    filters: { query: params.get("q") ?? "", status, permission, group },
    expired: params.get("expired") === "1",
    created: created && !link ? { id: created.id, name: created.name } : null,
    link,
  });
}

export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await adminViewer(ctx.req, store);
    if (!viewer) return adminDenied();
    return await viewersPage(store, viewer, ctx.url.searchParams);
  },
  async POST(ctx) {
    const store = await getStore();
    const actor = await adminViewer(ctx.req, store);
    if (!actor) return adminDenied();
    const form = await ctx.req.formData();
    const id = String(form.get("viewer") ?? "");

    if (form.get("action") === "expire") {
      if (id === actor.id) throw new HttpError(400, "You cannot expire your own access.");
      if (!await store.getViewer(id)) throw new HttpError(404, "Viewer was not found.");
      await removeAccess(store, id, actor.name);
      return new Response(null, {
        status: 303,
        headers: { location: "/admin/viewers/?expired=1" },
      });
    }

    if (form.get("action") === "link") {
      const viewer = await store.getViewer(id);
      if (!viewer || !viewerIsActive(viewer)) throw new HttpError(404, "Viewer was not found.");
      // Answer with the page itself: the link is shown once and never in an address.
      const url = await createPersonalLink(store, viewer, publicOrigin(ctx.url), actor.name);
      return await viewersPage(store, actor, new URLSearchParams(), { name: viewer.name, url });
    }

    try {
      const groups = visibleGroups(await store.listGroups());
      const viewer = await createMember(store, {
        name: String(form.get("name") ?? ""),
        email: String(form.get("email") ?? ""),
        follow: followFromKeys(form.getAll("groups").map(String), groups),
        isAdmin: form.get("isAdmin") === "on",
      }, actor.name);
      return new Response(null, {
        status: 303,
        headers: { location: `/admin/viewers/?created=${encodeURIComponent(viewer.id)}` },
      });
    } catch (error) {
      if (error instanceof ValidationError) throw new HttpError(400, error.message);
      throw error;
    }
  },
});

const AGENT_LABELS: Record<string, string> = {
  google: "Google",
  apple: "Apple",
  outlook: "Outlook",
};

export default define.page<typeof handlers>(({ data }) => (
  <>
    <title>Viewers | Family Calendar Admin</title>
    <AdminShell
      current="viewers"
      viewerName={data.viewer.name}
      calendarUrl="/calendar/"
    >
      <div class="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 class="text-2xl font-semibold tracking-tight">Viewers</h1>
          <p class="mt-1 text-ink-2">Family members with access, and their permissions.</p>
        </div>
        <details data-popover class="relative">
          <summary class="btn btn-primary cursor-pointer list-none [&::-webkit-details-marker]:hidden">
            New viewer
          </summary>
          <form
            method="post"
            class="card absolute right-0 z-30 mt-2 grid w-[min(24rem,calc(100vw-2rem))] gap-4 p-4 shadow-pop"
          >
            <label class="grid gap-1.5 font-medium">
              Name
              <input
                name="name"
                required
                class="input"
                placeholder="Family member"
              />
            </label>
            <label class="grid gap-1.5 font-medium">
              Email (optional)
              <input
                type="email"
                name="email"
                class="input"
                placeholder="who@example.com"
              />
            </label>
            <fieldset>
              <legend class="font-medium">Calendar groups</legend>
              <p class="mt-1 text-sm text-ink-3">
                With every branch ticked they follow the whole family, new branches included. They
                can change this on their profile.
              </p>
              <div class="mt-2 grid gap-2 sm:grid-cols-2">
                {data.groups.map((group) => (
                  <label class="flex min-h-11 items-center gap-2">
                    <input
                      type="checkbox"
                      name="groups"
                      value={group.key}
                      checked={!isPersonalGroup(group)}
                      class="size-5 shrink-0 accent-accent"
                    />
                    <span>{group.label}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <label class="flex min-h-11 items-center gap-2 font-medium">
              <input type="checkbox" name="isAdmin" class="size-5 shrink-0 accent-accent" />
              Administrator — manage members, invites and the newsletter
            </label>
            <button type="submit" class="btn btn-primary">
              Add viewer
            </button>
          </form>
        </details>
      </div>

      {data.created && (
        <section class="mt-8 rounded-xl border border-accent/40 bg-accent-soft p-5">
          <h2 class="text-lg font-semibold">Added {data.created.name}</h2>
          <p class="mt-1 text-ink-2">
            Make them a personal link to sign in with, and send it to them privately.
          </p>
          <form method="post" action="/admin/viewers/" class="mt-4">
            <input type="hidden" name="action" value="link" />
            <input type="hidden" name="viewer" value={data.created.id} />
            <button type="submit" class="btn btn-primary">Make personal link</button>
          </form>
        </section>
      )}

      {data.link && (
        <section class="mt-8 rounded-xl border border-accent/40 bg-accent-soft p-5">
          <h2 class="text-lg font-semibold">Personal link for {data.link.name}</h2>
          <p class="mt-1 text-ink-2">
            Copy it now: it is only shown here once. It works on all their devices until you make a
            new one or they sign out everywhere. Whoever has it can sign in as them.
          </p>
          <div class="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center">
            <code class="min-w-0 flex-1 truncate font-mono">{data.link.url}</code>
            <CopyButton value={data.link.url} label="Copy personal link" />
          </div>
        </section>
      )}

      {data.expired && <Toast message="Access expired." />}

      <form
        method="get"
        class="card mt-8 grid gap-3 p-4 sm:grid-cols-2 xl:grid-cols-[minmax(14rem,1fr)_auto_auto_auto_auto]"
      >
        <label class="grid gap-1.5">
          <span class="kicker">Search</span>
          <input
            name="q"
            value={data.filters.query}
            placeholder="Name or email"
            class="input"
          />
        </label>
        <label class="grid gap-1.5">
          <span class="kicker">Status</span>
          <select name="status" class="input">
            <option value="all" selected={data.filters.status === "all"}>All</option>
            <option value="active" selected={data.filters.status === "active"}>Active</option>
            <option value="expired" selected={data.filters.status === "expired"}>Expired</option>
          </select>
        </label>
        <label class="grid gap-1.5">
          <span class="kicker">Permission</span>
          <select name="permission" class="input">
            <option value="all" selected={data.filters.permission === "all"}>All</option>
            <option value="admin" selected={data.filters.permission === "admin"}>Admin</option>
            <option value="view" selected={data.filters.permission === "view"}>Member</option>
          </select>
        </label>
        <label class="grid gap-1.5">
          <span class="kicker">Group</span>
          <select name="group" class="input">
            <option value="all" selected={data.filters.group === "all"}>All</option>
            <option value="none" selected={data.filters.group === "none"}>
              Follows nothing
            </option>
            {data.groups.map((item) => (
              <option value={item.key} selected={data.filters.group === item.key}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <div class="flex items-end gap-2">
          <button type="submit" class="btn btn-primary">
            Filter
          </button>
          <a href="/admin/viewers/" class="btn btn-ghost">
            Clear
          </a>
        </div>
      </form>

      <div class="card mt-8 overflow-x-auto">
        <table class="data-table">
          <thead>
            <tr>
              <th>Viewer</th>
              <th>Groups</th>
              <th>Permission</th>
              <th>Created</th>
              <th>Last sync</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {data.viewers.map((item) => (
              <tr>
                <td>
                  <span class="block font-medium">{item.name}</span>
                  <span class="block text-sm text-ink-3">{item.email || "—"}</span>
                </td>
                <td class="text-ink-2">
                  {[
                    ...(item.followsAll ? ["The whole family"] : []),
                    ...item.groups
                      .filter((group) => !item.followsAll || isPersonalGroup(group))
                      .map((group) => group.label),
                  ].join(", ") || "—"}
                </td>
                <td>
                  {item.isAdmin
                    ? <span class="badge bg-gold-soft text-gold">Admin</span>
                    : <span class="badge bg-inset text-ink-2">Member</span>}
                </td>
                <td class="tabular-nums text-ink-2">
                  {item.createdAt ? new Date(item.createdAt).toLocaleDateString() : "—"}
                </td>
                <td class="text-ink-2">
                  {item.lastSync
                    ? `${AGENT_LABELS[item.lastSync.agent] ?? item.lastSync.agent} · ${
                      relativeTime(item.lastSync.lastFetchAt, new Date(), "en-GB")
                    }`
                    : "—"}
                </td>
                <td>
                  {item.isActive
                    ? <span class="badge bg-accent-soft text-accent-2">Active</span>
                    : <span class="badge bg-inset text-ink-3">Expired</span>}
                </td>
                <td>
                  <div class="flex items-center justify-end gap-2">
                    {item.isActive && (
                      <ConfirmPopover
                        id={`confirm-link-${item.id}`}
                        triggerClass="btn btn-ghost btn-sm"
                        trigger="New link"
                        message={`Make a new personal link for ${item.name}? An earlier one stops working. Devices already signed in stay signed in.`}
                        confirmLabel="Make link"
                      >
                        <input type="hidden" name="action" value="link" />
                        <input type="hidden" name="viewer" value={item.id} />
                      </ConfirmPopover>
                    )}
                    {item.isActive && item.id !== data.viewer.id && (
                      <ConfirmPopover
                        id={`confirm-expire-${item.id}`}
                        triggerClass="btn btn-danger btn-sm"
                        trigger="Expire"
                        message={`Expire ${item.name}'s access? They are signed out everywhere, and their links and calendar subscription stop working.`}
                        confirmLabel="Expire access"
                      >
                        <input type="hidden" name="action" value="expire" />
                        <input type="hidden" name="viewer" value={item.id} />
                      </ConfirmPopover>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!data.viewers.length && (
          <p class="px-4 py-8 text-center text-sm text-ink-3">
            No viewers match these filters.
          </p>
        )}
      </div>
    </AdminShell>
  </>
));
