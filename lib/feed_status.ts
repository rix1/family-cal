import { relativeTime } from "@/lib/dates.ts";
import type { FeedSyncState } from "@/lib/feed_activity.ts";
import { dateLocale, t } from "@/lib/i18n.ts";

/** Status-line copy + dot color for a sync state, resolved at render time. */
export function feedStatus(sync: FeedSyncState): { dot: string; label: string; body: string } {
  const agentName = (agent: string) =>
    t(`profile.sync.agent.${agent === "browser" ? "other" : agent}`);
  const fetched = (agent: string, lastFetchAt: string) => ({
    agent: agentName(agent),
    time: relativeTime(lastFetchAt, new Date(), dateLocale()),
  });
  switch (sync.state) {
    case "active":
      return {
        dot: "bg-accent",
        label: t("profile.sync.active.label"),
        body: t("profile.sync.active.body", fetched(sync.agent, sync.lastFetchAt)),
      };
    case "stopped":
      return {
        dot: "bg-gold",
        label: t("profile.sync.stopped.label"),
        body: t("profile.sync.stopped.body", fetched(sync.agent, sync.lastFetchAt)),
      };
    case "downloaded":
      return sync.changed
        ? {
          dot: "bg-gold",
          label: t("profile.sync.outofsync.label"),
          body: t("profile.sync.outofsync.body"),
        }
        : {
          dot: "bg-line-2",
          label: t("profile.sync.downloaded.label"),
          body: t("profile.sync.downloaded.body"),
        };
    case "never":
      return {
        dot: "bg-line-2",
        label: t("profile.sync.never.label"),
        body: t("profile.sync.never.body"),
      };
  }
}
