/**
 * Deleting a column (KOL-14).
 *
 * A state was deleted by tombstoning it and nothing else, and every card in
 * it vanished from the board — the board draws one column per live state, and
 * a task whose state is gone belongs to none. The first half is the rule that
 * picks where the cards go by default; the second is the client's own writes
 * over the mirror, including the project default that went on pointing at the
 * deleted column and the undo that has to put back only what the delete moved.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { successorState } from '@kolibri/shared';
import { installBrowser } from './browser.ts';

installBrowser();

const { applyChanges, byId, reset } = await import('../src/kernel/sync/store');
const { update } = await import('../src/kernel/sync/mutations');
const { removeState } = await import('../src/modules/planning/state-removal');

const state = (id: string, group: string, order: string) =>
  ({ id, project_id: 'web', group_key: group as never, sort_order: order });

describe('where a deleted column’s cards go by default', () => {
  const BOARD = [
    state('backlog', 'backlog', 'A'),
    state('todo', 'unstarted', 'B'),
    state('doing', 'started', 'C'),
    state('review', 'started', 'D'),
    state('done', 'completed', 'E'),
  ];
  const named = (id: string) => successorState(BOARD.find((row) => row.id === id)!, BOARD)?.id;

  it('stays in the same group, so work in progress stays in progress', () => {
    assert.equal(named('review'), 'doing');
    assert.equal(named('doing'), 'review');
  });

  it('takes the left neighbour when no column shares the group', () => {
    assert.equal(named('todo'), 'backlog');
    assert.equal(named('done'), 'review');
  });

  it('takes the right neighbour when there is nothing to the left', () => {
    assert.equal(named('backlog'), 'todo');
  });

  it('prefers the nearer of two columns in the group, whichever side', () => {
    const wide = [
      state('a', 'started', 'A'), state('b', 'unstarted', 'B'), state('c', 'unstarted', 'C'),
      state('gone', 'started', 'D'), state('d', 'started', 'E'),
    ];
    assert.equal(successorState(wide[3], wide)?.id, 'd');
  });

  it('answers nothing for the last column a project has', () => {
    assert.equal(successorState(BOARD[0], [BOARD[0]]), undefined);
  });
});

describe('what deleting a column writes', () => {
  const task = (id: string, stateId: string) =>
    ({ id, title: id, workspace_id: 'w', project_id: 'web', state_id: stateId, labels: [], sort_order: 'V' });

  beforeEach(() => {
    reset();
    applyChanges({
      project: [{ id: 'web', name: 'web', workspace_id: 'w', archived: 0, is_container: 0, default_state_id: 'review' }],
      state: [state('doing', 'started', 'C'), state('review', 'started', 'D'), state('done', 'completed', 'E')],
      task: [task('one', 'review'), task('two', 'review'), task('other', 'done')],
    } as any);
  });

  it('moves every card into the chosen column before the column goes', () => {
    removeState(byId('state', 'review')!, byId('state', 'done')!);

    assert.equal(byId('state', 'review'), undefined, 'the column is gone');
    assert.equal(byId('task', 'one')!.state_id, 'done');
    assert.equal(byId('task', 'two')!.state_id, 'done');
    assert.equal(byId('task', 'other')!.state_id, 'done', 'and nothing else moved');
  });

  it('moves the project default with it, so new tasks do not land in a dead column', () => {
    removeState(byId('state', 'review')!, byId('state', 'doing')!);
    assert.equal(byId('project', 'web')!.default_state_id, 'doing');
  });

  it('takes the column for arrivals along as well, and back', () => {
    update('project', 'web', { default_state_id: 'doing', arrival_state_id: 'review' });
    const undo = removeState(byId('state', 'review')!, byId('state', 'done')!);
    assert.equal(byId('project', 'web')!.arrival_state_id, 'done');
    assert.equal(byId('project', 'web')!.default_state_id, 'doing');
    undo();
    assert.equal(byId('project', 'web')!.arrival_state_id, 'review');
  });

  it('leaves a default that pointed somewhere else alone', () => {
    removeState(byId('state', 'done')!, byId('state', 'review')!);
    assert.equal(byId('project', 'web')!.default_state_id, 'review');
  });

  it('undoes all of it, except a card somebody has moved on since', () => {
    const undo = removeState(byId('state', 'review')!, byId('state', 'done')!);
    update('task', 'two', { state_id: 'doing' });

    undo();

    assert.equal(byId('state', 'review')?.id, 'review', 'the column is back');
    assert.equal(byId('task', 'one')!.state_id, 'review', 'with the card it had');
    assert.equal(byId('task', 'two')!.state_id, 'doing', 'but not the one moved after the delete');
    assert.equal(byId('task', 'other')!.state_id, 'done', 'and not one that was never in it');
    assert.equal(byId('project', 'web')!.default_state_id, 'review');
  });
});
