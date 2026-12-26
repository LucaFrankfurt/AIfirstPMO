/**
 * Conditions on their way out of the builder.
 *
 * Apart from the lines that draw them, which are JSX the test runner does not
 * load: what is left out of a rule is worth a test of its own.
 */
import type { RuleCondition } from '@kolibri/shared';

type Lists = Record<string, unknown[] | undefined>;
const chosen = (lists: object | undefined): [string, unknown[]][] =>
  Object.entries((lists ?? {}) as Lists).filter((entry): entry is [string, unknown[]] => !!entry[1]?.length);

/** Lines nobody finished left out: an empty list matches nothing in one place and everything in another. */
export function tidy(conditions: RuleCondition[]): RuleCondition[] {
  return conditions.map((filters) => {
    const next: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(filters)) {
      if (key === 'not' || key === 'field') {
        const lists = chosen(value as object);
        if (lists.length) next[key] = Object.fromEntries(lists);
      } else if (Array.isArray(value) ? value.length : key === 'text' ? String(value).trim() : value !== undefined) next[key] = value;
    }
    return next as RuleCondition;
  }).filter((filters) => Object.keys(filters).length);
}
