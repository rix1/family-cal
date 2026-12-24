import { AdminShell } from "@/components/AdminShell.tsx";
import { othersPrivateKeys } from "@/lib/access.ts";
import { adminDenied, adminViewer } from "@/lib/admin_auth.ts";
import { AUDIT_LOOKBACK, isAccessEntry } from "@/lib/audit.ts";
import { getStore } from "@/lib/db.ts";
import { define } from "@/utils.ts";
import { page } from "fresh";

export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await adminViewer(ctx.req, store);
    if (!viewer) return adminDenied();
    // ?show=access narrows to sign-ins, sign-outs, passkeys and links. It reads
    // further back, since those are a minority among the content edits.
    const accessOnly = ctx.url.searchParams.get("show") === "access";
    const audit = accessOnly
      ? (await store.listAudit(AUDIT_LOOKBACK)).filter(isAccessEntry).slice(0, 200)
      : await store.listAudit(200);
    // What happened inside someone's own list is on record, but not whom it was about.
    const hidden = othersPrivateKeys(viewer, await store.listGroups());
    return page({
      viewer,
      audit: audit.map((entry) =>
        entry.groups?.length && entry.groups.every((key) => hidden.has(key))
          ? { ...entry, targetId: undefined, detail: "In their own list" }
          : entry
      ),
      accessOnly,
    });
  },
});

export default define.page<typeof handlers>(({ data }) => (
  <>
    <title>Audit | Family Calendar Admin</title>
    <AdminShell
      current="audit"
      viewerName={data.viewer.name}
      calendarUrl="/calendar/"
    >
      <h1 class="text-2xl font-semibold tracking-tight">Audit</h1>
      <p class="mt-1 text-ink-2">Most recent first.</p>
      <nav class="mt-6 flex gap-2" aria-label="Filter">
        <a
          href="/admin/audit/"
          class={`btn btn-sm ${data.accessOnly ? "btn-ghost" : "btn-primary"}`}
          aria-current={data.accessOnly ? undefined : "page"}
        >
          Everything
        </a>
        <a
          href="/admin/audit/?show=access"
          class={`btn btn-sm ${data.accessOnly ? "btn-primary" : "btn-ghost"}`}
          aria-current={data.accessOnly ? "page" : undefined}
        >
          Sign-ins and access
        </a>
      </nav>
      <div class="card mt-4 overflow-x-auto">
        <table class="data-table">
          <thead>
            <tr>
              <th>When</th>
              <th>Actor</th>
              <th>Action</th>
              <th>Target</th>
            </tr>
          </thead>
          <tbody>
            {data.audit.map((entry) => (
              <tr>
                <td class="whitespace-nowrap font-mono text-sm text-ink-2">{entry.at}</td>
                <td class="font-medium">{entry.actor}</td>
                <td>
                  <span class="badge bg-inset text-ink-2">{entry.action}</span>
                </td>
                <td class="text-ink-2">{entry.detail ?? entry.targetId ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </AdminShell>
  </>
));
