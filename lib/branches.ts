/**
 * The branches of the family, as admins manage them: one at a time, so that two
 * admins can't undo each other's work. Keys are made here, never change and are
 * never shown.
 *
 * A branch goes away in steps, because people, events and members are records
 * of their own. First it is marked as closing, after which the store lets
 * nothing new be filed under it. Then it is emptied, and only then removed. If
 * that stops halfway, doing it again finishes the job.
 */

import { slug } from "./dates.ts";
import { GROUP_COLORS, nextFreeColor } from "./group_colors.ts";
import { newBranchKey } from "./groups.ts";
import {
  type FamilyEvent,
  type GroupInfo,
  isPersonalGroup,
  type Person,
  type RecordChange,
  type Viewer,
} from "./model.ts";
import { recordGroups } from "./records.ts";
import type { Store } from "./store.ts";
import { ValidationError } from "./validation.ts";

export interface BranchInput {
  label: string;
  description: string;
  /** A key from `GROUP_COLORS`; anything else counts as no choice. */
  color: string;
}

/** The fields of a branch as they came from a form. */
export function branchInput(form: FormData): BranchInput {
  const field = (name: string) => String(form.get(name) ?? "");
  return { label: field("label"), description: field("description"), color: field("color") };
}

/** "1 person", "2 people". */
export function counted(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** What is filed under a branch, and which members picked it by name. */
export interface BranchUse {
  people: number;
  events: number;
  followers: number;
}

export function branchesOf(groups: GroupInfo[]): GroupInfo[] {
  return groups.filter((group) => !isPersonalGroup(group));
}

export function branchUse(
  key: string,
  { people, events, viewers }: { people: Person[]; events: FamilyEvent[]; viewers: Viewer[] },
): BranchUse {
  return {
    people: people.filter((person) => person.affiliation === key).length,
    events: events.filter((event) => event.groups.includes(key)).length,
    followers: viewers.filter(({ follow }) => follow !== "all" && follow.includes(key)).length,
  };
}

/**
 * How many people and events that are not in a branch now have been. Their
 * history names it: the deleted ones can be brought back there.
 */
export function branchPast(
  key: string,
  { people, events, changes }: {
    people: Person[];
    events: FamilyEvent[];
    changes: RecordChange[];
  },
): number {
  const names = (record: Person | FamilyEvent | null) =>
    record !== null && recordGroups(record).includes(key);
  const now = new Set([...people, ...events].filter(names).map((record) => record.id));
  return new Set(
    changes
      .filter(({ id, before, after }) => !now.has(id) && (names(before) || names(after)))
      .map(({ id }) => id),
  ).size;
}

/** Why a branch can't be deleted, or null when nothing is lost by it. */
export function deleteProblem({ people, events }: BranchUse, past: number): string | null {
  if (people || events) {
    const contents = `${counted(people, "person", "people")} and ${counted(events, "event")}`;
    return `Only an empty branch can be deleted. This one has ${contents}. ` +
      "Merge it into another branch instead.";
  }
  if (past) {
    return `It is empty now, but ${counted(past, "person or event", "people or events")} used to ` +
      "be here, and can be brought back as long as the history is kept. Merge it into another " +
      "branch instead, and nothing is lost.";
  }
  return null;
}

function findBranch(groups: GroupInfo[], key: string): GroupInfo {
  const branch = branchesOf(groups).find((group) => group.key === key);
  if (!branch) throw new ValidationError("That branch no longer exists.");
  return branch;
}

/** The fields of `input`, checked against the branches other than `key`. */
function checked(input: BranchInput, groups: GroupInfo[], key?: string) {
  const label = input.label.trim();
  if (!label) throw new ValidationError("Give the branch a name.");
  const same = branchesOf(groups).find((group) =>
    group.key !== key && slug(group.label) === slug(label)
  );
  if (same) throw new ValidationError(`There is already a branch called "${same.label}".`);
  return {
    label,
    description: input.description.trim() || undefined,
    color: GROUP_COLORS.find((color) => color.key === input.color)?.key,
  };
}

function record(
  store: Store,
  admin: Viewer,
  action: string,
  detail: string,
  groups: string[],
): Promise<void> {
  const at = new Date().toISOString();
  return store.appendAudit({ at, actor: admin.name, action, detail, groups });
}

export async function createBranch(
  store: Store,
  input: BranchInput,
  admin: Viewer,
): Promise<GroupInfo> {
  let branch!: GroupInfo;
  await store.updateGroups((groups) => {
    const { label, description, color } = checked(input, groups);
    branch = {
      key: newBranchKey(label, groups),
      label,
      color: color ?? nextFreeColor(branchesOf(groups).map((group) => group.color)),
      description,
    };
    return [...groups, branch];
  });
  await record(store, admin, "create_group", `Created branch "${branch.label}"`, [branch.key]);
  return branch;
}

/** Change the name, description and colour of one branch. The others are left as they are. */
export async function updateBranch(
  store: Store,
  key: string,
  input: BranchInput,
  admin: Viewer,
): Promise<void> {
  let before!: GroupInfo;
  let label = "";
  await store.updateGroups((groups) => {
    before = findBranch(groups, key);
    const { color, ...fields } = checked(input, groups, key);
    label = fields.label;
    const next = { ...before, ...fields, color: color ?? before.color };
    return groups.map((group) => group.key === key ? next : group);
  });
  const detail = before.label === label
    ? `Changed branch "${label}"`
    : `Renamed branch "${before.label}" to "${label}"`;
  await record(store, admin, "update_group", detail, [key]);
}

/**
 * Mark a branch as going away, to be merged into `into` or, for null, deleted.
 * Everything that could leave the family without a branch is refused here, in
 * one step, so it holds when two admins act at the same moment.
 */
async function closeBranch(store: Store, key: string, into: string | null): Promise<GroupInfo[]> {
  const written = await store.updateGroups((groups) => {
    const branch = findBranch(groups, key);
    if (into !== null) {
      if (!into || into === key) {
        throw new ValidationError("Choose another branch to merge it into.");
      }
      const target = findBranch(groups, into);
      if (target.closing) {
        throw new ValidationError(`"${target.label}" is on its way out itself. Choose another.`);
      }
    }
    const underway = branch.closing?.into;
    if (underway && underway !== into) {
      const target = groups.find((group) => group.key === underway);
      throw new ValidationError(
        `It is already being merged into "${target?.label}". Finish that first.`,
      );
    }
    const incoming = groups.find((group) => group.closing?.into === key);
    if (incoming) {
      throw new ValidationError(`"${incoming.label}" is being merged into it. Finish that first.`);
    }
    if (!branchesOf(groups).some((group) => group.key !== key && !group.closing)) {
      throw new ValidationError("This is the only branch, and the family needs one.");
    }
    return groups.map((group) => group.key === key ? { ...group, closing: { into } } : group);
  });
  return written!;
}

/** Replace a branch with another where members picked it by name; for null, just remove it. */
async function moveFollowers(store: Store, from: string, into: string | null): Promise<void> {
  for (const viewer of await store.listViewers()) {
    await store.updateViewer(viewer.id, (current) => {
      const { follow } = current;
      if (follow === "all" || !follow.includes(from)) return null;
      const next = follow.flatMap((key) => key !== from ? key : into ?? []);
      return { ...current, follow: [...new Set(next)].sort() };
    });
  }
}

/**
 * Move everyone and everything in one branch to another, and remove the first.
 * Those who followed it by name follow the other instead. Earlier versions of
 * people and events move too, so what was deleted can still be brought back.
 */
export async function mergeBranch(
  store: Store,
  from: string,
  into: string,
  admin: Viewer,
): Promise<void> {
  const groups = await closeBranch(store, from, into);
  const [branch, target] = [from, into].map((key) => findBranch(groups, key));
  const { people, events } = branchUse(from, {
    people: await store.listPeople(),
    events: await store.listEvents(),
    viewers: [],
  });
  // Before anything moves, so that a merge that stops halfway is on record too.
  await record(
    store,
    admin,
    "merge_group",
    `Merged branch "${branch.label}" into "${target.label}" ` +
      `(${counted(people, "person", "people")}, ${counted(events, "event")})`,
    [from, into],
  );

  const movePerson = (person: Person): Person =>
    person.affiliation === from ? { ...person, affiliation: into } : person;
  await store.rewritePeople(movePerson, (change) => ({
    ...change,
    before: change.before && movePerson(change.before),
    after: change.after && movePerson(change.after),
  }));
  const moveEvent = (event: FamilyEvent): FamilyEvent => ({
    ...event,
    groups: [...new Set(event.groups.map((key) => key === from ? into : key))],
  });
  await store.rewriteEvents(moveEvent, (change) => ({
    ...change,
    before: change.before && moveEvent(change.before),
    after: change.after && moveEvent(change.after),
  }));
  await moveFollowers(store, from, into);
  await store.updateGroups((current) => current.filter((group) => group.key !== from));
}

/** Delete a branch that nobody and nothing is or has been in. */
export async function deleteBranch(store: Store, key: string, admin: Viewer): Promise<void> {
  const branch = findBranch(await closeBranch(store, key, null), key);
  // Counted after closing, so nothing can be added between this and the removal.
  const [people, events, viewers, changes] = await Promise.all([
    store.listPeople(),
    store.listEvents(),
    store.listViewers(),
    store.listChanges(),
  ]);
  const problem = deleteProblem(
    branchUse(key, { people, events, viewers }),
    branchPast(key, { people, events, changes }),
  );
  if (problem) {
    await store.updateGroups((groups) =>
      groups.map((group) => {
        if (group.key !== key || group.closing?.into !== null) return group;
        const { closing: _, ...open } = group;
        return open;
      })
    );
    throw new ValidationError(problem);
  }
  await moveFollowers(store, key, null);
  await store.updateGroups((groups) =>
    groups.filter((group) => group.key !== key || group.closing?.into !== null)
  );
  await record(store, admin, "delete_group", `Deleted branch "${branch.label}"`, [key]);
}
