import { AdminShell } from "@/components/AdminShell.tsx";
import { ConfirmPopover } from "@/components/ConfirmPopover.tsx";
import { FeatureStageNote } from "@/components/FeatureStageNote.tsx";
import { Toast } from "@/islands/Toast.tsx";
import { adminDenied, adminViewer } from "@/lib/admin_auth.ts";
import { accessibleKeys } from "@/lib/access.ts";
import { getStore } from "@/lib/db.ts";
import { flagStage } from "@/lib/flags.ts";
import { mailAddress } from "@/lib/members.ts";
import {
  activeSubscribers,
  addMonths,
  clearNewsletterPreference,
  generateDraftsForMonth,
  missingSegments,
  monthKey,
  type MonthRef,
  osloToday,
  parseMonthKey,
  segmentKey,
  subscriberSegments,
} from "@/lib/newsletter.ts";
import { deleteDraft } from "@/lib/newsletter_send.ts";
import { ValidationError } from "@/lib/people.ts";
import { define } from "@/utils.ts";
import { HttpError, page } from "fresh";

function monthIndex(ref: MonthRef): number {
  return ref.year * 12 + ref.month - 1;
}

function currentOsloMonth(): MonthRef {
  const today = osloToday();
  return { year: today.year, month: today.month };
}

export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await adminViewer(ctx.req, store);
    if (!viewer) return adminDenied();
    const [viewers, groups, drafts, stage] = await Promise.all([
      store.listViewers(),
      store.listGroups(),
      store.listNewsletterDrafts(),
      flagStage(store, "newsletter"),
    ]);
    const subscribers = activeSubscribers(viewers, stage)
      .sort((a, b) => a.name.localeCompare(b.name));
    const current = currentOsloMonth();
    return page({
      viewer,
      stage,
      waiting: activeSubscribers(viewers, "everyone").length - subscribers.length,
      subscribers: subscribers.map((subscriber) => ({
        id: subscriber.id,
        name: subscriber.name,
        email: mailAddress(subscriber)!,
        segment: segmentKey([...accessibleKeys(subscriber, groups)]),
      })),
      segments: subscriberSegments(viewers, stage, groups).map((segment) => ({
        key: segment.key,
        subscriberCount: segment.subscribers.length,
      })),
      drafts: drafts.sort((a, b) =>
        b.month.localeCompare(a.month) || a.segment.localeCompare(b.segment)
      ),
      missing: (await missingSegments(store, current)).map((segment) => segment.key),
      currentMonth: monthKey(current),
      monthMin: monthKey(current),
      monthMax: monthKey(addMonths(current, 12)),
      generated: ctx.url.searchParams.get("generated"),
      deleted: ctx.url.searchParams.get("deleted") === "1",
      unsubscribed: ctx.url.searchParams.get("unsubscribed") === "1",
    });
  },
  async POST(ctx) {
    const store = await getStore();
    const viewer = await adminViewer(ctx.req, store);
    if (!viewer) return adminDenied();
    const form = await ctx.req.formData();
    const action = String(form.get("action") ?? "");

    if (action === "generate") {
      const month = parseMonthKey(String(form.get("month") ?? ""));
      if (!month) throw new HttpError(400, "Pick a month to generate drafts for.");
      const current = currentOsloMonth();
      const offset = monthIndex(month) - monthIndex(current);
      if (offset < 0 || offset > 12) {
        throw new HttpError(400, "Drafts can cover the current month through twelve months ahead.");
      }
      const created = await generateDraftsForMonth(store, month, viewer.name);
      return new Response(null, {
        status: 303,
        headers: { location: `/admin/newsletters/?generated=${created.length}` },
      });
    }

    if (action === "delete") {
      const id = String(form.get("id") ?? "");
      try {
        await deleteDraft(store, id, viewer.name);
      } catch (error) {
        if (error instanceof ValidationError) throw new HttpError(400, error.message);
        throw error;
      }
      return new Response(null, {
        status: 303,
        headers: { location: "/admin/newsletters/?deleted=1" },
      });
    }

    if (action === "unsubscribe") {
      const subscriber = await store.getViewer(String(form.get("viewer") ?? ""));
      if (!subscriber) throw new HttpError(400, "Subscriber not found.");
      await clearNewsletterPreference(store, subscriber, viewer.name);
      return new Response(null, {
        status: 303,
        headers: { location: "/admin/newsletters/?unsubscribed=1" },
      });
    }

    throw new HttpError(400, "Unknown newsletter action.");
  },
});

export default define.page<typeof handlers>(({ data }) => (
  <>
    <title>Newsletters | Family Calendar Admin</title>
    <AdminShell
      current="newsletters"
      viewerName={data.viewer.name}
      calendarUrl="/calendar/"
    >
      <div class="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 class="text-2xl font-semibold tracking-tight">Newsletters</h1>
          <p class="mt-1 max-w-2xl text-ink-2">
            Monthly birthday emails in Norwegian. Drafts are prepared here per audience segment;
            review each one, then send it via Resend — every recipient gets their own copy.
          </p>
        </div>
        {data.segments.length
          ? (
            <details data-popover class="relative">
              <summary class="btn btn-primary cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                Generate drafts
              </summary>
              <form
                method="post"
                class="card absolute right-0 z-30 mt-2 grid w-[min(20rem,calc(100vw-2rem))] gap-4 p-4 shadow-pop"
              >
                <input type="hidden" name="action" value="generate" />
                <label class="grid gap-1.5 font-medium">
                  Month
                  <input
                    type="month"
                    name="month"
                    required
                    min={data.monthMin}
                    max={data.monthMax}
                    value={data.monthMin}
                    class="input"
                  />
                  <span class="text-sm font-normal text-ink-3">
                    One draft per subscriber segment with birthdays. Running this again for a month
                    that already has drafts adds more — delete unwanted ones instead.
                  </span>
                </label>
                <button type="submit" class="btn btn-primary">
                  Generate
                </button>
              </form>
            </details>
          )
          : (
            <div class="grid justify-items-start gap-1.5">
              <button type="button" disabled class="btn btn-primary">
                Generate drafts
              </button>
              <p class="max-w-xs text-sm text-ink-3">
                Nobody the newsletter is switched on for has signed up yet. Sign up on your own
                profile page to try it.
              </p>
            </div>
          )}
      </div>

      <FeatureStageNote stage={data.stage} waiting={data.waiting} />

      {data.generated !== null && (
        <Toast
          message={data.generated === "0"
            ? "No segment has birthdays for that month yet."
            : `Generated ${data.generated} draft${data.generated === "1" ? "" : "s"}.`}
        />
      )}
      {data.deleted && <Toast message="Newsletter deleted." />}
      {data.unsubscribed && <Toast message="Subscriber removed." />}
      {Boolean(data.missing.length) && (
        <p class="mt-6 rounded-xl border border-gold/40 bg-gold-soft px-4 py-3 font-medium text-gold">
          A newsletter for {data.currentMonth}{" "}
          has not been created for segment{data.missing.length === 1 ? "" : "s"}
          : {data.missing.join(", ")}.
        </p>
      )}

      <section class="card mt-8 overflow-x-auto">
        <div class="flex items-baseline justify-between gap-3 px-4 pt-4">
          <h2 class="text-lg font-semibold">Drafts</h2>
        </div>
        <table class="data-table mt-2">
          <thead>
            <tr>
              <th>Month</th>
              <th>Segment</th>
              <th>Subject</th>
              <th>Status</th>
              <th>Sent</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {data.drafts.map((draft) => (
              <tr>
                <td class="tabular-nums font-medium">{draft.month}</td>
                <td class="text-ink-2">{draft.segment}</td>
                <td class="max-w-[24rem] truncate text-ink-2">{draft.subject}</td>
                <td>
                  {draft.status === "sent"
                    ? <span class="badge bg-gold-soft text-gold">Sent</span>
                    : draft.status === "sending"
                    ? <span class="badge bg-danger-soft text-danger">Not finished</span>
                    : <span class="badge bg-accent-soft text-accent-2">Draft</span>}
                </td>
                <td class="tabular-nums text-ink-2">
                  {draft.sentAt
                    ? `${new Date(draft.sentAt).toLocaleDateString()} · ${
                      draft.recipientCount ?? 0
                    } recipients`
                    : "—"}
                </td>
                <td class="text-right">
                  <div class="flex justify-end gap-1.5">
                    <a
                      href={`/admin/newsletters/${encodeURIComponent(draft.id)}`}
                      class="btn btn-ghost btn-sm"
                    >
                      Open
                    </a>
                    <ConfirmPopover
                      id={`confirm-del-${draft.id}`}
                      triggerClass="inline-flex size-11 items-center justify-center rounded-md text-ink-3 transition hover:bg-danger-soft hover:text-danger"
                      triggerLabel="Delete newsletter"
                      message="Delete this newsletter permanently? Generating the month again recreates it while the segment still has subscribers and birthdays."
                      confirmLabel="Delete newsletter"
                      trigger={
                        <svg
                          aria-hidden="true"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          stroke-width="1.7"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                          class="size-[55%]"
                        >
                          <path d="M4 7h16M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2m-9 0 1 13a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-13" />
                        </svg>
                      }
                    >
                      <input type="hidden" name="action" value="delete" />
                      <input type="hidden" name="id" value={draft.id} />
                    </ConfirmPopover>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!data.drafts.length && (
          <p class="px-4 py-8 text-center text-sm text-ink-3">
            No drafts yet. Generate one for a coming month above.
          </p>
        )}
      </section>

      <div class="mt-8 grid gap-3 lg:grid-cols-[1fr_minmax(16rem,0.5fr)]">
        <section class="card overflow-x-auto">
          <h2 class="px-4 pt-4 text-lg font-semibold">Subscribers</h2>
          <table class="data-table mt-2">
            <thead>
              <tr>
                <th>Name</th>
                <th>Email</th>
                <th>Segment</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {data.subscribers.map((subscriber) => (
                <tr>
                  <td class="font-medium">{subscriber.name}</td>
                  <td class="text-ink-2">{subscriber.email}</td>
                  <td class="text-ink-2">{subscriber.segment}</td>
                  <td class="text-right">
                    <ConfirmPopover
                      id={`confirm-unsub-${subscriber.id}`}
                      triggerClass="inline-flex size-11 items-center justify-center rounded-md text-ink-3 transition hover:bg-danger-soft hover:text-danger"
                      triggerLabel={`Remove ${subscriber.name} from the newsletter`}
                      message={`Remove ${subscriber.name} from the newsletter? They stop receiving it until they subscribe again.`}
                      confirmLabel="Remove subscriber"
                      trigger={
                        <svg
                          aria-hidden="true"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          stroke-width="1.7"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                          class="size-[55%]"
                        >
                          <path d="M4 7h16M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2m-9 0 1 13a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-13" />
                        </svg>
                      }
                    >
                      <input type="hidden" name="action" value="unsubscribe" />
                      <input type="hidden" name="viewer" value={subscriber.id} />
                    </ConfirmPopover>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!data.subscribers.length && (
            <p class="px-4 py-8 text-center text-sm text-ink-3">
              Nobody the newsletter is switched on for has signed up yet. Members sign up on their
              profile page.
            </p>
          )}
        </section>

        <div class="grid content-start gap-3">
          <section class="card p-5">
            <h2 class="text-lg font-semibold">Segments</h2>
            <p class="mt-1 text-sm text-ink-3">
              One newsletter is drafted per distinct group combination.
            </p>
            <ul class="mt-3 grid gap-1.5">
              {data.segments.map((segment) => (
                <li class="flex items-center justify-between gap-3">
                  <span class="font-medium">{segment.key}</span>
                  <span class="tabular-nums text-ink-2">{segment.subscriberCount}</span>
                </li>
              ))}
              {!data.segments.length && <li class="text-ink-3">No segments yet.</li>}
            </ul>
          </section>
        </div>
      </div>
    </AdminShell>
  </>
));
