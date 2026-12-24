import { AdminShell } from "@/components/AdminShell.tsx";
import { MemberFields, type MemberMistakes, memberMistakes } from "@/components/MemberFields.tsx";
import { visibleGroups } from "@/lib/access.ts";
import { adminDenied, adminViewer } from "@/lib/admin_auth.ts";
import { getStore } from "@/lib/db.ts";
import { createMember, followFromForm } from "@/lib/members.ts";
import { type GroupInfo, isPersonalGroup } from "@/lib/model.ts";
import { ValidationError } from "@/lib/validation.ts";
import { define } from "@/utils.ts";
import { page } from "fresh";

export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await adminViewer(ctx.req, store);
    if (!viewer) return adminDenied();
    const groups = visibleGroups(await store.listGroups());
    const branches = groups.filter((group) => !isPersonalGroup(group)).map((group) => group.key);
    return page({
      viewer,
      groups,
      typed: { name: "", email: "", whole: true, groups: branches, isAdmin: false },
      mistakes: {} as MemberMistakes,
    });
  },
  async POST(ctx) {
    const store = await getStore();
    const viewer = await adminViewer(ctx.req, store);
    if (!viewer) return adminDenied();
    const form = await ctx.req.formData();
    const groups = visibleGroups(await store.listGroups());
    const { follow, followLists } = followFromForm(form);
    const typed = {
      name: String(form.get("name") ?? ""),
      email: String(form.get("email") ?? ""),
      whole: follow === "all",
      groups: [...form.getAll("groups").map(String), ...followLists],
      isAdmin: form.get("isAdmin") === "on",
    };
    try {
      const member = await createMember(
        store,
        { name: typed.name, email: typed.email, isAdmin: typed.isAdmin, follow, followLists },
        viewer.name,
      );
      return new Response(null, {
        status: 303,
        headers: { location: `/admin/viewers/${member.id}?done=created` },
      });
    } catch (error) {
      if (!(error instanceof ValidationError)) throw error;
      return page({ viewer, groups, typed, mistakes: memberMistakes(error) }, { status: 400 });
    }
  },
});

function Box(
  props: {
    type: "checkbox" | "radio";
    name: string;
    value: string;
    checked: boolean;
    label: string;
  },
) {
  const { label, ...input } = props;
  return (
    <label class="flex min-h-11 items-center gap-2">
      <input {...input} class="size-5 shrink-0 accent-accent" />
      <span>{label}</span>
    </label>
  );
}

export default define.page<typeof handlers>(({ data }) => {
  const lists = data.groups.filter(isPersonalGroup);
  // Read by `followFromForm`, like the choices members see (GroupPicker).
  const boxes = (name: string, groups: GroupInfo[]) =>
    groups.map(({ key, label }) => (
      <Box
        type="checkbox"
        name={name}
        value={key}
        checked={data.typed.groups.includes(key)}
        label={label}
      />
    ));
  return (
    <>
      <title>New member | Family Calendar Admin</title>
      <AdminShell current="viewers" viewerName={data.viewer.name} calendarUrl="/calendar/">
        <a
          href="/admin/viewers/"
          class="inline-flex min-h-11 items-center font-medium text-accent-2 underline underline-offset-2"
        >
          All members
        </a>
        <h1 class="mt-2 text-2xl font-semibold tracking-tight">New member</h1>
        <p class="mt-1 max-w-2xl text-ink-2">
          Afterwards you can make them a personal link to sign in with. To let people sign up
          themselves, use an{" "}
          <a href="/admin/invites/" class="font-medium text-accent-2 underline underline-offset-2">
            invite
          </a>{" "}
          instead.
        </p>
        <form method="post" class="card mt-6 grid max-w-2xl gap-5 p-4 sm:p-6">
          <MemberFields
            typed={data.typed}
            mistakes={data.mistakes}
            emailHint="With an email address they can sign in without help from you."
          />
          <fieldset>
            <legend class="font-medium">What they follow</legend>
            <p class="mt-1 text-sm text-ink-3">They can change this on their profile.</p>
            <div class="group/follow mt-2">
              <Box
                type="radio"
                name="family"
                value="all"
                checked={data.typed.whole}
                label="The whole family, also branches that are added later"
              />
              <Box
                type="radio"
                name="family"
                value="some"
                checked={!data.typed.whole}
                label="Only some branches"
              />
              <div class="ml-7 grid gap-x-4 group-has-[[name=family][value=all]:checked]/follow:hidden sm:grid-cols-2">
                {boxes("groups", data.groups.filter((group) => !isPersonalGroup(group)))}
              </div>
              {lists.length > 0 && (
                <>
                  <p class="mt-3 font-medium">Shared lists</p>
                  <div class="grid gap-x-4 sm:grid-cols-2">{boxes("lists", lists)}</div>
                </>
              )}
            </div>
          </fieldset>
          <label class="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              name="isAdmin"
              checked={data.typed.isAdmin}
              class="size-5 shrink-0 accent-accent"
            />
            <span>Administrator: manages members, branches, invites and the newsletter</span>
          </label>
          <button type="submit" class="btn btn-primary justify-self-start">Add member</button>
        </form>
      </AdminShell>
    </>
  );
});
