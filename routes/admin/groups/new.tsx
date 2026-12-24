import { AdminShell } from "@/components/AdminShell.tsx";
import { BranchFields } from "@/components/BranchFields.tsx";
import { adminDenied, adminViewer } from "@/lib/admin_auth.ts";
import { branchesOf, type BranchInput, branchInput, createBranch } from "@/lib/branches.ts";
import { getStore } from "@/lib/db.ts";
import { nextFreeColor } from "@/lib/group_colors.ts";
import type { Viewer } from "@/lib/model.ts";
import { ValidationError } from "@/lib/validation.ts";
import { define } from "@/utils.ts";
import { page } from "fresh";

function newBranchPage(viewer: Viewer, typed: BranchInput, mistake?: string) {
  return page({ viewer, typed, mistake }, { status: mistake ? 400 : 200 });
}

export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await adminViewer(ctx.req, store);
    if (!viewer) return adminDenied();
    const used = branchesOf(await store.listGroups()).map((branch) => branch.color);
    return newBranchPage(viewer, { label: "", description: "", color: nextFreeColor(used) });
  },
  async POST(ctx) {
    const store = await getStore();
    const viewer = await adminViewer(ctx.req, store);
    if (!viewer) return adminDenied();
    const typed = branchInput(await ctx.req.formData());
    try {
      await createBranch(store, typed, viewer);
    } catch (error) {
      if (!(error instanceof ValidationError)) throw error;
      return newBranchPage(viewer, typed, error.message);
    }
    return new Response(null, {
      status: 303,
      headers: { location: "/admin/groups/?done=created" },
    });
  },
});

export default define.page<typeof handlers>(({ data }) => (
  <>
    <title>New branch | Family Calendar Admin</title>
    <AdminShell current="groups" viewerName={data.viewer.name} calendarUrl="/calendar/">
      <a
        href="/admin/groups/"
        class="inline-flex min-h-11 items-center font-medium text-accent-2 underline underline-offset-2"
      >
        All branches
      </a>
      <h1 class="mt-2 text-2xl font-semibold tracking-tight">New branch</h1>
      <p class="mt-1 max-w-2xl text-ink-2">
        Members who follow the whole family follow it right away. Others can choose it on their
        profile.
      </p>
      <form method="post" class="card mt-6 grid max-w-2xl gap-5 p-4 sm:p-6">
        <BranchFields typed={data.typed} mistake={data.mistake} />
        <button type="submit" class="btn btn-primary justify-self-start">Add branch</button>
      </form>
    </AdminShell>
  </>
));
