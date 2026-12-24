import { AdminShell } from "@/components/AdminShell.tsx";
import { Toast } from "@/islands/Toast.tsx";
import { adminDenied, adminViewer } from "@/lib/admin_auth.ts";
import { addDays, dateKey, osloToday } from "@/lib/dates.ts";
import { getStore } from "@/lib/db.ts";
import {
  type Flag,
  FLAGS,
  flagStage,
  isFlag,
  isStage,
  setFlagStage,
  type Stage,
  stageCovers,
  STAGES,
} from "@/lib/flags.ts";
import { type Viewer, viewerIsActive } from "@/lib/model.ts";
import { wantsReminders } from "@/lib/reminders.ts";
import type { Store } from "@/lib/store.ts";
import { define } from "@/utils.ts";
import { HttpError, page } from "fresh";

const FEATURES: Record<Flag, { name: string; about: string }> = {
  newsletter: {
    name: "Newsletter",
    about: "A monthly email with the coming birthdays. An admin reviews and sends each issue.",
  },
  reminders: {
    name: "Birthday reminders",
    about:
      "An email the day before a birthday, for members who switch it on in their profile. It goes out by itself between 08:00 and 20:00, with everyone they can see who has a birthday the next day.",
  },
};

interface FeatureStatus {
  /** Why it can't do its work right now. */
  problem: string | null;
  lines: string[];
}

const STAGE_NAMES: Record<Stage, string> = {
  off: "Off",
  admins: "Admins",
  everyone: "Everyone",
};

const count = (n: number, one: string, many: string) => n === 1 ? `1 ${one}` : `${n} ${many}`;

/** Days of reminders that the page counts, today included. */
const COUNTED_DAYS = 7;

/** How the reminders are doing, in counts only: who gets one says who has a birthday. */
async function reminderStatus(store: Store, members: Viewer[]): Promise<FeatureStatus> {
  const [check, reminders] = await Promise.all([store.getReminderCheck(), store.listReminders()]);
  const today = osloToday();
  const since = dateKey(addDays(today, 1 - COUNTED_DAYS));
  const week = reminders.filter(({ day }) => day >= since);
  const sent = week.filter(({ status }) => status === "sent");
  const sentToday = sent.filter(({ day }) => day === dateKey(today));
  const others = week.filter(({ status }) => status === "failed" || status === "unclear").length;
  const wanted = members.filter(wantsReminders).length;
  return {
    problem: check?.problem ?? null,
    lines: [
      check
        ? `Last ran ${
          new Date(check.at).toLocaleString("en-GB", {
            dateStyle: "medium",
            timeStyle: "short",
            timeZone: "Europe/Oslo",
          })
        }.`
        : "It has not run yet. It runs in the live server only.",
      `${count(wanted, "member has", "members have")} switched it on.`,
      `${count(sentToday.length, "mail", "mails")} sent today, ${sent.length} in the last ` +
      `${COUNTED_DAYS} days` +
      (others ? `. ${count(others, "mail was", "mails were")} refused or got no answer.` : "."),
    ],
  };
}

/** Who sees what at a stage, in one sentence. */
function stageSentence(stage: Stage, admins: number, members: number): string {
  const others = members - admins;
  switch (stage) {
    case "off":
      return `None of the ${count(members, "member", "members")} see it, and nothing is sent.`;
    case "admins":
      return `Only the ${count(admins, "admin", "admins")} can see and get it; the other ${
        count(others, "member sees", "members see")
      } no trace of it.`;
    case "everyone":
      return `All ${count(members, "member", "members")} can see it, and those who sign up get it.`;
  }
}

export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await adminViewer(ctx.req, store);
    if (!viewer) return adminDenied();
    const members = (await store.listViewers()).filter(viewerIsActive);
    const admins = members.filter((member) => stageCovers("admins", member)).length;
    const saved = ctx.url.searchParams.get("saved");
    return page({
      viewer,
      saved: isFlag(saved) ? saved : null,
      features: await Promise.all(FLAGS.map(async (flag) => ({
        flag,
        ...FEATURES[flag],
        stage: await flagStage(store, flag),
        status: flag === "reminders" ? await reminderStatus(store, members) : null,
        options: STAGES.map((stage) => ({
          stage,
          sentence: stageSentence(stage, admins, members.length),
        })),
      }))),
    });
  },
  async POST(ctx) {
    const store = await getStore();
    const viewer = await adminViewer(ctx.req, store);
    if (!viewer) return adminDenied();
    const form = await ctx.req.formData();
    const flag = form.get("flag");
    const stage = form.get("stage");
    if (!isFlag(flag) || !isStage(stage)) throw new HttpError(400, "Unknown feature or stage.");
    await setFlagStage(store, flag, stage, viewer.name);
    return new Response(null, {
      status: 303,
      headers: { location: `/admin/features/?saved=${flag}` },
    });
  },
});

export default define.page<typeof handlers>(({ data }) => (
  <>
    <title>Features | Family Calendar Admin</title>
    <AdminShell current="features" viewerName={data.viewer.name} calendarUrl="/calendar/">
      <h1 class="text-2xl font-semibold tracking-tight">Features</h1>
      <p class="mt-1 max-w-2xl text-ink-2">
        Try new features as an admin before the family sees them. A change takes effect at once, and
        you can switch back at any time.
      </p>
      <div class="mt-8 grid max-w-2xl gap-4">
        {data.features.map((feature) => (
          <form key={feature.flag} method="post" class="card p-5">
            <input type="hidden" name="flag" value={feature.flag} />
            <fieldset>
              <legend class="text-lg font-semibold">{feature.name}</legend>
              <p class="mt-1 text-ink-2">{feature.about}</p>
              {feature.status?.problem && (
                <p class="mt-3 rounded-lg border border-line bg-inset px-3 py-2 font-medium">
                  Nothing is sent: {feature.status.problem}
                </p>
              )}
              {feature.status && (
                <ul class="mt-3 grid gap-1 text-ink-2">
                  {feature.status.lines.map((line) => <li key={line}>{line}</li>)}
                </ul>
              )}
              <div class="mt-4 grid gap-1">
                {feature.options.map(({ stage, sentence }) => (
                  <label
                    key={stage}
                    class="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg px-3 py-2.5 hover:bg-inset"
                  >
                    <input
                      type="radio"
                      name="stage"
                      value={stage}
                      checked={stage === feature.stage}
                      class="mt-1 size-4 shrink-0 accent-accent"
                    />
                    <span>
                      <span class="font-medium">
                        {STAGE_NAMES[stage]}
                        {stage === feature.stage && " (now)"}
                      </span>
                      <span class="mt-0.5 block text-ink-2">{sentence}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            <button type="submit" class="btn btn-primary mt-4">Save</button>
          </form>
        ))}
      </div>
      {data.saved && <Toast message={`${FEATURES[data.saved].name} saved.`} />}
    </AdminShell>
  </>
));
