/**
 * Which moves are news, and who waits for whom — the pure half.
 *
 * What the server does with the answers is in `task-news.test.ts`.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { heldBy, isSentBack, stateNews, waitOf } from '@kolibri/shared';

/** The columns a new project comes with, in the order they stand on the board. */
const backlog = { group_key: 'backlog', sort_order: 'B' };
const todo = { group_key: 'unstarted', sort_order: 'F' };
const doing = { group_key: 'started', sort_order: 'K' };
const review = { group_key: 'started', sort_order: 'P' };
const done = { group_key: 'completed', sort_order: 'U' };
const released = { group_key: 'completed', sort_order: 'V' };
const cancelled = { group_key: 'cancelled', sort_order: 'Z' };

describe('sent back', () => {
  it('is an earlier column among the open ones', () => {
    assert.ok(isSentBack(review, doing), 'the reviewer who hands it back');
    assert.ok(isSentBack(doing, todo));
    assert.ok(isSentBack(todo, backlog));
  });

  it('reads the group before the order, because a column can be dragged anywhere', () => {
    // "Waiting" stands left of everything on this board and is still work begun.
    const waiting = { group_key: 'started', sort_order: 'A' };
    assert.ok(!isSentBack(todo, waiting), 'beginning is not going back');
    assert.ok(isSentBack(waiting, todo));
  });

  it('is a finished task opened again, and not a dropped one picked up', () => {
    assert.ok(isSentBack(done, doing));
    assert.ok(!isSentBack(cancelled, todo));
  });

  it('is nothing on the way forward, in place, or from a column nobody knows', () => {
    assert.ok(!isSentBack(doing, review));
    assert.ok(!isSentBack(doing, doing));
    assert.ok(!isSentBack(undefined, doing));
    assert.ok(!isSentBack({ group_key: 'someday', sort_order: 'A' }, backlog));
  });
});

describe('what a move is news of', () => {
  it('names the three that are', () => {
    assert.equal(stateNews(review, done), 'finished');
    assert.equal(stateNews(doing, cancelled), 'dropped');
    assert.equal(stateNews(review, doing), 'sent_back');
  });

  it('is silent about a card on its way, which is nearly all of them', () => {
    for (const [from, to] of [[backlog, todo], [todo, doing], [doing, review]]) assert.equal(stateNews(from, to), null);
  });

  it('tells one finish once', () => {
    assert.equal(stateNews(done, released), null);
    assert.equal(stateNews(released, done), null);
  });
});

describe('who waits for whom', () => {
  it('is one answer for both ways a link is stored', () => {
    const wait = { blocker: 'a', waiting: 'b' };
    assert.deepEqual(waitOf({ kind: 'blocks', task_id: 'a', related_task_id: 'b' }), wait);
    assert.deepEqual(waitOf({ kind: 'blocked_by', task_id: 'b', related_task_id: 'a' }), wait);
    assert.equal(waitOf({ kind: 'relates_to', task_id: 'a', related_task_id: 'b' }), null);
  });

  const on = (id: string, day: string) => ({ id, start_date: day, due_date: day });

  it('blames the blocker that lets it start last, the wait between them included', () => {
    const tasks = [on('early', '2026-08-10'), on('late', '2026-08-12'), on('b', '2026-08-20')];
    assert.equal(heldBy('b', tasks, [{ from: 'early', to: 'b' }, { from: 'late', to: 'b' }]), 'late');
    assert.equal(heldBy('b', tasks, [{ from: 'early', to: 'b', lag: 5 }, { from: 'late', to: 'b' }]), 'early', 'paint that has to dry');
  });

  it('blames the task directly before it, and nobody where there is none', () => {
    const chain = [on('a', '2026-08-10'), on('b', '2026-08-11'), on('c', '2026-08-12')];
    const links = [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }];
    assert.equal(heldBy('c', chain, links), 'b');
    assert.equal(heldBy('a', chain, links), null);
  });
});
