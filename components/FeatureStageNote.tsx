import type { Stage } from "@/lib/flags.ts";

const WHO: Record<Stage, string> = {
  off: "The newsletter is switched off. Nothing can be sent, and no one sees it.",
  admins: "The newsletter is switched on for admins only. A send reaches nobody else.",
  everyone: "The newsletter is switched on for everyone. A send reaches all who signed up.",
};

/** Says at the top of the newsletter pages who a send can reach right now. */
export function FeatureStageNote({ stage, waiting = 0 }: { stage: Stage; waiting?: number }) {
  return (
    <p class="mt-6 rounded-xl border border-line bg-inset px-4 py-3 text-ink-2">
      {WHO[stage]}
      {waiting > 0 &&
        ` ${waiting} ${
          waiting === 1 ? "member has" : "members have"
        } signed up but will not get it.`}{" "}
      <a href="/admin/features/" class="font-medium text-accent-2 underline underline-offset-2">
        Change
      </a>
    </p>
  );
}
