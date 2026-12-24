import { AdminShell } from "@/components/AdminShell.tsx";
import { BranchFields } from "@/components/BranchFields.tsx";
import { ConfirmPopover } from "@/components/ConfirmPopover.tsx";
import { adminDenied, adminViewer } from "@/lib/admin_auth.ts";
import {
  branchesOf,
  type BranchInput,
  branchInput,
  branchPast,
  branchUse,
  counted,
  deleteBranch,
  deleteProblem,
  mergeBranch,
  updateBranch,
} from "@/lib/branches.ts";
import { getStore } from "@/lib/db.ts";
import type { Viewer } from "@/lib/model.ts";
import type { Store } from "@/lib/store.ts";
import { ValidationError } from "@/lib/validation.ts";
import { define } from "@/utils.ts";
import { HttpError, page } from "fresh";

async function branchPage(
  store: Store,
  viewer: Viewer,
  key: string,
  { typed, refused }: {
    typed?: BranchInput;
    /** Why something was refused, shown where its button is. */
    refused?: { action: string; reason: string };
  } = {},
) {
  const [groups, people, events, viewers, changes] = await Promise.all([
    store.listGroups(),
    store.listPeople(),
    store.listEvents(),
    store.listViewers(),
    store.listChanges(),
  ]);
  const branches = branchesOf(groups);
  const branch = branches.find((group) => group.key === key);
  // Also when another admin has just merged or deleted it.
  if (!branch) throw new HttpError(404, "Branch was not found. It may have been merged.");
  const { closing } = branch;
  const use = branchUse(key, { people, events, viewers });
  return page({
    viewer,
    branch,
    use,
    keepReason: deleteProblem(use, branchPast(key, { people, events, changes })),
    typed: typed ?? {
      label: branch.label,
      description: branch.description ?? "",
      color: branch.color,
    },
    refused: refused ?? null,
    /** Where it can go, except into one that is on its way out itself. */
    others: branches.filter((other) => other.key !== key && !other.closing),
    closingInto: closing && branches.find((other) => other.key === closing.into)?.label,
  }, { status: refused ? 400 : 200 });
}

export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await adminViewer(ctx.req, store);
    if (!viewer) return adminDenied();
    return await branchPage(store, viewer, ctx.url.searchParams.get("branch") ?? "");
  },
  async POST(ctx) {
    const store = await getStore();
    const viewer = await adminViewer(ctx.req, store);
    if (!viewer) return adminDenied();
    const key = ctx.url.searchParams.get("branch") ?? "";
    const form = await ctx.req.formData();
    const action = String(form.get("action") ?? "");
    const typed = action === "save" ? branchInput(form) : undefined;
    const done = (what: string) =>
      new Response(null, { status: 303, headers: { location: `/admin/groups/?done=${what}` } });
    try {
      if (typed) {
        await updateBranch(store, key, typed, viewer);
        return done("saved");
      }
      if (action === "merge") {
        await mergeBranch(store, key, String(form.get("into") ?? ""), viewer);
        return done("merged");
      }
      if (action === "delete") {
        await deleteBranch(store, key, viewer);
        return done("deleted");
      }
    } catch (error) {
      if (!(error instanceof ValidationError)) throw error;
      const refused = { action, reason: error.message };
      return await branchPage(store, viewer, key, { typed, refused });
    }
    throw new HttpError(400, "Unknown action.");
  },
});

export default define.page<typeof handlers>(({ data }) => {
  const { branch, use, others } = data;
  const contents = `${counted(use.people, "person", "people")} and ${counted(use.events, "event")}`;
  const refused = (action: string) =>
    data.refused?.action === action
      ? <p role="alert" class="mt-2 text-danger">{data.refused.reason}</p>
      : null;
  return (
    <>
      <title>{`${branch.label} | Family Calendar Admin`}</title>
      <AdminShell current="groups" viewerName={data.viewer.name} calendarUrl="/calendar/">
        <a
          href="/admin/groups/"
          class="inline-flex min-h-11 items-center font-medium text-accent-2 underline underline-offset-2"
        >
          All branches
        </a>
        <h1 class="mt-2 text-2xl font-semibold tracking-tight">{branch.label}</h1>
        <p class="mt-1 text-ink-2">{contents}</p>

        {branch.closing
          ? (
            <section class="card mt-6 max-w-2xl p-4 sm:p-6">
              <h2 class="text-lg font-semibold">
                {branch.closing.into === null
                  ? "Deleting this branch was interrupted"
                  : `Merging into "${data.closingInto ?? "another branch"}" was interrupted`}
              </h2>
              <p class="mt-1 text-ink-2">
                Nothing is lost, but nobody can be added here meanwhile. Finish it now.
              </p>
              {refused(branch.closing.into === null ? "delete" : "merge")}
              <form method="post" class="mt-4">
                {branch.closing.into === null
                  ? <input type="hidden" name="action" value="delete" />
                  : (
                    <>
                      <input type="hidden" name="action" value="merge" />
                      <input type="hidden" name="into" value={branch.closing.into} />
                    </>
                  )}
                <button type="submit" class="btn btn-primary">
                  {branch.closing.into === null ? "Finish deleting" : "Finish merging"}
                </button>
              </form>
            </section>
          )
          : (
            <>
              <form method="post" class="card mt-6 grid max-w-2xl gap-5 p-4 sm:p-6">
                <input type="hidden" name="action" value="save" />
                <BranchFields
                  typed={data.typed}
                  mistake={data.refused?.action === "save" ? data.refused.reason : undefined}
                />
                <button type="submit" class="btn btn-primary justify-self-start">Save</button>
              </form>

              <div class="card mt-6 max-w-2xl divide-y divide-line">
                <section class="px-4 py-5 sm:px-6">
                  <h2 class="font-semibold">Merge into another branch</h2>
                  {others.length
                    ? (
                      <>
                        <p class="mt-1 text-ink-2">
                          Moves {contents} to the branch you choose, and then removes{" "}
                          "{branch.label}". {use.followers > 0 &&
                            `${
                              counted(use.followers, "member")
                            } who picked "${branch.label}" by name ${
                              use.followers === 1 ? "follows" : "follow"
                            } the other branch instead, with everyone in it.`} It can't be undone.
                        </p>
                        {refused("merge")}
                        <div class="mt-3">
                          <ConfirmPopover
                            id="confirm-merge"
                            triggerClass="btn btn-ghost"
                            trigger="Merge"
                            message={`Where should ${contents} in "${branch.label}" go?`}
                            confirmLabel="Merge for good"
                          >
                            <input type="hidden" name="action" value="merge" />
                            <label class="grid w-full gap-1.5 font-medium">
                              Merge into
                              <select name="into" required class="input">
                                <option value="">Choose a branch</option>
                                {others.map((other) => (
                                  <option value={other.key}>{other.label}</option>
                                ))}
                              </select>
                            </label>
                          </ConfirmPopover>
                        </div>
                      </>
                    )
                    : <p class="mt-1 text-ink-2">There is no other branch to merge it into.</p>}
                </section>

                <section class="px-4 py-5 sm:px-6">
                  <h2 class="font-semibold">Delete</h2>
                  {refused("delete")}
                  {!others.length
                    ? (
                      <p class="mt-1 text-ink-2">
                        This is the only branch, and the family needs one.
                      </p>
                    )
                    : data.keepReason
                    ? <p class="mt-1 text-ink-2">{data.keepReason}</p>
                    : (
                      <>
                        <p class="mt-1 text-ink-2">
                          Nobody is in this branch, so deleting it hides no one.
                        </p>
                        <div class="mt-3">
                          <ConfirmPopover
                            id="confirm-delete"
                            triggerClass="btn btn-danger"
                            trigger="Delete the branch"
                            message={`Delete "${branch.label}"? It can't be undone.`}
                            confirmLabel="Delete the branch"
                          >
                            <input type="hidden" name="action" value="delete" />
                          </ConfirmPopover>
                        </div>
                      </>
                    )}
                </section>
              </div>
            </>
          )}
      </AdminShell>
    </>
  );
});
