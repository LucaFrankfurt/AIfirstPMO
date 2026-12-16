/**
 * The order somebody's own open work is read in: soonest due first, undated
 * last, then the more urgent, then by title.
 *
 * One comparator for the dashboard's task tiles and `my_work`, so an assistant
 * reading a tile through the tool gets its lines in the tile's order. Before
 * it, `my_work` broke ties with `ORDER BY priority` — the priority as a word,
 * which put `urgent` after `none` — and the tile broke them by title.
 */
import { PRIORITIES, type Priority } from '../../kernel/registry/types.ts';

const rank = (priority: Priority | string | null | undefined): number => {
  const at = PRIORITIES.indexOf(priority as Priority);
  return at < 0 ? PRIORITIES.length : at;
};

export const byDueDate = (
  a: { due_date?: string | null; priority?: Priority | string | null; title?: string | null },
  b: { due_date?: string | null; priority?: Priority | string | null; title?: string | null },
): number => {
  if ((a.due_date ?? null) !== (b.due_date ?? null)) {
    if (!a.due_date) return 1;
    if (!b.due_date) return -1;
    return a.due_date < b.due_date ? -1 : 1;
  }
  return rank(a.priority) - rank(b.priority) || String(a.title ?? '').localeCompare(String(b.title ?? ''));
};
