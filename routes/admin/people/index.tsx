import { AdminShell } from "@/components/AdminShell.tsx";
import { Editor } from "@/islands/Editor.tsx";
import { adminDenied, adminViewer } from "@/lib/admin_auth.ts";
import { othersPrivateKeys } from "@/lib/access.ts";
import { getStore } from "@/lib/db.ts";
import { visiblePeople } from "@/lib/relations.ts";
import { define } from "@/utils.ts";
import { page } from "fresh";

export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await adminViewer(ctx.req, store);
    if (!viewer) return adminDenied();
    const [groups, people] = await Promise.all([store.listGroups(), store.listPeople()]);
    const hidden = othersPrivateKeys(viewer, groups);
    return page({
      groups: groups.filter((group) => !hidden.has(group.key)),
      people: visiblePeople(people, (person) => !hidden.has(person.affiliation)),
      viewer,
      focusPersonId: ctx.url.searchParams.get("person") ?? "",
    });
  },
});

export default define.page<typeof handlers>(({ data }) => (
  <>
    <title>People | Family Calendar Admin</title>
    <AdminShell
      current="people"
      viewerName={data.viewer.name}
      calendarUrl="/calendar/"
    >
      <Editor
        groups={data.groups}
        people={data.people}
        viewerName={data.viewer.name}
        calendarUrl="/calendar/"
        saveUrl="/api/people"
        focusPersonId={data.focusPersonId}
        embedded
      />
    </AdminShell>
  </>
));
