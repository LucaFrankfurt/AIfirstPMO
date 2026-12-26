/**
 * Conditions on their way out of the builder.
 *
 * Apart from the lines that draw them, which are JSX the test runner does not
 * load: what is left out of a rule is worth a test of its own.
 */
import type { Filters } from '@kolibri/shared';

type Lists = Record<string, unknown[] | undefined>;
const chosen = (lists: object | undefined): [string, unknown[]][] =>
  Object.entries((lists ?? {}) as Lists).filter((entry): entry is [string, unknown[]] => !!entry[1]?.length);

/** Lines nobody finished left out: an empty list matches nothing in one place and everything in another. */
export function tidy(conditions: Filters[]): Filters[] {
  return conditions.map((filters) => {
    const next: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(filters)) {
      if (key === 'not' || key === 'field') {
        const lists = chosen(value as object);
        if (lists.length) next[key] = Object.fromEntries(lists);
      } else if (Array.isArray(value) ? value.length : key === 'text' ? String(value).trim() : value !== undefined) next[key] = value;
    }
    return next as Filters;
  }).filter((filters) => Object.keys(filters).length);
}

/**
 * Whether a line is there with nothing chosen on it.
 *
 * Saving without it would be the worst of the three things that could happen:
 * "only if its label is …" with the label forgotten becomes a rule for every
 * task, and nobody finds out until it has run.
 */
export const unfinished = (conditions: Filters[]): boolean => conditions.some((filters) =>
  Object.entries(filters).some(([key, value]) => {
    if (key === 'not' || key === 'field') return Object.values((value ?? {}) as Lists).some((list) => !list?.length);
    return Array.isArray(value) ? !value.length : key === 'text' && !String(value).trim();
  }));
