/**
 * What a list of steps would do to one task.
 *
 * Pure, and shared, because it has two hands. A button is ordinary local edits:
 * the browser plans it, applies it as the person who pressed it, offline
 * included, and can put every value back. A rule runs on the server. If each
 * worked out for itself what "assign the lead if nobody is on it" comes to,
 * the button and the rule with the same three steps would one day differ, and
 * nobody would look for the reason here.
 *
 * It answers with values, not with writes: where the task goes, which fields
 * change to what, and which steps are left for whoever can do them. "Try it"
 * is this same answer, shown and thrown away.
 */
import type { AssignHow, RuleStep } from '../../kernel/registry/rules.ts';
import type { ColumnNeed, ID, ISODate, Recipient, StateGroup, Task } from '../../kernel/registry/types.ts';
import { addDays } from '../planning/schedule.ts';
import type { Scoped } from '../work/relocate.ts';

export interface PlanContext {
  /** The people a list of selectors comes to, already without anybody who could not open the task. */
  people: (who: Recipient[], task: Task) => ID[];
  /** The day it runs, as a due date counts it. */
  today: ISODate;
  /**
   * What the task is wearing once it is filed in this project; null where it
   * may not go. Asked with the task as the steps before have left it: the
   * label one of them has just added goes along like any other.
   */
  landing: (project: ID, task: Task) => Scoped | null;
  /** The column this id means in this project: itself, or the one called the same. */
  column: (project: ID, state: ID) => ID | null;
  /** The first column of this kind in this project, in the order the board shows them. */
  first: (project: ID, group: StateGroup) => ID | null;
  /** The label this id means in this project, the same way. */
  label: (project: ID, label: ID) => ID | null;
  /** The label a typed word names in this project. */
  labelNamed: (project: ID, word: string) => ID | null;
  /** Whether this run may still move the task. A chain of rules moves one at most once. */
  mayMove?: boolean;
  /** What keeps the task, as it would be, out of the column it would be in. Empty when nothing does. */
  missing?: (task: Task) => ColumnNeed[];
}

/** Why a step came to nothing. */
export const STEP_SKIPS = ['moved', 'no_column', 'no_access', 'outside', 'already', 'somebody', 'nobody', 'no_label', 'no_word', 'needs'] as const;
export type StepSkip = (typeof STEP_SKIPS)[number];

/**
 * The reasons that are a step working as it was written.
 *
 * "Put the lead on it if nobody is" on a task somebody has is no shortfall, and
 * neither is a title without a `[word]`. Every other reason is something the
 * rule was there to do and did not: a run with one of those is not said as a
 * success, by whichever screen says it.
 */
const AS_WRITTEN: ReadonlySet<string> = new Set<StepSkip | 'known'>(['already', 'somebody', 'no_word', 'known']);
export const fellShort = (why: string): boolean => !AS_WRITTEN.has(why);

export interface Plan {
  /** Set when the task changes projects: the project, and what it wears there. */
  project: { id: ID; landing: Scoped } | null;
  /** Fields that change, with the value they end on. Never holds one that stays the same. */
  patch: Partial<Task>;
  /** Steps that are not an edit of this task: a message, a comment, another task, a call. */
  rest: { index: number; step: RuleStep }[];
  /** `needs` says what the column asked for, where that is why. */
  skipped: { index: number; why: StepSkip; needs?: ColumnNeed[] }[];
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** One `[word]` at the start of a title, and what is left behind it. */
const PREFIX = /^\s*\[([^[\]]{1,40})\]\s*/;

/**
 * Read the leading `[words]` of a title that name a label.
 *
 * `[Calendoora][Legal] Contract` in a project with a label "Legal" keeps the
 * word nobody has a label for and takes the one somebody has.
 */
export function titleLabels(title: string, named: (word: string) => ID | null): { title: string; labels: ID[] } {
  const labels: ID[] = [];
  let kept = '';
  let rest = title;
  for (let match = PREFIX.exec(rest); match; match = PREFIX.exec(rest)) {
    const label = named(match[1].trim());
    if (label) labels.push(label);
    else kept += `[${match[1]}]`;
    rest = rest.slice(match[0].length);
  }
  // A title that is nothing but its prefix keeps it: an empty title names nothing.
  if (!labels.length || !rest.trim()) return { title, labels };
  return { title: kept ? `${kept} ${rest}` : rest, labels };
}

/**
 * The plan, or the one without its move when the column will not have the task.
 *
 * Asked of the task as it ends up and not as it stood when the move came
 * round: a rule that moves a task to "In Progress" and then puts somebody on it
 * has brought what the column asks for, in whichever order it says so.
 */
export function planSteps(steps: readonly RuleStep[], task: Task, at: PlanContext): Plan {
  const plan = walk(steps, task, at);
  if (plan.patch.state_id === undefined && !plan.project) return plan;
  const needs = at.missing?.({ ...task, ...plan.patch, ...(plan.project ? { project_id: plan.project.id } : {}) }) ?? [];
  if (!needs.length) return plan;
  const stays = walk(steps, task, { ...at, mayMove: false });
  const moved = new Set(plan.skipped.map((entry) => `${entry.index}:${entry.why}`));
  return {
    ...stays,
    skipped: stays.skipped.map((entry) => (entry.why === 'moved' && !moved.has(`${entry.index}:moved`) ? { ...entry, why: 'needs', needs } : entry)),
  };
}

function walk(steps: readonly RuleStep[], task: Task, at: PlanContext): Plan {
  const now: Task = { ...task };
  const plan: Plan = { project: null, patch: {}, rest: [], skipped: [] };
  const skip = (index: number, why: StepSkip) => plan.skipped.push({ index, why });
  let mayMove = at.mayMove ?? true;

  const assign = (index: number, how: AssignHow, who: Recipient[]) => {
    const present = now.assignees ?? [];
    if (how === 'if_nobody' && present.length) return skip(index, 'somebody');
    const people = at.people(who, now);
    if (!people.length) return skip(index, 'nobody');
    const next = how === 'replace' ? people : [...present, ...people.filter((id) => !present.includes(id))];
    if (same(next, present)) return skip(index, 'already');
    now.assignees = next;
  };

  steps.forEach((step, index) => {
    switch (step.do) {
      case 'move': {
        const project = step.project || now.project_id;
        const elsewhere = project !== now.project_id;
        const landing = elsewhere ? at.landing(project, now) : null;
        if (elsewhere && !landing) return skip(index, 'no_access');
        const state = step.state ? at.column(project, step.state) : step.group ? at.first(project, step.group) : landing?.state_id ?? null;
        if (!state) return skip(index, 'no_column');
        if (!elsewhere && state === now.state_id) return skip(index, 'already');
        if (!mayMove) return skip(index, 'moved');
        if (landing) {
          Object.assign(now, landing, { project_id: project });
          plan.project = { id: project, landing };
        }
        now.state_id = state;
        mayMove = false;
        return undefined;
      }
      case 'assign': return assign(index, step.how, step.who);
      case 'review': {
        // Somebody who did not do the work: a review of one's own is no review.
        const [reviewer] = at.people(step.who, now).filter((id) => !(now.assignees ?? []).includes(id));
        if (!reviewer) return skip(index, 'nobody');
        if (now.reviewer_id === reviewer) return skip(index, 'already');
        now.reviewer_id = reviewer;
        return undefined;
      }
      case 'priority':
        if (now.priority === step.to) return skip(index, 'already');
        now.priority = step.to;
        return undefined;
      case 'due': {
        const due = step.in_days === null ? null : addDays(at.today, step.in_days);
        if (same(due, now.due_date)) return skip(index, 'already');
        now.due_date = due;
        return undefined;
      }
      case 'label': {
        const known = (ids: ID[] | undefined) => (ids ?? []).map((id) => at.label(now.project_id, id)).filter((id): id is ID => !!id);
        const add = known(step.add);
        if (step.add?.length && !add.length && !step.remove?.length) return skip(index, 'no_label');
        const gone = new Set(known(step.remove));
        const next = [...new Set([...(now.labels ?? []), ...add])].filter((id) => !gone.has(id));
        if (same(next, now.labels)) return skip(index, 'already');
        now.labels = next;
        return undefined;
      }
      case 'label_prefix': {
        const read = titleLabels(now.title, (word) => at.labelNamed(now.project_id, word));
        if (!read.labels.length) return skip(index, 'no_word');
        now.labels = [...new Set([...(now.labels ?? []), ...read.labels])];
        now.title = read.title;
        return undefined;
      }
      case 'archive':
        if (now.archived) return skip(index, 'already');
        now.archived = 1;
        return undefined;
      case 'set':
        Object.assign(now, step.patch);
        return undefined;
      default:
        plan.rest.push({ index, step });
        return undefined;
    }
  });

  for (const field of PLANNED) {
    if (!same(now[field], task[field])) (plan.patch as Record<string, unknown>)[field] = now[field];
  }
  return plan;
}

/** Every field a step can change, `project_id` apart: that one is `plan.project`. */
const PLANNED = [
  'title', 'state_id', 'priority', 'assignees', 'labels', 'cycle_id', 'module_id', 'estimate', 'due_date', 'archived', 'reviewer_id',
] as const satisfies readonly (keyof Task)[];
