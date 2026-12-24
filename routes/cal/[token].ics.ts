import { define } from "@/utils.ts";
import { getStore } from "@/lib/db.ts";
import { buildFeed, feedEtag, feedOptionsForViewer } from "@/lib/feed.ts";
import { recordFeedFetch } from "@/lib/feed_activity.ts";
import { DEFAULT_LOCALE, translate } from "@/lib/i18n.ts";
import { viewerByFeedToken } from "@/lib/members.ts";
import { viewerIsActive } from "@/lib/model.ts";

export const handler = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await viewerByFeedToken(store, ctx.params.token);
    if (!viewer) {
      return new Response(translate(DEFAULT_LOCALE, "feed.error.unknown"), { status: 404 });
    }
    if (!viewerIsActive(viewer)) {
      return new Response(translate(viewer.locale ?? DEFAULT_LOCALE, "feed.error.expired"), {
        status: 410,
      });
    }

    const opts = feedOptionsForViewer(viewer, await store.listGroups());
    const etag = await feedEtag(store, opts);
    // By the current address, so fetches of an older one land on the same record.
    await recordFeedFetch(store, viewer.feedToken, {
      userAgent: ctx.req.headers.get("user-agent") ?? "",
      etag,
    });

    const headers = {
      etag,
      "cache-control": "private, max-age=3600",
    };
    if (ctx.req.headers.get("if-none-match")?.includes(etag)) {
      return new Response(null, { status: 304, headers });
    }

    const ics = await buildFeed(store, opts);
    return new Response(ics, {
      headers: {
        ...headers,
        "content-type": "text/calendar; charset=utf-8",
        "content-disposition": 'inline; filename="family.ics"',
      },
    });
  },
});
