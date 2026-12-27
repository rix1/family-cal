import { AppHeader } from "@/components/AppHeader.tsx";
import { HowItWorksGraphic } from "@/components/HowItWorks.tsx";
import { getStore } from "@/lib/db.ts";
import { featureEnabled } from "@/lib/flags.ts";
import { t } from "@/lib/i18n.ts";
import { viewerIsActive } from "@/lib/model.ts";
import type { Store } from "@/lib/store.ts";
import { sessionViewer } from "@/lib/viewer_auth.ts";
import { define } from "@/utils.ts";
import type { ComponentChildren } from "preact";
import { page } from "fresh";

/**
 * Help, for members and for anyone wondering what this is. Nothing here comes
 * from the calendar: visitors who aren't signed in read the same page, except
 * that only members are told the name of whoever runs it.
 */
export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await sessionViewer(ctx.req, store);
    return page({
      newsletter: await featureEnabled(store, "newsletter", viewer),
      reminders: await featureEnabled(store, "reminders", viewer),
      viewerName: viewer?.name,
      runBy: viewer ? await whoRunsIt(store) : undefined,
      adminUrl: viewer?.isAdmin ? "/admin/" : undefined,
      open: ctx.url.searchParams.get("open"),
    });
  },
});

/** The first administrator, who has the calendar on their own machine. */
async function whoRunsIt(store: Store): Promise<string | undefined> {
  return (await store.listViewers())
    .filter((viewer) => viewer.isAdmin && viewerIsActive(viewer))
    .sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""))[0]?.name;
}

/** One question. Link to it, already open, with `/about?open=<id>#<id>`. */
function Question({ id, open, question, children }: {
  id: string;
  /** The question the visitor was sent to, if any. */
  open: string | null;
  question: string;
  children: ComponentChildren;
}) {
  return (
    <details
      id={id}
      open={open === id}
      class="group scroll-mt-20 border-t border-line first:border-t-0"
    >
      <summary class="flex min-h-14 cursor-pointer items-center justify-between gap-3 py-3 text-lg font-semibold leading-snug [&::-webkit-details-marker]:hidden">
        <span>{question}</span>
        <svg
          class="size-5 shrink-0 text-ink-3 transition-transform group-open:rotate-180"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M4 6l4 4 4-4" />
        </svg>
      </summary>
      <div class="grid gap-3 pb-5 leading-relaxed text-ink-2">{children}</div>
    </details>
  );
}

function Steps({ title, steps }: { title: string; steps: string[] }) {
  return (
    <div>
      <h3 class="font-semibold text-ink">{title}</h3>
      <ol class="mt-1 grid list-decimal gap-1 pl-6">
        {steps.map((step) => <li key={step}>{step}</li>)}
      </ol>
    </div>
  );
}

/** Pages for members lead through sign-in and back, so visitors get the links too. */
function PageLink({ href, label }: { href: string; label: string }) {
  return (
    <p>
      <a
        href={href}
        class="inline-flex min-h-11 items-center font-medium text-accent-2 underline underline-offset-2"
      >
        {label}
      </a>
    </p>
  );
}

export default define.page<typeof handlers>(function Help({ data }) {
  // Buttons are quoted by the name they have, so the help can't fall behind.
  const google = t("profile.feed.google");
  const apple = t("profile.feed.apple");
  const calendarPage = t("profile.page.calendar");
  const admin = data.runBy ?? t("help.stored.inviter");
  return (
    <>
      <title>{`${t("help.title")} | ${t("app.name")}`}</title>

      <AppHeader
        title={t("help.title")}
        viewerName={data.viewerName}
        current="help"
        adminUrl={data.adminUrl}
        logoutUrl={data.viewerName ? "/logout" : undefined}
      />

      <main class="mx-auto max-w-2xl px-4 pb-20 pt-8">
        <h1 class="text-2xl font-semibold tracking-tight">{t("help.title")}</h1>
        <p class="mt-3 leading-relaxed text-ink-2">{t("help.intro")}</p>

        <div class="card mt-6 px-5 py-1 sm:px-6">
          <Question id="add" open={data.open} question={t("help.add.q")}>
            <p>{t("help.add.a", { add: t("calendar.add"), person: t("addChooser.person") })}</p>
            <HowItWorksGraphic />
            <p>{t("help.add.event", { event: t("addChooser.event") })}</p>
          </Question>
          <Question id="fix" open={data.open} question={t("help.fix.q")}>
            <p>{t("help.fix.a", { edit: t("calendar.editPerson") })}</p>
            <p>{t("help.fix.undo", { undo: t("changes.undo"), changes: t("changes.title") })}</p>
            <p>
              {t("help.fix.delete", {
                edit: t("calendar.editPerson"),
                delete: t("personForm.delete"),
              })}
            </p>
          </Question>
          <Question id="who-sees" open={data.open} question={t("help.whoSees.q")}>
            <p>{t("help.whoSees.a")}</p>
            <p>{t("help.whoSees.private")}</p>
          </Question>
          <Question id="stored" open={data.open} question={t("help.stored.q")}>
            <p>{t("help.stored.a", { admin })}</p>
            <p>{t("help.stored.access", { admin })}</p>
            <p>{t("help.stored.mail")}</p>
          </Question>
          <Question id="my-people" open={data.open} question={t("help.myPeople.q")}>
            <p>{t("help.myPeople.a")}</p>
            <p>{t("help.myPeople.share")}</p>
          </Question>
          <Question id="phone" open={data.open} question={t("help.phone.q")}>
            <p>{t("help.phone.a")}</p>
            <Steps
              title={t("help.phone.iphone")}
              steps={[
                t("help.phone.iphone.1", { page: calendarPage }),
                t("help.phone.iphone.2", { apple }),
                t("help.phone.iphone.3"),
              ]}
            />
            <Steps
              title={t("help.phone.android")}
              steps={[
                t("help.phone.android.1"),
                t("help.phone.android.2", { page: calendarPage, google }),
                t("help.phone.android.3"),
              ]}
            />
            <Steps
              title={t("help.phone.computer")}
              steps={[
                t("help.phone.computer.1", { page: calendarPage }),
                t("help.phone.computer.2", { google, apple }),
              ]}
            />
            <PageLink href="/profile/calendar" label={calendarPage} />
          </Question>
          <Question id="new-phone" open={data.open} question={t("help.newPhone.q")}>
            <p>{t("help.newPhone.a", { login: t("landing.login") })}</p>
            <p>{t("help.newPhone.noEmail")}</p>
            <p>
              {t("help.newPhone.lost", {
                page: t("profile.page.signIn"),
                signOut: t("profile.signOutAll.button"),
              })}
            </p>
          </Question>
          <Question id="print" open={data.open} question={t("help.print.q")}>
            <p>{t("help.print.a", { print: t("print.button") })}</p>
            <PageLink href="/calendar/print" label={t("help.print.open")} />
          </Question>
          {data.reminders && (
            <Question id="reminders" open={data.open} question={t("help.reminders.q")}>
              <p>{t("help.reminders.a")}</p>
              <PageLink href="/profile/mail" label={t("help.openProfile")} />
            </Question>
          )}
          {data.newsletter && (
            <Question id="monthly-email" open={data.open} question={t("help.newsletter.q")}>
              <p>{t("help.newsletter.a")}</p>
              <PageLink href="/profile/mail" label={t("help.openProfile")} />
            </Question>
          )}
          <Question id="ask" open={data.open} question={t("help.ask.q")}>
            <p>{t("help.ask.a")}</p>
          </Question>
        </div>
      </main>
    </>
  );
});
