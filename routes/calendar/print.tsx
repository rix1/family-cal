import { AppHeader } from "@/components/AppHeader.tsx";
import { PrintButton } from "@/islands/PrintButton.tsx";
import { dayFormat, parseDate } from "@/lib/calendar/dates.ts";
import { printableYears, yearCalendar, type YearEntry } from "@/lib/calendar/year.ts";
import { localizedMonthNames } from "@/lib/dates.ts";
import { getStore } from "@/lib/db.ts";
import { dateLocale, t } from "@/lib/i18n.ts";
import { sessionViewer } from "@/lib/viewer_auth.ts";
import { calendarViewData } from "@/lib/view_data.ts";
import { define } from "@/utils.ts";
import { HttpError, page } from "fresh";

export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await sessionViewer(ctx.req, store);
    if (!viewer) throw new HttpError(404, t("error.requiresLink"));
    const { people, events } = await calendarViewData(store, viewer.groups);
    const { years, suggested } = printableYears();
    const asked = Number(ctx.url.searchParams.get("year"));
    return page({
      people,
      events,
      years,
      year: years.includes(asked) ? asked : suggested,
      remembrances: ctx.url.searchParams.get("remembrances") === "1",
      viewerName: viewer.name,
      adminUrl: viewer.isAdmin ? "/admin/" : undefined,
    });
  },
});

function pageUrl(year: number, remembrances: boolean): string {
  return `/calendar/print?year=${year}${remembrances ? "&remembrances=1" : ""}`;
}

function Month({ name, entries }: { name: string; entries: YearEntry[] }) {
  return (
    <section class="year-month">
      <h2>{name}</h2>
      {entries.length === 0 ? <p class="text-ink-2">{t("print.emptyMonth")}</p> : (
        <ul>
          {entries.map((entry) => (
            <li key={`${entry.date}-${entry.name}`}>
              <time dateTime={entry.date}>{dayFormat().format(parseDate(entry.date))}</time>
              <span>
                <span class={entry.remembrance ? "" : "font-semibold"}>{entry.name}</span>
                {entry.detail}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default define.page<typeof handlers>(({ data }) => {
  const { year, remembrances } = data;
  const months = yearCalendar(data, year, remembrances);
  const names = localizedMonthNames(dateLocale());
  const heading = t("print.heading", { year });
  return (
    <>
      <title>{heading}</title>
      {/* `contents` keeps the header sticky while the wrapper hides it on paper. */}
      <div class="contents print:hidden">
        <AppHeader
          title={t("print.title")}
          viewerName={data.viewerName}
          adminUrl={data.adminUrl}
          logoutUrl="/logout"
        />
      </div>
      <main class="mx-auto max-w-4xl px-4 pb-20 pt-8 print:max-w-none print:p-0">
        <h1 class="text-2xl font-semibold tracking-tight">{heading}</h1>
        <div class="print:hidden">
          <p class="mt-2 leading-relaxed text-ink-2">{t("print.intro")}</p>
          <div class="mt-5 flex flex-wrap gap-3">
            <PrintButton label={t("print.button")} />
            {data.years.map((option) => (
              <a
                key={option}
                href={pageUrl(option, remembrances)}
                aria-current={option === year ? "page" : undefined}
                class={`btn btn-ghost ${
                  option === year ? "border-accent bg-accent-soft text-accent-2" : ""
                }`}
              >
                {option}
              </a>
            ))}
            {data.people.some((person) => person.died) && (
              <a href={pageUrl(year, !remembrances)} class="btn btn-ghost">
                {t(remembrances ? "print.withoutRemembrances" : "print.withRemembrances")}
              </a>
            )}
          </div>
        </div>
        <div class="year-months">
          {months.map((entries, index) => (
            <Month key={index} name={names[index]} entries={entries} />
          ))}
        </div>
      </main>
    </>
  );
});
