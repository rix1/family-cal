import { AdminShell } from "@/components/AdminShell.tsx";
import { ConfirmPopover } from "@/components/ConfirmPopover.tsx";
import { adminDenied, adminViewer } from "@/lib/admin_auth.ts";
import { othersPrivateKeys } from "@/lib/access.ts";
import { branchesOf } from "@/lib/branches.ts";
import { getStore } from "@/lib/db.ts";
import { addEvent, deleteEvent, eventKindLabels } from "@/lib/family_events.ts";
import { undoChange } from "@/lib/history.ts";
import { EVENT_KINDS } from "@/lib/model.ts";
import { ValidationError } from "@/lib/people.ts";
import { MentionTextarea } from "@/islands/MentionTextarea.tsx";
import { Toast } from "@/islands/Toast.tsx";
import { define } from "@/utils.ts";
import { HttpError, page } from "fresh";

export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await adminViewer(ctx.req, store);
    if (!viewer) return adminDenied();
    const [events, people, groups] = await Promise.all([
      store.listEvents(),
      store.listPeople(),
      store.listGroups(),
    ]);
    const hidden = othersPrivateKeys(viewer, groups);
    return page({
      viewer,
      // Events only go in branches; members' own lists are not an admin's to see.
      groups: branchesOf(groups),
      mentionPeople: people
        .filter((person) => !hidden.has(person.affiliation))
        .map((person) => ({ id: person.id, name: person.name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      events: events.sort((a, b) => a.date.slice(-5).localeCompare(b.date.slice(-5))),
      saved: ctx.url.searchParams.get("saved") === "1",
      // The event just deleted, and the change that brings it back.
      deleted: ctx.url.searchParams.get("deleted"),
      change: ctx.url.searchParams.get("change"),
      restored: ctx.url.searchParams.get("restored") === "1",
    });
  },
  async POST(ctx) {
    const store = await getStore();
    const viewer = await adminViewer(ctx.req, store);
    if (!viewer) return adminDenied();
    const form = await ctx.req.formData();

    if (form.get("action") === "delete") {
      const id = String(form.get("id") ?? "");
      let change: number;
      try {
        ({ change } = await deleteEvent(store, id, viewer, { anyBranch: true }));
      } catch (error) {
        if (error instanceof ValidationError) throw new HttpError(404, "Event was not found.");
        throw error;
      }
      return new Response(null, {
        status: 303,
        headers: {
          location: `/admin/events/?deleted=${encodeURIComponent(id)}&change=${change}`,
        },
      });
    }

    if (form.get("action") === "restore") {
      const id = String(form.get("id") ?? "");
      const number = Number(form.get("change"));
      try {
        await undoChange(store, { kind: "event", id, number }, viewer, { anyBranch: true });
      } catch (error) {
        if (!(error instanceof ValidationError)) throw error;
        throw new HttpError(404, "The event can't be brought back; it was changed since.");
      }
      return new Response(null, {
        status: 303,
        headers: { location: "/admin/events/?restored=1" },
      });
    }

    try {
      await addEvent(
        store,
        {
          kind: String(form.get("kind") ?? ""),
          title: String(form.get("title") ?? ""),
          date: String(form.get("date") ?? "").trim(),
          groups: form.getAll("groups").map(String),
          notes: String(form.get("notes") ?? ""),
        },
        viewer,
        { anyBranch: true },
      );
    } catch (error) {
      if (error instanceof ValidationError) throw new HttpError(400, error.message);
      throw error;
    }
    return new Response(null, {
      status: 303,
      headers: { location: "/admin/events/?saved=1" },
    });
  },
});

export default define.page<typeof handlers>(({ data }) => {
  const groupLabel = (key: string) => data.groups.find((group) => group.key === key)?.label ?? key;
  return (
    <>
      <title>Events | Family Calendar Admin</title>
      <AdminShell
        current="events"
        viewerName={data.viewer.name}
        calendarUrl="/calendar/"
      >
        <div class="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 class="text-2xl font-semibold tracking-tight">Events</h1>
            <p class="mt-1 max-w-2xl text-ink-2">
              Weddings, baptisms, and other dates beyond birthdays. Every event repeats yearly; the
              branches decide who sees it.
            </p>
          </div>
          <details data-popover class="relative">
            <summary class="btn btn-primary cursor-pointer list-none [&::-webkit-details-marker]:hidden">
              Add event
            </summary>
            <form
              method="post"
              class="card absolute right-0 z-30 mt-2 grid w-[min(24rem,calc(100vw-2rem))] gap-4 p-4 shadow-pop"
            >
              <label class="grid gap-1.5 font-medium">
                Kind
                <select name="kind" class="input">
                  {EVENT_KINDS.map((kind) => (
                    <option key={kind} value={kind}>{eventKindLabels[kind]}</option>
                  ))}
                </select>
              </label>
              <label class="grid gap-1.5 font-medium">
                Title
                <input
                  name="title"
                  required
                  placeholder="Bryllupsdag"
                  class="input"
                />
              </label>
              <label class="grid gap-1.5 font-medium">
                Date
                <input
                  name="date"
                  required
                  placeholder="1992-06-27"
                  class="input tabular-nums"
                />
                <span class="text-sm font-normal text-ink-3">
                  The event repeats every year.
                </span>
              </label>
              <fieldset>
                <legend class="font-medium">Branches</legend>
                <p class="mt-1 text-sm text-ink-3">
                  Who sees this event. Pick one or several.
                </p>
                <div class="mt-2 grid gap-2 sm:grid-cols-2">
                  {data.groups.map((group) => (
                    <label class="flex min-h-11 items-center gap-2">
                      <input
                        type="checkbox"
                        name="groups"
                        value={group.key}
                        class="size-5 shrink-0 accent-accent"
                      />
                      <span>{group.label}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <div class="grid gap-1.5 font-medium">
                Notes (optional)
                <MentionTextarea
                  name="notes"
                  people={data.mentionPeople}
                  rows={2}
                  placeholder="@halvor og @solveig giftet seg på Hamar!"
                />
              </div>
              <button type="submit" class="btn btn-primary">
                Add event
              </button>
            </form>
          </details>
        </div>

        {data.saved && <Toast message="Event added." />}
        {data.restored && <Toast message="Event brought back." />}
        {data.deleted && (
          <form
            method="post"
            role="status"
            class="mt-6 flex flex-wrap items-center gap-3 rounded-lg bg-accent-soft px-4 py-2.5 font-medium text-accent-2"
          >
            Event deleted.
            <input type="hidden" name="action" value="restore" />
            <input type="hidden" name="id" value={data.deleted} />
            <input type="hidden" name="change" value={data.change ?? ""} />
            <button type="submit" class="btn btn-ghost btn-sm">Undo</button>
          </form>
        )}

        <div class="card mt-8 overflow-x-auto">
          <table class="data-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Event</th>
                <th>Kind</th>
                <th>Branches</th>
                <th>Notes</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {data.events.map((event) => (
                <tr>
                  <td class="whitespace-nowrap font-mono text-sm text-ink-2">{event.date}</td>
                  <td class="font-medium">{event.title}</td>
                  <td>
                    <span class="badge bg-inset text-ink-2">
                      {eventKindLabels[event.kind]}
                    </span>
                  </td>
                  <td class="text-ink-2">
                    {event.groups.map(groupLabel).join(", ")}
                  </td>
                  <td class="text-ink-2">{event.notes}</td>
                  <td class="text-right">
                    <ConfirmPopover
                      id={`confirm-del-${event.id}`}
                      triggerClass="btn btn-danger btn-sm"
                      trigger="Delete"
                      message="Delete this family event? It stops appearing on the calendar and in newsletters."
                      confirmLabel="Delete event"
                    >
                      <input type="hidden" name="action" value="delete" />
                      <input type="hidden" name="id" value={event.id} />
                    </ConfirmPopover>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!data.events.length && (
            <p class="px-4 py-8 text-center text-sm text-ink-3">
              No events yet. Add a wedding or baptism to get started.
            </p>
          )}
        </div>
      </AdminShell>
    </>
  );
});
