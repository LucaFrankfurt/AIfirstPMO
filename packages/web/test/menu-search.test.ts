/**
 * What a search leaves of a menu that has drawers in it.
 *
 * The drawers are what stopped menus being 195 rows long. They also introduce
 * the one way a menu can get *worse*: something that used to be visible is now
 * behind a row, and somebody who knows what they are looking for has to guess
 * which row. Typing is the escape hatch, so these are the cases that keep it
 * open — a query flattens the drawers, and every flattened row still says
 * where it came from, because in a workspace with eight projects the eight
 * labels called "Bug" are told apart by nothing else.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseTerms } from '@kolibri/shared';
import { exactFirst, isGroup, menuMatches, menuSize, standingOn, stepFrom, type Entry, type SearchableItem } from '../src/kernel/design-system/menu-search.ts';

const row = (id: string, label: string, hint?: string): SearchableItem => ({ id, label, hint });

const MENU: Entry<SearchableItem>[] = [
  row('archive', 'Archive'),
  row('delete', 'Delete'),
  {
    id: 'labels',
    label: 'Labels',
    items: [
      row('l1', 'Bug', 'Website'),
      row('l2', 'Bug', 'Mobile app'),
      row('l3', 'Design Review'),
    ],
  },
  {
    id: 'project',
    label: 'Move to project',
    items: [row('p1', 'Website'), row('p2', 'Mobile app')],
  },
];

const ids = (entries: Entry<SearchableItem>[]) => entries.map((entry) => entry.id);
const find = (query: string) => menuMatches(MENU, parseTerms(query));

describe('a menu with drawers in it', () => {
  it('is handed back untouched when nobody is searching', () => {
    assert.deepEqual(ids(find('')), ['archive', 'delete', 'labels', 'project']);
    assert.equal(menuSize(MENU), 7, 'two commands and five rows in drawers');
  });

  it('knows which entries are drawers', () => {
    assert.deepEqual(MENU.filter(isGroup).map((group) => group.id), ['labels', 'project']);
  });
});

describe('what a query leaves', () => {
  /** The whole point: nobody should have to know which drawer something is in. */
  it('reaches into the drawers and flattens what it finds', () => {
    assert.deepEqual(ids(find('bug')), ['l1', 'l2']);
  });

  it('still finds the commands', () => {
    assert.deepEqual(ids(find('arch')), ['archive']);
  });

  it('leaves the row that is always there, last, also out of a drawer', () => {
    const more: SearchableItem = { id: 'invite', label: 'Invite somebody…', always: true };
    const people: Entry<SearchableItem>[] = [row('ada', 'Ada'), { id: 'team', label: 'Team', items: [row('lin', 'Lin'), more] }];
    assert.deepEqual(ids(menuMatches(people, parseTerms('lin'))), ['lin', 'invite']);
    assert.deepEqual(ids(menuMatches(people, parseTerms('grace'))), ['invite'], 'which is when it is needed');
    assert.deepEqual(exactFirst(menuMatches(people, parseTerms('invite')), 'invite').map((one) => one.id), ['invite']);
  });

  /**
   * Eight projects each seeded a label called "Bug". The name alone names
   * nothing, so the drawer's own word is searched too — which is what makes
   * `bug website` mean one of the two rather than both.
   */
  it('reads the drawer and the hint, so two rows of one name can be told apart', () => {
    assert.deepEqual(ids(find('bug website')), ['l1']);
    assert.deepEqual(ids(find('bug mobile')), ['l2']);
  });

  it('matches a drawer by its own name, bringing its rows out', () => {
    assert.deepEqual(ids(find('labels')), ['l1', 'l2', 'l3']);
  });

  /** A flattened row says where it came from, or the list is eight "Bug"s. */
  it('writes the drawer beside each row it lifts out', () => {
    const [first] = find('bug') as SearchableItem[];
    assert.equal(first.hint, 'Labels');
  });

  it('finds nothing rather than everything when nothing matches', () => {
    assert.deepEqual(ids(find('zzz')), []);
  });

  /**
   * The same folding the rest of the app does. `jorg` has to find "Jörg", or a
   * colleague is reachable only by somebody who can type an umlaut.
   */
  it('folds accents and takes the words in any order', () => {
    const people: Entry<SearchableItem>[] = [{
      id: 'assignee',
      label: 'Assignee',
      items: [row('u1', 'Jörg Müller'), row('u2', 'Ada Lovelace')],
    }];
    assert.deepEqual(menuMatches(people, parseTerms('jorg')).map((one) => one.id), ['u1']);
    assert.deepEqual(menuMatches(people, parseTerms('muller jorg')).map((one) => one.id), ['u1']);
  });
});

/**
 * The row the keyboard is on, above which the filter box keeps the focus.
 *
 * Typing a name and pressing Enter did nothing in every picker with a box, and
 * the arrows never left it. The keys themselves are walked in a browser
 * (`scripts/menus.mjs`, `scripts/smoke.mjs`); these are the two sums behind them.
 */
describe('the row Enter would choose', () => {
  const PEOPLE = ['ada', 'grace', 'margaret'];

  it('is none in a menu nobody has touched', () => {
    assert.equal(standingOn(PEOPLE, null, false), -1);
  });

  it('is the first match as soon as something is typed', () => {
    assert.equal(standingOn(PEOPLE, null, true), 0);
    assert.equal(standingOn([], null, true), -1, 'and none when nothing matches');
  });

  it('is the one somebody moved to, and stays with its name when the list changes', () => {
    assert.equal(standingOn(PEOPLE, 'grace', true), 1);
    assert.equal(standingOn(['ada', 'alan', 'grace'], 'grace', false), 2);
  });

  it('falls back when that row is gone', () => {
    assert.equal(standingOn(PEOPLE, 'alan', true), 0);
    assert.equal(standingOn(PEOPLE, 'alan', false), -1);
  });
});

describe('the order of what a query leaves', () => {
  const ordered = (query: string, ...labels: string[]) => ids(exactFirst(labels.map((label) => row(label, label)), query));

  /** Typing a task's whole name and pressing Enter must not link another one. */
  it('puts the row that is exactly what was typed first', () => {
    assert.deepEqual(ordered('WEB-2', 'WEB-21 Stale label', 'WEB-20 Labels', 'WEB-2 Pricing page'),
      ['WEB-2 Pricing page', 'WEB-21 Stale label', 'WEB-20 Labels']);
    assert.deepEqual(ordered('jorg', 'Jörgensen', 'Jörg Müller'), ['Jörg Müller', 'Jörgensen']);
  });

  it('leaves the rest, and an untouched list, in the order they had', () => {
    assert.deepEqual(ordered('web', 'Website', 'Webhooks', 'The web'), ['Website', 'Webhooks', 'The web']);
    assert.deepEqual(ordered(' ', 'b', 'a'), ['b', 'a']);
  });
});

describe('an arrow key', () => {
  it('goes from the box into the rows and back', () => {
    assert.equal(stepFrom(-1, 1, 3), 0);
    assert.equal(stepFrom(0, -1, 3), -1);
    assert.equal(stepFrom(-1, -1, 3), -1, 'there is nothing above the box');
  });

  it('stops at the last row, and has nowhere to go in an empty list', () => {
    assert.equal(stepFrom(2, 1, 3), 2);
    assert.equal(stepFrom(-1, 1, 0), -1);
  });
});
