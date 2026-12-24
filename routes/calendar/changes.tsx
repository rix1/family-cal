import { AppHeader } from "@/components/AppHeader.tsx";
import { plainNotes } from "@/components/calendar/text.tsx";
import { formatPersonDate } from "@/lib/calendar/dates.ts";
import { namesOf } from "@/lib/calendar/people.ts";
import { getStore } from "@/lib/db.ts";
import { type ChangeView, recentChanges, undoChange } from "@/lib/history.ts";
import { dateLocale, t } from "@/lib/i18n.ts";
import type { RecordKind } from "@/lib/model.ts";
import { readablePhone } from "@/lib/phone.ts";
import { ValidationError } from "@/lib/validation.ts";
import { calendarViewData, type ViewGroup, type ViewPerson } from "@/lib/view_data.ts";
import { sessionViewer, signInFirst } from "@/lib/viewer_auth.ts";
import { define } from "@/utils.ts";
import { page } from "fresh";

/** ?person=ID or ?event=ID narrows the page to one of them. */
function changesOf(url: URL): { kind: RecordKind; id: string } | undefined {
  for (const kind of ["person", "event"] as const) {
    const id = url.searchParams.get(kind);
    if (id) return { kind, id };
  }
}

/** Why an undo was refused, by the name it has in the address it returns to. */
const REFUSED = new Map([
  ["branch", "changes.error.branch"],
  ["newer", "changes.error.newer"],
  ["notFound", "changes.error.notFound"],
]);

export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await sessionViewer(ctx.req, store);
    if (!viewer) return signInFirst(ctx);
    const of = changesOf(ctx.url);
    const { groups, people } = await calendarViewData(store, viewer);
    const result = ctx.url.searchParams.get("undo") ?? "";
    // Those an undo left as they are; only people this viewer sees get a name.
    const names = namesOf(ctx.url.searchParams.getAll("kept"), people);
    const refused = REFUSED.get(result);
    const undone = names ? t("changes.undonePartly", { names }) : t("changes.undone");
    return page({
      changes: await recentChanges(store, viewer, { of }),
      groups,
      people,
      narrowed: of !== undefined,
      result: refused ? t(refused) : result === "done" ? undone : "",
      undone: result === "done",
      viewerName: viewer.name,
      adminUrl: viewer.isAdmin ? "/admin/" : undefined,
    });
  },
  async POST(ctx) {
    const store = await getStore();
    const viewer = await sessionViewer(ctx.req, store);
    if (!viewer) return signInFirst(ctx);
    const form = await ctx.req.formData();
    const kind = form.get("kind") === "event" ? "event" as const : "person" as const;
    const id = String(form.get("id") ?? "");
    const number = Number(form.get("change"));
    let result = "done";
    let kept: string[] = [];
    try {
      const { missed } = await undoChange(store, { kind, id, number }, viewer);
      kept = missed;
    } catch (error) {
      if (!(error instanceof ValidationError)) throw error;
      // Pressing twice on a slow connection: the first one did it.
      const [latest] = (await store.listChanges({ kind, id })).slice(-1);
      const done = latest?.undoes === number && latest.actorId === viewer.id;
      result = done ? "done" : [...REFUSED].find(([, key]) => key === error.key)?.[0] ?? "notFound";
    }
    const query = new URLSearchParams(ctx.url.search);
    query.set("undo", result);
    query.delete("kept");
    for (const id of kept) query.append("kept", id);
    return new Response(null, {
      status: 303,
      headers: { location: `/calendar/changes?${query}` },
    });
  },
});

function sentence({ type, isUndo, actor, name }: ChangeView): string {
  return t(`changes.${isUndo ? "undo" : "did"}.${type}`, { actor, name });
}

function when(at: string): string {
  return new Intl.DateTimeFormat(dateLocale(), {
    timeZone: "Europe/Oslo",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(at));
}

interface Names {
  groups: Record<string, ViewGroup>;
  personLookup: Map<string, ViewPerson>;
}

/** A stored value in words. Undefined for one this page has no words for. */
function inWords(field: string, value: unknown, { groups, personLookup }: Names) {
  if (field === "photo") return undefined;
  if (value === null || value === "") return t("changes.empty");
  if (field === "groups" && Array.isArray(value)) {
    return value.map((key) => groups[key]?.label ?? t("common.unknown")).join(", ");
  }
  if ((field === "parents" || field === "partners") && Array.isArray(value)) {
    return value.map((id) => personLookup.get(id.toLowerCase())?.name ?? t("common.unknown"))
      .join(", ");
  }
  if (typeof value !== "string") return undefined;
  switch (field) {
    case "born":
    case "died":
    case "date":
      return formatPersonDate(value);
    case "affiliation":
      return groups[value]?.label ?? t("common.unknown");
    case "phone":
      return readablePhone(value);
    case "kind":
      return t(`eventKind.${value}`);
    default:
      return plainNotes(value, personLookup);
  }
}

/**
 * One changed field, before and after. A field gets its name, and its values
 * shown, by having a `changes.field.…` text; without one it is still mentioned.
 */
function FieldChange({ field, before, after, names }: ChangeView["fields"][number] & {
  names: Names;
}) {
  const key = field === "photo" && !after ? "changes.photoRemoved" : `changes.field.${field}`;
  const label = t(key);
  if (label === key) return <li>{t("changes.field.other")}</li>;
  const [from, to] = [before, after].map((value) => inWords(field, value, names));
  return (
    <li>
      <span class="font-medium text-ink">{label}</span>
      {from !== undefined && to !== undefined && (
        <span class="block break-words">
          {t("changes.before")}: {from}
          <br />
          {t("changes.after")}: {to}
        </span>
      )}
    </li>
  );
}

export default define.page<typeof handlers>(({ data }) => {
  const names = {
    groups: data.groups,
    personLookup: new Map(data.people.map((person) => [person.id.toLowerCase(), person])),
  };
  return (
    <>
      <title>{t("changes.title")}</title>
      <AppHeader
        title={t("changes.title")}
        viewerName={data.viewerName}
        adminUrl={data.adminUrl}
        logoutUrl="/logout"
      />
      <main class="mx-auto max-w-2xl px-4 pb-20 pt-8">
        <h1 class="text-2xl font-semibold tracking-tight">{t("changes.title")}</h1>
        <p class="mt-2 leading-relaxed text-ink-2">{t("changes.intro")}</p>
        {data.narrowed && (
          <a href="/calendar/changes" class="btn btn-ghost mt-4">{t("changes.showAll")}</a>
        )}
        {data.result && (
          <p
            role="status"
            class={`mt-5 rounded-lg px-4 py-3 font-medium ${
              data.undone ? "bg-accent-soft text-accent-2" : "bg-danger-soft text-danger"
            }`}
          >
            {data.result}
          </p>
        )}
        {data.changes.length === 0 && <p class="mt-8 text-ink-2">{t("changes.none")}</p>}
        <ol class="mt-6 grid gap-3">
          {data.changes.map((change) => (
            <li key={`${change.kind}-${change.id}-${change.change}`} class="card p-4">
              <p class="font-semibold leading-snug">{sentence(change)}</p>
              <time dateTime={change.at} class="mt-0.5 block text-sm text-ink-3">
                {when(change.at)}
              </time>
              {change.fields.length > 0 && (
                <ul class="mt-3 grid gap-2 leading-relaxed text-ink-2">
                  {change.fields.map((field) => (
                    <FieldChange key={field.field} {...field} names={names} />
                  ))}
                </ul>
              )}
              {change.also.length > 0 && (
                <ul class="mt-2 leading-relaxed text-ink-2">
                  {change.also.map(({ id, name, type }) => (
                    <li key={id}>{t(`changes.also.${type}`, { name })}</li>
                  ))}
                </ul>
              )}
              {change.canUndo && (
                <form method="post" class="mt-3">
                  <input type="hidden" name="kind" value={change.kind} />
                  <input type="hidden" name="id" value={change.id} />
                  <input type="hidden" name="change" value={change.change} />
                  <button
                    type="submit"
                    class="btn btn-ghost"
                    aria-label={`${t("changes.undo")}: ${sentence(change)}`}
                  >
                    {t("changes.undo")}
                  </button>
                </form>
              )}
            </li>
          ))}
        </ol>
      </main>
    </>
  );
});
