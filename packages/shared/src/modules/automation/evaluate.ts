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

/** Whether any of the rule's conditions holds. None at all is "always". */
export const meetsAny = (task: Task, conditions: Filters[], at: ViewLookup): boolean =>
  !conditions.length || conditions.some((filters) => askable(filters, at) && viewFilter(filters, at)(task));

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
