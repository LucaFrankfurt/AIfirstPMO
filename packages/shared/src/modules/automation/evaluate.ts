/**
 * Whether a task answers a rule's conditions, and which one it did not.
 *
 * The conditions are the task list's own filters, read by the task list's own
 * function. A rule and a saved view that both say "urgent, and nobody on it"
 * therefore mean one thing — the two screens that both claimed to filter work
 * once disagreed because each read `Filters` by hand.
 *
 * A rule may hold several, any one of which is enough. That is the "or" the
 * filter language refuses on purpose, kept outside it.
 */
import { fold } from '../../kernel/search/terms.ts';
import type { Filters, ID, Task } from '../../kernel/registry/types.ts';
import { readFieldValue } from '../work/fields.ts';
import { viewFilter, type ViewLookup } from '../work/view-filter.ts';

/** One condition, and whether this task meets it. */
export interface Checked {
  key: string;
  /** The condition on its own, for whoever puts it into words. */
  filter: Filters;
  ok: boolean;
}

function split(filters: Filters): { key: string; filter: Filters }[] {
  const out: { key: string; filter: Filters }[] = [];
  const has = (value: unknown): boolean => value !== undefined && value !== null && value !== '' && (!Array.isArray(value) || value.length > 0);
  for (const [key, value] of Object.entries(filters)) {
    if (key === 'not') {
      for (const [inner, ids] of Object.entries(filters.not ?? {})) if (has(ids)) out.push({ key: `not.${inner}`, filter: { not: { [inner]: ids } } });
    } else if (key === 'field') {
      for (const [id, answers] of Object.entries(filters.field ?? {})) if (has(answers)) out.push({ key: `field.${id}`, filter: { field: { [id]: answers } } });
    } else if (has(value)) out.push({ key, filter: { [key]: value } });
  }
  return out;
}

/**
 * Whether every question in it can still be asked.
 *
 * A saved view drops a filter on a field that has been deleted, because it
 * would otherwise silently hide everything. A rule must not: "archive it, only
 * if the customer is ACME" without its condition archives every task there is.
 */
const askable = (filters: Filters, at: ViewLookup): boolean => Object.keys(filters.field ?? {}).every((id) => !!at.kindOf(id));

/** Every condition of one `Filters`, answered separately. */
export function checkFilters(task: Task, filters: Filters, at: ViewLookup): Checked[] {
  return split(filters).map(({ key, filter }) => ({ key, filter, ok: askable(filter, at) && viewFilter(filter, at)(task) }));
}

/**
 * What the task had where a condition asked for something else: the same
 * question with the task's own answer in it. Null where the answer is only the
 * other half of a yes or no, which the condition has said already.
 *
 * For the log. "Only if its priority is urgent" leaves whoever looks there with
 * the next question, and by the time they look the task may say something else.
 */
export function insteadOf(task: Task, filter: Filters, at: ViewLookup): Filters | null {
  const [key] = Object.keys(filter.not ?? filter);
  const some = (ids: readonly ID[] | undefined): ID[] => (ids?.length ? [...ids] : ['']);
  switch (key) {
    case 'state': return task.state_id ? { state: [task.state_id] } : null;
    case 'group': {
      const group = at.groupOf(task.state_id ?? '');
      return group ? { group: [group] } : null;
    }
    case 'priority': return { priority: [task.priority] };
    case 'assignee': return { assignee: some(task.assignees) };
    case 'label': return { label: some(task.labels) };
    case 'cycle': return { cycle: [task.cycle_id ?? ''] };
    case 'module': return { module: [task.module_id ?? ''] };
    case 'project': return { project: [task.project_id] };
    case 'created_by': return task.created_by ? { created_by: [task.created_by] } : null;
    case 'reviewer': return { reviewer: [task.reviewer_id ?? ''] };
    case 'field': {
      const [id] = Object.keys(filter.field ?? {});
      const kind = at.kindOf(id);
      if (!kind || kind === 'checkbox') return null;
      const answer = readFieldValue(kind, at.answerTo(task.id, id)) as unknown;
      return { field: { [id]: Array.isArray(answer) ? some(answer.map(String)) : [String(answer ?? '')] } };
    }
    default: return null;
  }
}

/** Whether any of a rule's conditions holds, as a question to ask of many tasks. None at all is "always". */
export function meeting(conditions: Filters[], at: ViewLookup): (task: Task) => boolean {
  if (!conditions.length) return () => true;
  const asked = conditions.filter((filters) => askable(filters, at)).map((filters) => viewFilter(filters, at));
  return (task) => asked.some((holds) => holds(task));
}

export const meetsAny = (task: Task, conditions: Filters[], at: ViewLookup): boolean => meeting(conditions, at)(task);

/**
 * Ids that stand for their names, spelt out for one project.
 *
 * In a rule for the whole workspace "the column To Be Reviewed" was picked in
 * one project and has to mean the one called the same in the next. `alike`
 * answers with every id this project knows by that name; an id with no
 * namesake stays as it is and matches nothing here, which is right.
 */
export function widen(filters: Filters, alike: (kind: 'state' | 'label', id: ID) => ID[]): Filters {
  const spell = (kind: 'state' | 'label', ids: ID[] | undefined): ID[] | undefined =>
    ids && [...new Set(ids.flatMap((id) => (id === '' ? [id] : [id, ...alike(kind, id)])))];
  const out: Filters = { ...filters };
  if (filters.state) out.state = spell('state', filters.state);
  if (filters.label) out.label = spell('label', filters.label);
  if (filters.not) {
    out.not = { ...filters.not };
    if (filters.not.state) out.not.state = spell('state', filters.not.state);
    if (filters.not.label) out.not.label = spell('label', filters.not.label);
  }
  return out;
}

/** A name without the differences nobody means: case, accents, a space at the end. */
export const nameKey = (name: string | null | undefined): string => fold(name ?? '').trim();

/** Whether two names are the same word to whoever typed them. */
export const sameName = (a: string | null | undefined, b: string | null | undefined): boolean =>
  !!a && !!b && nameKey(a) === nameKey(b);
