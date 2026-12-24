import { accessibleKeys } from "@/lib/access.ts";
import { getStore } from "@/lib/db.ts";
import { sessionViewer } from "@/lib/viewer_auth.ts";
import { define } from "@/utils.ts";

/**
 * A person's photo, for those with access to the person. Everything else gets
 * the same bare 404. Browsers may keep a copy but must ask before each use, so
 * the answer follows the access they have now.
 */
export const handler = define.handlers({
  async GET(ctx) {
    const notFound = () =>
      new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
    const store = await getStore();
    const viewer = await sessionViewer(ctx.req, store);
    if (!viewer) return notFound();
    const person = await store.getPerson(ctx.params.person);
    // Only the current photo; one that was replaced is no longer shown.
    if (!person?.photo || person.photo !== ctx.params.photo) return notFound();
    if (!accessibleKeys(viewer, await store.listGroups()).has(person.affiliation)) {
      return notFound();
    }
    const etag = `"${person.photo}"`;
    const headers = new Headers({
      "cache-control": "private, no-cache",
      "etag": etag,
      "vary": "cookie",
      "x-content-type-options": "nosniff",
      "cross-origin-resource-policy": "same-origin",
    });
    if (ctx.req.headers.get("if-none-match") === etag) {
      return new Response(null, { status: 304, headers });
    }
    const photo = await store.getPhoto(person.id, person.photo);
    if (!photo) return notFound();
    headers.set("content-type", photo.type);
    return new Response(photo.bytes as Uint8Array<ArrayBuffer>, { headers });
  },
});
