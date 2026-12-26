/**
 * Finishing a task from the notification about it.
 *
 * The inbox's one button read "Done" and only marked the notification read, so
 * a reminder was the easiest place in the app to believe a task closed that was
 * not. What is pinned here is the action that took the word over: when it is
 * offered at all, which column it picks, and what its undo puts back.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { installBrowser } from './browser.ts';

installBrowser();

const { applyChanges, byId, reset } = await import('../src/kernel/sync/store');
const { update } = await import('../src/kernel/sync/mutations');
const { finishedColumnFor, finishFrom } = await import('../src/modules/work/finish');

const state = (id: string, group: string, order: string, extra: object = {}) =>
  ({ id, name: id, project_id: 'web', group_key: group, sort_order: order, allowed_roles: [], ...extra });
const note = (id: string, kind: string, task: string | null) =>
  ({ id, kind, task_id: task, title: id, user_id: 'me', workspace_id: 'w', read_at: null, created_at: 1 });

const at = (id: string) => byId('notification', id)!;
const columnFor = (id: string, role = 'member') => finishedColumnFor(at(id), role)?.id;

beforeEach(() => {
  reset();
  applyChanges({
    project: [{ id: 'web', name: 'web', workspace_id: 'w', archived: 0 }],
    state: [
      // Written out of order on purpose: the board's order decides, not the store's.
      state('released', 'completed', 'E'), state('done', 'completed', 'D'), state('doing', 'started', 'B'),
      state('dropped', 'cancelled', 'C'),
    ],
    task: [
      { id: 'open', identifier: 'WEB-1', title: 'open', workspace_id: 'w', project_id: 'web', state_id: 'doing', archived: 0, sort_order: 'V' },
      { id: 'over', identifier: 'WEB-2', title: 'over', workspace_id: 'w', project_id: 'web', state_id: 'dropped', archived: 0, sort_order: 'V' },
      { id: 'filed', identifier: 'WEB-3', title: 'filed', workspace_id: 'w', project_id: 'web', state_id: 'doing', archived: 1, sort_order: 'V' },
    ],
    notification: [
      note('due', 'due_soon', 'open'), note('mine', 'assigned', 'open'), note('said', 'comment', 'open'),
      note('late', 'due_soon', 'over'), note('away', 'due_soon', 'filed'), note('line', 'assigned', null),
      note('gone', 'due_soon', 'nowhere'),
    ],
  } as any);
});

describe('when finishing is offered', () => {
  it('is on a reminder and on an assignment, and goes to the first finished column', () => {
    assert.equal(columnFor('due'), 'done');
    assert.equal(columnFor('mine'), 'done');
  });

  it('is not on what somebody said, nor on a line of a page', () => {
    assert.equal(columnFor('said'), undefined);
    assert.equal(columnFor('line'), undefined);
  });

  it('is not on a task that is over, put away, or not on this device', () => {
    assert.equal(columnFor('late'), undefined, 'dropped counts as over');
    assert.equal(columnFor('away'), undefined);
    assert.equal(columnFor('gone'), undefined);
  });

  it('passes over a column this person may not move work into', () => {
    update('state', 'done', { allowed_roles: ['admin'] });
    assert.equal(columnFor('due'), 'released');
    assert.equal(columnFor('due', 'admin'), 'done');
    update('state', 'released', { allowed_roles: ['admin'] });
    assert.equal(columnFor('due'), undefined, 'and with none left there is nothing to offer');
  });

  it('is not offered to somebody who cannot write', () => {
    assert.equal(columnFor('due', 'guest'), undefined);
    assert.equal(finishedColumnFor(at('due'), undefined), undefined);
  });
});

describe('finishing, and taking it back', () => {
  const finish = () => finishFrom(at('due'), byId('task', 'open')!, byId('state', 'done')!);

  it('moves the task and puts the notification away', () => {
    finish();
    assert.equal(byId('task', 'open')!.state_id, 'done');
    assert.ok(at('due').read_at);
    assert.equal(at('mine').read_at, null, 'another notification about it stays');
  });

  it('brings both back', () => {
    finish()();
    assert.equal(byId('task', 'open')!.state_id, 'doing');
    assert.equal(at('due').read_at, null, 'a reminder is sent once, so losing it would lose the date');
  });

  it('leaves a task alone that somebody has moved on since', () => {
    const undo = finish();
    update('task', 'open', { state_id: 'released' });
    undo();
    assert.equal(byId('task', 'open')!.state_id, 'released');
    assert.equal(at('due').read_at, null);
  });
});
