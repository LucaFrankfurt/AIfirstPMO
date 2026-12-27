/**
 * One word for the same thing in several projects.
 *
 * What is pinned: the bar for many tasks at once offers a column by its name
 * and gives each task its own project's, says how many it is for, and leaves
 * the rest alone; a cross-project list has one "Todo"; and one project's own
 * screens are what they were.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import type { Label, State, Task } from '@kolibri/shared';
import { coversProject } from '@kolibri/shared';
import { installBrowser } from './browser.ts';

installBrowser();

const { applyChanges, byId, list, reset } = await import('../src/kernel/sync/store');
const { updateTasks } = await import('../src/kernel/sync/mutations');
const { choicesFor, columnsOf, headings, namesakes, rowFor } = await import('../src/modules/work/choices');

const state = (id: string, project_id: string, name: string, group_key: string, sort_order: string) => ({ id, project_id, name, group_key, sort_order, workspace_id: 'w' });
const task = (id: string, project_id: string, state_id: string, extra = {}) => ({ id, project_id, state_id, title: id, workspace_id: 'w', labels: [], assignees: [], ...extra });

beforeEach(() => {
  reset();
  applyChanges({
    project: ['web', 'app', 'ops'].map((id) => ({ id, name: id, workspace_id: 'w' })),
    state: [
      state('w-todo', 'web', 'Todo', 'unstarted', 'm'), state('w-review', 'web', 'In Review', 'started', 'n'), state('w-done', 'web', 'Done', 'completed', 'o'),
      state('a-done', 'app', 'done ', 'completed', 'c'), state('a-todo', 'app', 'todo', 'unstarted', 'a'),
      state('o-new', 'ops', 'New', 'unstarted', 'x'), state('o-done', 'ops', 'Done', 'completed', 'y'),
    ],
    label: [
      { id: 'w-bug', project_id: 'web', name: 'bug' }, { id: 'a-bug', project_id: 'app', name: 'Bug' },
      { id: 'all-bug', project_id: null, name: 'Bug' }, { id: 'a-ios', project_id: 'app', name: 'iOS' },
    ],
    cycle: [
      { id: 'c-web', project_id: 'web', projects: [], name: 'Sprint 1' }, { id: 'c-app', project_id: 'app', projects: [], name: 'Sprint 1' },
      { id: 'c-both', project_id: null, projects: ['web', 'ops'], name: 'Launch' },
    ],
    task: [task('w1', 'web', 'w-todo'), task('w2', 'web', 'w-review'), task('a1', 'app', 'a-todo'), task('o1', 'ops', 'o-new')],
  } as any);
});

const tasks = (...ids: string[]) => ids.map((id) => byId('task', id)!) as Task[];
const inProject = (row: { project_id?: string | null }, id: string) => !row.project_id || row.project_id === id;

describe('what several tasks can be given at once', () => {
  it('is a column by name, in each task’s own project', () => {
    const chosen = tasks('w1', 'w2', 'a1', 'o1');
    const done = choicesFor(chosen, list('state') as State[], inProject).find((one) => one.name === 'Done')!;
    assert.equal(done.fits, 4);
    const { count, undo } = updateTasks(chosen, (one) => ({ state_id: done.of(one)!.id }));
    assert.equal(count, 4);
    assert.deepEqual(chosen.map((one) => byId('task', one.id)!.state_id), ['w-done', 'w-done', 'a-done', 'o-done']);
    undo();
    assert.equal(byId('task', 'a1')!.state_id, 'a-todo');
  });

  it('says how many it is for, and leaves out who has none by that name', () => {
    const chosen = tasks('w1', 'a1', 'o1');
    const choices = choicesFor(chosen, list('state') as State[], inProject);
    assert.deepEqual(Object.fromEntries(choices.map((one) => [one.name.trim().toLowerCase(), one.fits])), { todo: 2, 'in review': 1, done: 3, new: 1 });
    const review = choices.find((one) => one.name === 'In Review')!;
    const { count } = updateTasks(chosen, (one) => (review.of(one) ? { state_id: review.of(one)!.id } : {}));
    assert.equal(count, 1, 'and the two others are neither changed nor counted');
    assert.equal(byId('task', 'o1')!.state_id, 'o-new');
  });

  it('takes a project’s own label before the workspace’s, and the workspace’s where it has none', () => {
    const bug = choicesFor(tasks('w1', 'a1', 'o1'), list('label') as Label[], inProject).find((one) => one.name.toLowerCase() === 'bug')!;
    assert.deepEqual(tasks('w1', 'a1', 'o1').map((one) => bug.of(one)?.id), ['w-bug', 'a-bug', 'all-bug']);
  });

  it('takes the cycle that covers the task’s project', () => {
    const choices = choicesFor(tasks('w1', 'a1', 'o1'), list('cycle'), coversProject);
    assert.deepEqual(choices.map((one) => [one.name, one.fits]), [['Sprint 1', 2], ['Launch', 2]]);
    assert.equal(choices[0].of(tasks('a1')[0])?.id, 'c-app');
  });

  it('is one project’s own rows when they are all from one', () => {
    applyChanges({ state: [state('w-review-2', 'web', 'In Review', 'started', 'p')] } as any);
    const choices = choicesFor(tasks('w1', 'w2'), (list('state') as State[]).filter((one) => one.project_id === 'web'), inProject);
    assert.deepEqual(choices.map((one) => one.id).sort(), ['w-done', 'w-review', 'w-review-2', 'w-todo']);
  });
});

describe('several projects on one board', () => {
  it('have one column per name, in the order work goes through them', () => {
    const board = headings(tasks('w1', 'a1', 'o1'), columnsOf(list('state') as State[]));
    assert.deepEqual(board.map((one) => one.name.trim().toLowerCase()), ['new', 'todo', 'in review', 'done']);
    assert.deepEqual([...board.at(-1)!.ids].sort(), ['a-done', 'o-done', 'w-done']);
  });

  it('leave out the columns of projects nothing on it is from', () => {
    assert.deepEqual(headings(tasks('o1'), columnsOf(list('state') as State[])).map((one) => one.name), ['New', 'Done']);
  });

  it('put a card in its own project’s column, and nowhere when there is none', () => {
    const [app] = tasks('a1');
    assert.equal(rowFor('state', ['w-done', 'a-done', 'o-done'], app), 'a-done');
    assert.equal(rowFor('state', ['w-review'], app), undefined);
    assert.equal(rowFor('label', ['w-bug', 'all-bug'], app), 'all-bug');
    assert.equal(rowFor('cycle', ['c-both'], app), undefined);
  });

  it('leave one project’s board as it is, empty columns and all', () => {
    const own = (list('state') as State[]).filter((one) => one.project_id === 'web');
    assert.deepEqual(headings([], columnsOf(own)).map((one) => one.id), own.map((one) => one.id));
  });

  it('are ticked together in a filter', () => {
    assert.deepEqual(namesakes(list('label') as Label[]).map((one) => [one.name, one.ids.length]), [['bug', 3], ['iOS', 1]]);
  });
});
