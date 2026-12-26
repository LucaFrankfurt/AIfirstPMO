/**
 * Whether a task is in a saved view — the whole question, in one function.
 *
 * `passesFilters` in the kernel answers for everything a task carries itself.
 * It leaves out two things on purpose, the free text and the custom fields, and
 * says why; what was missing was the place that puts the three back together.
 * The task list had them together in a hook only a browser can reach, so the
 * server kept a translation of its own for the two readers outside the app, a
 * public link and a calendar feed — and a second translation of a filter knows
 * exactly as many questions as somebody last remembered to add.
 *
 * So there is one answer now, about one task at a time, and everybody asks it:
 * the list on the screen, the server for a set (`tasksMatching`), and whatever
 * has a single task in its hand.
 */
import type { FieldKind, Filters, ID, Task } from '../../kernel/registry/types.ts';
import { passesFilters, type FilterLookup } from '../../kernel/search/filters.ts';
import { matchesTerms, parseTerms } from '../../kernel/search/terms.ts';
import { fieldMatches } from './fields.ts';

/** What a view asks about that a task does not carry itself. */
export interface ViewLookup extends FilterLookup {
  /** The kind of a custom field, or nothing when there is no such field any more. */
  kindOf: (fieldId: ID) => FieldKind | undefined;
  /** The stored answer of one task to one field, as text on the wire. */
  answerTo: (taskId: ID, fieldId: ID) => string | null | undefined;
}

/**
 * A view's filters as a question that can be asked of many tasks.
 *
 * Handed back as a function because it runs over every task on every keystroke
 * in the filter box: the text is parsed and the fields are looked up once, not
 * once per row.
 */
export function viewFilter(filters: Filters, at: ViewLookup): (task: Task) => boolean {
  // The same grammar the search box reads, rather than one `includes` over a
  // lower-cased line. That is not a refinement: `prufen` did not find `prüfen`,
  // `des rev` did not find `Design review`, and `FEE 1` did not find `FEE-1`,
  // because every word had to be adjacent, in order and spelt exactly.
  //
  // One thing reads differently than it does on the search screen, and should:
  // there, a query of nothing but exclusions is not a search and answers
  // nothing. Here it is a filter over a list that already exists, so `-entwurf`
  // means the same as ticking a box would — the rows without it.
  const terms = parseTerms(filters.text ?? '');
  const fields: { id: ID; kind: FieldKind; wanted: string[] }[] = [];
  for (const [id, wanted] of Object.entries(filters.field ?? {})) {
    const kind = wanted?.length ? at.kindOf(id) : undefined;
    // A filter on a field that has since been deleted is ignored rather than
    // obeyed: it would silently hide everything.
    if (kind) fields.push({ id, kind, wanted });
  }

  return (task) => passesFilters(task, filters, at)
    && (!terms.length || matchesTerms(`${task.identifier} ${task.title} ${task.description ?? ''}`, terms))
    // Two fields are an AND; several answers to one are an OR, inside `fieldMatches`.
    && fields.every((field) => fieldMatches(field.kind, at.answerTo(task.id, field.id), field.wanted));
}
