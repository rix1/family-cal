import { groupBrief, resolveAffiliation } from "@/lib/groups.ts";
import { memberApi } from "@/lib/member_api.ts";
import type { Person } from "@/lib/model.ts";
import { addPerson, deletePerson, type PersonInput, updatePerson } from "@/lib/people.ts";
import type { Store } from "@/lib/store.ts";
import { viewPeople } from "@/lib/view_data.ts";
import { define } from "@/utils.ts";

interface Body {
  id: string;
  person: PersonInput;
}

async function answer(
  store: Store,
  target: Awaited<ReturnType<typeof resolveAffiliation>>,
  saved: { person: Person; change: number | null },
) {
  return {
    ...saved,
    people: await viewPeople(store, target.viewer),
    group: await groupBrief(store, target),
  };
}

/**
 * One person at a time. The answer has `change`, which `/api/changes` takes to
 * undo it; `people`, everyone the viewer sees afterwards, since a save can
 * change or add relatives too; and `group` when the person was filed under a
 * group the page may not know yet.
 */
export const handler = define.handlers({
  PUT: (ctx) =>
    memberApi<Body>(ctx, async ({ store, viewer, body: { person = {} }, scope }) => {
      const target = await resolveAffiliation(store, viewer, person.affiliation, scope);
      const input = { ...person, affiliation: target.key };
      const { record, change } = await addPerson(store, input, target.viewer, scope);
      return answer(store, target, { person: record, change });
    }),
  /** Fields left out stay as they are, so two people can change different things at once. */
  PATCH: (ctx) =>
    memberApi<Body>(ctx, async ({ store, viewer, body: { id = "", person = {} }, scope }) => {
      const target = await resolveAffiliation(store, viewer, person.affiliation, scope);
      const input = { ...person, affiliation: target.key };
      const { record, change } = await updatePerson(store, id, input, target.viewer, scope);
      return answer(store, target, { person: record, change });
    }),
  DELETE: (ctx) =>
    memberApi<Body>(ctx, async ({ store, viewer, body: { id = "" }, scope }) => {
      const { change } = await deletePerson(store, id, viewer, scope);
      return { change, people: await viewPeople(store, viewer) };
    }),
});
