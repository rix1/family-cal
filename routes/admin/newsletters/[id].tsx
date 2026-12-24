import { AdminShell } from "@/components/AdminShell.tsx";
import { ConfirmPopover } from "@/components/ConfirmPopover.tsx";
import { FeatureStageNote } from "@/components/FeatureStageNote.tsx";
import { CopyButton } from "@/islands/CopyButton.tsx";
import { NewsletterPreview } from "@/islands/NewsletterPreview.tsx";
import { PendingSubmit } from "@/islands/PendingSubmit.tsx";
import { RegenerateProgress } from "@/islands/RegenerateProgress.tsx";
import { Toast } from "@/islands/Toast.tsx";
import { adminDenied, adminViewer } from "@/lib/admin_auth.ts";
import { getStore } from "@/lib/db.ts";
import { getEmailSender } from "@/lib/email.ts";
import { flagStage } from "@/lib/flags.ts";
import { getIntroWriter } from "@/lib/intro_writer.ts";
import { mailAddress } from "@/lib/members.ts";
import {
  activeSubscribers,
  countDates,
  issueMonth,
  issueReaders,
  loadFamily,
  readerDates,
  renderPreview,
  rewriteIssue,
  unseenNames,
  updateIssue,
} from "@/lib/newsletter.ts";
import {
  deleteIssue,
  resumeSend,
  sendInProgress,
  sendIssue,
  sendTestIssue,
} from "@/lib/newsletter_send.ts";
import { unsubscribeLinkProblem } from "@/lib/newsletter_unsubscribe.ts";
import type { NewsletterDelivery, OldNewsletterDraft } from "@/lib/model.ts";
import { ValidationError } from "@/lib/people.ts";
import { define } from "@/utils.ts";
import { HttpError, page } from "fresh";

/** Old drafts have ids with a `+` that arrives percent-encoded: route params are not decoded. */
function issueIdParam(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await adminViewer(ctx.req, store);
    if (!viewer) return adminDenied();
    const id = issueIdParam(ctx.params.id);
    const issue = await store.getNewsletterIssue(id);
    if (!issue) {
      const old = await store.getOldNewsletterDraft(id);
      if (!old) throw new HttpError(404, "Newsletter was not found.");
      return page({ viewer, old });
    }
    const [viewers, stage, family] = await Promise.all([
      store.listViewers(),
      flagStage(store, "newsletter"),
      loadFamily(store),
    ]);
    const month = issueMonth(issue);
    const readers = issueReaders(viewers, family, month, stage);
    return page({
      viewer,
      stage,
      issue,
      inProgress: sendInProgress(issue),
      problem: unsubscribeLinkProblem(),
      // Only how much is on the others' lists: who is on them is not for an admin to see.
      readers: readers.map((reader) => ({
        name: reader.name,
        email: mailAddress(reader)!,
        dates: countDates(readerDates(reader, family, month)),
      })),
      nothingFor: activeSubscribers(viewers, stage)
        .filter((subscriber) => !readers.includes(subscriber))
        .map((subscriber) => subscriber.name),
      unseen: issue.status === "draft" ? unseenNames(issue, family, readers, viewer) : [],
      emailHtml: renderPreview(issue, viewer, family),
      created: ctx.url.searchParams.get("created") === "1",
      exists: ctx.url.searchParams.get("exists") === "1",
      saved: ctx.url.searchParams.get("saved") === "1",
      regenerated: ctx.url.searchParams.get("regenerated") === "1",
      sent: ctx.url.searchParams.get("sent") === "1",
      tested: ctx.url.searchParams.get("tested"),
    });
  },
  async POST(ctx) {
    const store = await getStore();
    const viewer = await adminViewer(ctx.req, store);
    if (!viewer) return adminDenied();
    const id = issueIdParam(ctx.params.id);
    const form = await ctx.req.formData();
    const action = String(form.get("action") ?? "");
    const back = (flag: string) =>
      new Response(null, {
        status: 303,
        headers: { location: `/admin/newsletters/${encodeURIComponent(id)}?${flag}=1` },
      });
    try {
      // Render the email for as-yet-unsaved form values, so the preview island
      // can refresh live while the admin types. Read-only: nothing is stored.
      if (action === "preview") {
        const issue = await store.getNewsletterIssue(id);
        if (!issue) throw new HttpError(404, "Newsletter was not found.");
        const html = renderPreview(
          {
            ...issue,
            subject: String(form.get("subject") ?? issue.subject),
            title: String(form.get("title") ?? "").trim() || undefined,
            intro: String(form.get("intro") ?? issue.intro),
          },
          viewer,
          await loadFamily(store),
        );
        return new Response(html, {
          headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
        });
      }
      if (action === "save") {
        await updateIssue(store, id, {
          subject: String(form.get("subject") ?? ""),
          title: String(form.get("title") ?? ""),
          intro: String(form.get("intro") ?? ""),
        }, viewer.name);
        return back("saved");
      }
      if (action === "regenerate") {
        // Progressive enhancement: the RegenerateProgress island posts `stream=1`
        // and reads per-step NDJSON; a plain form POST gets the usual redirect.
        if (String(form.get("stream") ?? "") === "1") {
          const body = new ReadableStream<Uint8Array>({
            async start(controller) {
              const enc = new TextEncoder();
              const send = (event: unknown) =>
                controller.enqueue(enc.encode(`${JSON.stringify(event)}\n`));
              try {
                await rewriteIssue(
                  store,
                  id,
                  viewer.name,
                  getIntroWriter(),
                  (step) => send({ step }),
                  (event) =>
                    send(
                      event.type === "request"
                        ? { request: { endpoint: event.endpoint, body: event.body } }
                        : { token: event.text },
                    ),
                );
                send({ done: true });
              } catch (error) {
                send({ error: error instanceof Error ? error.message : String(error) });
              } finally {
                controller.close();
              }
            },
          });
          return new Response(body, {
            headers: { "content-type": "application/x-ndjson", "cache-control": "no-cache" },
          });
        }
        await rewriteIssue(store, id, viewer.name, getIntroWriter());
        return back("regenerated");
      }
      if (action === "send") {
        await sendIssue(store, id, viewer.name, getEmailSender());
        return back("sent");
      }
      if (action === "resume") {
        await resumeSend(store, id, viewer.name, getEmailSender());
        return back("sent");
      }
      if (action === "send-test") {
        const email = await sendTestIssue(store, id, viewer, getEmailSender());
        return new Response(null, {
          status: 303,
          headers: {
            location: `/admin/newsletters/${encodeURIComponent(id)}?tested=${
              encodeURIComponent(email)
            }`,
          },
        });
      }
      if (action === "delete") {
        await deleteIssue(store, id, viewer.name);
        return new Response(null, {
          status: 303,
          headers: { location: "/admin/newsletters/?deleted=1" },
        });
      }
    } catch (error) {
      if (error instanceof ValidationError) throw new HttpError(400, error.message);
      throw error;
    }
    throw new HttpError(400, "Unknown newsletter action.");
  },
});

const DELIVERY_LABELS: Record<NewsletterDelivery["status"], string> = {
  pending: "Waiting",
  sending: "Being sent",
  sent: "Sent",
  failed: "Not sent",
  unclear: "No answer from the mail service, so it may or may not have arrived",
  skipped: "Left out: no longer signed up for this",
};

function BackLink() {
  return (
    <a href="/admin/newsletters/" class="font-medium text-ink-2 hover:text-ink">
      ← All newsletters
    </a>
  );
}

function DeleteDraft({ id }: { id: string }) {
  return (
    <ConfirmPopover
      id={`confirm-del-${id}`}
      triggerClass="btn btn-ghost"
      trigger="Delete"
      confirmLabel="Delete draft"
      message="Delete this draft permanently? Nobody has been mailed."
    >
      <input type="hidden" name="action" value="delete" />
    </ConfirmPopover>
  );
}

/** From when there was one draft per combination of groups. Only here to be read. */
function OldDraft({ draft }: { draft: OldNewsletterDraft }) {
  return (
    <>
      <div class="mt-3 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 class="text-2xl font-semibold tracking-tight">{draft.month}</h1>
          <p class="mt-1 text-ink-2">
            Made before there was one newsletter a month, so it can't be edited or sent. The text
            isn't shown, because it holds a list that was only for its readers.
          </p>
        </div>
        {draft.status === "draft" && <DeleteDraft id={draft.id} />}
      </div>
      <section class="card mt-6 grid gap-4 p-5">
        <div>
          <p class="font-medium">Subject</p>
          <p class="mt-1 text-ink-2">{draft.subject}</p>
        </div>
      </section>
    </>
  );
}

export default define.page<typeof handlers>(({ data }) => {
  if ("old" in data) {
    return (
      <>
        <title>{data.old.subject} | Family Calendar Admin</title>
        <AdminShell
          current="newsletters"
          viewerName={data.viewer.name}
          calendarUrl="/calendar/"
        >
          <BackLink />
          <OldDraft draft={data.old} />
        </AdminShell>
      </>
    );
  }
  const { issue } = data;
  const isDraft = issue.status === "draft";
  const deliveries = issue.deliveries ?? [];
  const delivered = deliveries.filter((delivery) => delivery.status === "sent").length;
  return (
    <>
      <title>{issue.subject} | Family Calendar Admin</title>
      <AdminShell
        current="newsletters"
        viewerName={data.viewer.name}
        calendarUrl="/calendar/"
      >
        <BackLink />
        <div class="mt-3 flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 class="text-2xl font-semibold tracking-tight">{issue.month}</h1>
            <p class="mt-1 text-ink-2">
              {issue.status === "sent"
                ? <span class="badge bg-gold-soft text-gold">Sent</span>
                : issue.status === "sending"
                ? (
                  <span class="badge bg-danger-soft text-danger">
                    {data.inProgress ? "Sending" : "Not finished"}
                  </span>
                )
                : <span class="badge bg-accent-soft text-accent-2">Draft</span>}
            </p>
          </div>
          <div class="flex items-center gap-2">
            {isDraft && <DeleteDraft id={issue.id} />}
            {isDraft && (
              <>
                <details data-popover class="relative">
                  <summary class="btn btn-ghost cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                    Write with the model
                  </summary>
                  <form
                    method="post"
                    class="card absolute right-0 z-30 mt-2 grid w-[min(18rem,calc(100vw-2rem))] gap-3 p-4 shadow-pop"
                  >
                    <input type="hidden" name="action" value="regenerate" />
                    <p class="text-ink-2">
                      The local model writes a new text and title. It is told which month it is and
                      nothing about the family. Your own edits are discarded.
                    </p>
                    <RegenerateProgress class="btn btn-danger" label="Write it" />
                  </form>
                </details>
                <details data-popover class="relative">
                  <summary class="btn btn-ghost cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                    Send test
                  </summary>
                  <form
                    method="post"
                    class="card absolute right-0 z-30 mt-2 grid w-[min(20rem,calc(100vw-2rem))] gap-3 p-4 shadow-pop"
                  >
                    <input type="hidden" name="action" value="send-test" />
                    <p class="text-ink-2">
                      Sends it as it is saved now to you, at{" "}
                      {data.viewer.email}. Nobody else gets it, and it stays a draft.
                    </p>
                    <PendingSubmit
                      class="btn btn-primary"
                      label="Send test"
                      pendingLabel="Sending…"
                      pendingHint="Emailing the test via Resend."
                    />
                  </form>
                </details>
                <details data-popover class="relative">
                  <summary class="btn btn-primary cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                    Send
                  </summary>
                  <form
                    method="post"
                    class="card absolute right-0 z-30 mt-2 grid w-[min(18rem,calc(100vw-2rem))] gap-3 p-4 shadow-pop"
                  >
                    <input type="hidden" name="action" value="send" />
                    <p class="text-ink-2">
                      Emails this to the {data.readers.length}{" "}
                      people listed below. After that it can't be changed or deleted.
                    </p>
                    <PendingSubmit
                      class="btn btn-primary"
                      label={`Send to ${data.readers.length}`}
                      pendingLabel="Sending…"
                      pendingHint="Emailing each recipient via Resend."
                    />
                  </form>
                </details>
              </>
            )}
          </div>
        </div>

        {data.created && <Toast message="Newsletter made. Edit the text, then send it." />}
        {data.exists && <Toast message="There already was one for this month. Here it is." />}
        {data.saved && <Toast message="Saved." />}
        {data.regenerated && <Toast message="The model wrote a new text." />}
        {data.sent && (
          <Toast
            message={issue.status === "sent"
              ? `Sent to ${issue.recipientCount ?? 0} people.`
              : "Some mails did not go out. See the list below."}
          />
        )}
        {data.tested && <Toast message={`Test email sent to ${data.tested}.`} />}

        <FeatureStageNote stage={data.stage} />

        {data.problem && issue.status !== "sent" && (
          <p class="mt-3 rounded-xl border border-danger/40 bg-danger-soft px-4 py-3 font-medium text-danger">
            It can't be sent yet. {data.problem}
          </p>
        )}
        {Boolean(data.unseen.length) && (
          <div class="mt-3 rounded-xl border border-gold/40 bg-gold-soft px-4 py-3 text-gold">
            <p class="font-medium">
              Everyone gets the same subject, title and text. It seems to name people some readers
              can't see:
            </p>
            <ul class="mt-1 list-disc pl-5">
              {data.unseen.map(({ name, readers }) => (
                <li>{name}: {readers === 1 ? "1 reader" : `${readers} readers`} can't see them</li>
              ))}
            </ul>
          </div>
        )}

        {!isDraft && (
          <section class="card mt-6 p-5">
            <div class="flex flex-wrap items-start justify-between gap-4">
              <div>
                <p class="kicker">Send record</p>
                <p class="mt-2 text-ink-2">
                  {issue.status === "sent"
                    ? `Sent ${issue.sentAt ? new Date(issue.sentAt).toLocaleString() : "—"} by ${
                      issue.sentBy ?? "—"
                    } to ${issue.recipientCount ?? 0} recipients.`
                    : data.inProgress
                    ? `Being sent now: ${delivered} of ${deliveries.length} so far. Reload to see more.`
                    : `Started by ${
                      issue.sentBy ?? "—"
                    }: ${delivered} of ${deliveries.length} have it. Continuing mails only the rest.`}
                </p>
              </div>
              {issue.status === "sending" && !data.inProgress && (
                <form method="post">
                  <input type="hidden" name="action" value="resume" />
                  <PendingSubmit
                    class="btn btn-primary"
                    label="Send to the rest"
                    pendingLabel="Sending…"
                    pendingHint="Emailing those who did not get it."
                  />
                </form>
              )}
            </div>
            {Boolean(deliveries.length) && (
              <ul class="mt-4 grid gap-1.5 text-sm">
                {deliveries.map((delivery) => (
                  <li key={delivery.viewerId} class="flex flex-wrap justify-between gap-x-3">
                    <span>
                      <span class="font-medium">{delivery.name}</span>{" "}
                      <span class="text-ink-2">{delivery.email}</span>
                    </span>
                    <span class="text-ink-2">
                      {DELIVERY_LABELS[delivery.status]}
                      {delivery.error && ` (${delivery.error})`}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        <div class="mt-6 grid gap-3 lg:grid-cols-2">
          <section class="card grid content-start gap-4 p-5">
            <div class="flex items-center justify-between gap-3">
              <p class="kicker">What everyone gets</p>
              <div class="flex flex-wrap items-center gap-1.5">
                <CopyButton value={issue.subject} label="Copy subject" />
                <CopyButton value={issue.intro} label="Copy text" />
              </div>
            </div>
            {!isDraft
              ? (
                <>
                  <div>
                    <p class="font-medium">Subject</p>
                    <p class="mt-1 text-ink-2">{issue.subject}</p>
                  </div>
                  {issue.title && (
                    <div>
                      <p class="font-medium">Email title</p>
                      <p class="mt-1 text-ink-2">{issue.title}</p>
                    </div>
                  )}
                  <div>
                    <p class="font-medium">Text</p>
                    <pre class="mt-1 max-h-96 overflow-auto whitespace-pre-wrap rounded-lg bg-inset p-3 font-mono text-sm text-ink-2">{issue.intro}</pre>
                  </div>
                </>
              )
              : (
                <form method="post" class="grid gap-4">
                  <input type="hidden" name="action" value="save" />
                  <label class="grid gap-1.5 font-medium">
                    Subject
                    <input name="subject" required class="input" value={issue.subject} />
                  </label>
                  <label class="grid gap-1.5 font-medium">
                    Email title
                    <input name="title" class="input" value={issue.title ?? ""} />
                    <span class="text-sm font-normal text-ink-3">
                      The big heading in the email. Leave it empty for the plain "Bursdager i …".
                    </span>
                  </label>
                  <label class="grid gap-1.5 font-medium">
                    Text (Markdown)
                    <textarea
                      name="intro"
                      rows={12}
                      maxLength={6000}
                      class="input min-h-64"
                    >
                      {issue.intro}
                    </textarea>
                    <span class="text-sm font-normal text-ink-3">
                      Everyone reads this, so don't name anyone here: not all readers see the same
                      people. The email adds "Hei" and the reader's name above it, and their own
                      list and a closing line below. Those who read the calendar in English get this
                      text as it is, and the rest in English.
                    </span>
                  </label>
                  <button type="submit" class="btn btn-primary justify-self-start">
                    Save
                  </button>
                </form>
              )}
          </section>

          <div class="grid content-start gap-3">
            {isDraft && (
              <section class="card p-5">
                <NewsletterPreview html={data.emailHtml} />
                <p class="mt-3 text-sm text-ink-3">
                  This is your own copy. The others get the same text and their own list, which only
                  they can see.
                </p>
              </section>
            )}

            {isDraft && (
              <section class="card p-5">
                <p class="kicker">Readers</p>
                <p class="mt-2 text-sm text-ink-3">
                  Who would get it if you sent it now, and how many dates are on each list. They
                  each get their own email, so nobody sees the others' addresses.
                </p>
                <ul class="mt-3 grid gap-1">
                  {data.readers.map((recipient) => (
                    <li class="flex items-center justify-between gap-3">
                      <span class="font-medium">{recipient.name}</span>
                      <span class="text-ink-2">
                        {recipient.email} ·{" "}
                        {recipient.dates === 1 ? "1 date" : `${recipient.dates} dates`}
                      </span>
                    </li>
                  ))}
                  {!data.readers.length && <li class="text-ink-3">Nobody would get it.</li>}
                </ul>
                {Boolean(data.nothingFor.length) && (
                  <p class="mt-3 text-sm text-ink-3">
                    No mail, because they have no dates this month: {data.nothingFor.join(", ")}.
                  </p>
                )}
              </section>
            )}
          </div>
        </div>
      </AdminShell>
    </>
  );
});
