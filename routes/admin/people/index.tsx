import { AdminShell } from "@/components/AdminShell.tsx";
import { ConfirmPopover } from "@/components/ConfirmPopover.tsx";
import { Editor } from "@/islands/Editor.tsx";
import { adminDenied, adminViewer } from "@/lib/admin_auth.ts";
import { othersPrivateKeys } from "@/lib/access.ts";
import { getStore } from "@/lib/db.ts";
import { ownPersonalGroup } from "@/lib/groups.ts";
import { deletedPeople, erasePerson, undoChange } from "@/lib/history.ts";
import { ValidationError, validationMessage } from "@/lib/validation.ts";
import { Toast } from "@/islands/Toast.tsx";
import { visiblePeople } from "@/lib/relations.ts";
import { define } from "@/utils.ts";
import { HttpError, page } from "fresh";

export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await adminViewer(ctx.req, store);
    if (!viewer) return adminDenied();
    const [groups, people] = await Promise.all([store.listGroups(), store.listPeople()]);
    const hidden = othersPrivateKeys(viewer, groups);
    const visible = visiblePeople(people, (person) => !hidden.has(person.affiliation));
    const adders = await store.addedBy(visible.map(({ id }) => id));
    // Relatives who had changed since, so the link to them was not brought back.
    const kept = ctx.url.searchParams.getAll("kept");
    return page({
      groups: groups.filter((group) => !hidden.has(group.key)),
      people: visible,
      addedByMe: [...adders].filter(([, id]) => id === viewer.id).map(([id]) => id),
      ownListKey: ownPersonalGroup(groups, viewer)?.key,
      kept: visible.filter(({ id }) => kept.includes(id)).map(({ name }) => name).join(", "),
      viewer,
      focusPersonId: ctx.url.searchParams.get("person") ?? "",
      deleted: await deletedPeople(store, viewer),
      restored: ctx.url.searchParams.get("done") === "restore",
      erased: ctx.url.searchParams.get("done") === "erase",
    });
  },
  /** For someone already deleted: bring them back, or remove them for good. */
  async POST(ctx) {
    const store = await getStore();
    const viewer = await adminViewer(ctx.req, store);
    if (!viewer) return adminDenied();
    const form = await ctx.req.formData();
    const id = String(form.get("id") ?? "");
    const action = form.get("action");
    const done = new URLSearchParams({ done: String(action) });
    try {
      if (action === "restore") {
        const number = Number(form.get("change"));
        const { missed } = await undoChange(store, { kind: "person", id, number }, viewer, {
          anyBranch: true,
        });
        for (const relative of missed) done.append("kept", relative);
      } else if (action === "erase") {
        await erasePerson(store, id, viewer);
      } else {
        throw new HttpError(400, "Unknown action.");
      }
    } catch (error) {
      if (error instanceof ValidationError) {
        throw new HttpError(
          404,
          error.key
            ? validationMessage(error, "en")
            : "That person is no longer in the list of deleted people.",
        );
      }
      throw error;
    }
    return new Response(null, {
      status: 303,
      headers: { location: `/admin/people/?${done}` },
    });
  },
});

export default define.page<typeof handlers>(({ data }) => (
  <>
    <title>People | Family Calendar Admin</title>
    <AdminShell
      current="people"
      viewerName={data.viewer.name}
      calendarUrl="/calendar/"
    >
      <Editor
        groups={data.groups}
        people={data.people}
        addedByMe={data.addedByMe}
        ownListKey={data.ownListKey}
        calendarUrl="/calendar/"
        saveUrl="/api/people"
        changesUrl="/api/changes"
        focusPersonId={data.focusPersonId}
        embedded
      />
      {data.restored && <Toast message="Brought back." />}
      {data.restored && data.kept && (
        <p role="status" class="mt-6 rounded-lg bg-inset px-4 py-3 font-medium">
          Brought back, but not the link to {data.kept}. Something was changed there since.
        </p>
      )}
      {data.erased && <Toast message="Removed permanently." />}
      {data.deleted.length > 0 && (
        <section class="mt-12">
          <h2 class="text-xl font-semibold tracking-tight">Deleted people</h2>
          <p class="mt-1 max-w-2xl text-ink-2">
            They can be brought back until you remove them permanently, which also removes every
            earlier version and what the audit log says about them.
          </p>
          <ul class="card mt-4 divide-y divide-line">
            {data.deleted.map((person) => (
              <li
                key={person.id}
                class="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              >
                <div>
                  <p class="font-medium">{person.name}</p>
                  <p class="text-sm text-ink-3">
                    Deleted by {person.deletedBy} on {person.deletedAt.slice(0, 10)}
                  </p>
                  {person.erasing && (
                    <p class="text-sm font-medium text-danger">
                      Removing them permanently was not finished. Do it again to finish it.
                    </p>
                  )}
                </div>
                <div class="flex flex-wrap gap-2">
                  {!person.erasing && (
                    <form method="post">
                      <input type="hidden" name="action" value="restore" />
                      <input type="hidden" name="id" value={person.id} />
                      <input type="hidden" name="change" value={person.change} />
                      <button type="submit" class="btn btn-ghost btn-sm">Bring back</button>
                    </form>
                  )}
                  <ConfirmPopover
                    id={`confirm-erase-${person.id}`}
                    triggerClass="btn btn-danger btn-sm"
                    trigger="Remove permanently"
                    message={`Remove ${person.name} permanently, with photos and everything that was changed about them? This can't be undone.`}
                    confirmLabel="Remove permanently"
                  >
                    <input type="hidden" name="action" value="erase" />
                    <input type="hidden" name="id" value={person.id} />
                  </ConfirmPopover>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </AdminShell>
  </>
));
