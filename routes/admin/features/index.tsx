import { AdminShell } from "@/components/AdminShell.tsx";
import { Toast } from "@/islands/Toast.tsx";
import { adminDenied, adminViewer } from "@/lib/admin_auth.ts";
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
import { viewerIsActive } from "@/lib/model.ts";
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
      "An email the day before a birthday. It is not built yet, so the stage has no effect until it is.",
  },
};

const STAGE_NAMES: Record<Stage, string> = {
  off: "Off",
  admins: "Admins",
  everyone: "Everyone",
};

/** Who sees what at a stage, in one sentence. */
function stageSentence(stage: Stage, admins: number, members: number): string {
  const others = members - admins;
  const count = (n: number, one: string, many: string) => n === 1 ? `1 ${one}` : `${n} ${many}`;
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
