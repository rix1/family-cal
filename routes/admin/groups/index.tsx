import { AdminNotice } from "@/components/AdminNotice.tsx";
import { AdminShell } from "@/components/AdminShell.tsx";
import { visibleGroups } from "@/lib/access.ts";
import { adminDenied, adminViewer } from "@/lib/admin_auth.ts";
import { branchesOf, branchUse, counted } from "@/lib/branches.ts";
import { getStore } from "@/lib/db.ts";
import { groupBadgeClass } from "@/lib/group_colors.ts";
import { isPersonalGroup } from "@/lib/model.ts";
import { define } from "@/utils.ts";
import { page } from "fresh";

/** What the page says after an action, by the `done` in its address. */
const DONE: Record<string, string> = {
  created: "The branch is added.",
  saved: "Saved.",
  merged: "The branches are merged.",
  deleted: "The branch is deleted.",
};

export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await adminViewer(ctx.req, store);
    if (!viewer) return adminDenied();
    const [groups, people, events, viewers] = await Promise.all([
      store.listGroups(),
      store.listPeople(),
      store.listEvents(),
      store.listViewers(),
    ]);
    const names = new Map(viewers.map((member) => [member.id, member.name]));
    return page({
      viewer,
      branches: branchesOf(groups).map((branch) => ({
        ...branch,
        use: branchUse(branch.key, { people, events, viewers }),
      })),
      followAll: viewers.filter((member) => member.follow === "all").length,
      // Lists members have kept to themselves are not an admin's to know about.
      lists: visibleGroups(groups).filter(isPersonalGroup).map((list) => ({
        label: list.label,
        owner: names.get(list.ownerId ?? "") ?? "",
      })),
      done: DONE[ctx.url.searchParams.get("done") ?? ""] ?? null,
    });
  },
});

export default define.page<typeof handlers>(({ data }) => (
  <>
    <title>Branches | Family Calendar Admin</title>
    <AdminShell current="groups" viewerName={data.viewer.name} calendarUrl="/calendar/">
      <div class="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 class="text-2xl font-semibold tracking-tight">Branches</h1>
          <p class="mt-1 text-ink-2">
            The sides of the family. Each person is in one, and members choose which to follow.
            Choose one to change it.
          </p>
        </div>
        <a href="/admin/groups/new" class="btn btn-primary">New branch</a>
      </div>

      {data.done && <AdminNotice>{data.done}</AdminNotice>}

      <ul class="mt-6 grid gap-3">
        {data.branches.map((branch) => (
          <li key={branch.key}>
            <a
              href={`/admin/groups/edit?branch=${encodeURIComponent(branch.key)}`}
              class="card block p-4 hover:border-ink-3"
            >
              <span class={`badge ${groupBadgeClass(branch.color)}`}>{branch.label}</span>
              {branch.closing && (
                <span class="ml-2 font-medium text-danger">
                  {branch.closing.into === null ? "Not deleted yet" : "Not merged yet"}
                </span>
              )}
              {branch.description && <span class="mt-2 block text-ink-2">{branch.description}
              </span>}
              <span class="mt-2 block text-sm text-ink-3">
                {counted(branch.use.people, "person", "people")},{" "}
                {counted(branch.use.events, "event")}, followed by{" "}
                {counted(branch.use.followers + data.followAll, "member")}
              </span>
            </a>
          </li>
        ))}
      </ul>

      {data.lists.length > 0 && (
        <section class="mt-10">
          <h2 class="text-lg font-semibold tracking-tight">Shared lists</h2>
          <p class="mt-1 text-ink-2">
            Members' own lists that they have chosen to share. Only the owner can change them.
          </p>
          <ul class="card mt-3 divide-y divide-line">
            {data.lists.map((list) => (
              <li class="flex flex-wrap justify-between gap-x-4 px-4 py-3">
                <span class="font-medium">{list.label}</span>
                <span class="text-ink-2">{list.owner || "No owner"}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </AdminShell>
  </>
));
