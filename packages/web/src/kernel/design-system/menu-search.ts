/**
 * What a search leaves of a menu that has drawers in it.
 *
 * Typing is the one gesture that should not have to know where something was
 * filed. Somebody who knows a label is called "Bug" should find it by typing
 * `bug`, not by remembering that labels moved into a drawer — so a query
 * flattens the menu: every row that matches comes back at the top level, and
 * the drawer it came out of is written beside it, because eight workspaces'
 * worth of "Bug" are eight different labels and the only thing telling them
 * apart is where each one lives.
 *
 * `parseTerms`/`matchesTerms` and not `toLowerCase().includes()`, for the
 * reason the rest of the app uses them: `jorg` has to find "Jörg Müller", and
 * "muller jorg" has to find him too. The hint is searched along with the label
 * — on a flattened row that hint is the project's name, which is the only way
 * `bug website` can mean the one you want.
 *
 * No React here on purpose: this is the part worth testing.
 */
import { fold, matchesTerms, type SearchTerm } from '@kolibri/shared';

export interface SearchableItem {
  id: string;
  label: unknown;
  hint?: string;
  /** Not looked for: there whatever is typed. */
  always?: boolean;
}

export interface SearchableGroup<I> {
  id: string;
  label: string;
  items: I[];
}

export type Entry<I> = I | SearchableGroup<I>;

/** A drawer is an entry that holds rows. */
export const isGroup = <I>(entry: Entry<I>): entry is SearchableGroup<I> =>
  Array.isArray((entry as SearchableGroup<I>).items);

/** What a row is matched against: its own words, and where it came from. */
const words = (item: SearchableItem, from?: string): string =>
  `${typeof item.label === 'string' ? item.label : ''} ${item.hint ?? ''} ${from ?? ''}`;

/**
 * The entries a query leaves, flattened out of their drawers.
 *
 * An empty query gives the menu back untouched — drawers and all — because
 * that is the shape the menu is *for*. Only a search flattens, and only for as
 * long as somebody is typing.
 */
export function menuMatches<I extends SearchableItem>(
  entries: readonly Entry<I>[],
  terms: readonly SearchTerm[],
  /** How a flattened row says which drawer it came out of. */
  from: (item: I, group: SearchableGroup<I>) => I = (item, group) => ({ ...item, hint: group.label }),
): Entry<I>[] {
  if (!terms.length) return [...entries];
  const out: Entry<I>[] = [];
  for (const entry of entries) {
    if (!isGroup(entry)) {
      if (entry.always || matchesTerms(words(entry), terms)) out.push(entry);
      continue;
    }
    for (const item of entry.items) {
      if (item.always) out.push(item);
      else if (matchesTerms(words(item, entry.label), terms)) out.push(from(item, entry));
    }
  }
  return out;
}

/** How many rows a menu offers in all, drawers counted. Used by its own tests. */
export const menuSize = <I>(entries: readonly Entry<I>[]): number =>
  entries.reduce((count, entry) => count + (isGroup(entry) ? entry.items.length : 1), 0);

/* ------------------------------------------------------- the filter's row */

/**
 * The row that is exactly what was typed, ahead of the ones that only begin so.
 *
 * A word is matched from its start, which is what makes a list narrow while
 * somebody types — and what makes `WEB-2` find `WEB-21` as well, wherever that
 * one happens to stand. Enter takes the first row, so without this it linked the
 * wrong task to whoever had typed the right one out in full.
 */
export function exactFirst<R extends { label: unknown }>(entries: readonly R[], query: string): R[] {
  const typed = fold(query.trim());
  if (!typed) return [...entries];
  const exact = ({ label }: R): boolean => typeof label === 'string' && `${fold(label)} `.startsWith(`${typed} `);
  return [...entries.filter(exact), ...entries.filter((entry) => !exact(entry))];
}

/**
 * Which row Enter would choose, or -1 for none.
 *
 * `at` is the row somebody moved to, by arrow or by pointer. Typing stands on
 * the first match without anybody asking, because "type a name, press Enter" is
 * how every such box is used; an untouched menu stands on nothing, so Enter
 * right after opening one changes nothing.
 *
 * By id rather than by position: a list can gain a row while its menu is open —
 * another device adds a label — and the highlight belongs to the name that was
 * highlighted, not to the third line.
 */
export function standingOn(ids: readonly string[], at: string | null, typed: boolean): number {
  const found = at === null ? -1 : ids.indexOf(at);
  if (found >= 0) return found;
  return typed && ids.length ? 0 : -1;
}

/** Where an arrow key goes from there. -1 is the box above the rows; neither end wraps. */
export const stepFrom = (index: number, by: 1 | -1, count: number): number =>
  Math.max(-1, Math.min(count - 1, index + by));
