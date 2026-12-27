/**
 * A rule for every project, in projects that name their columns differently —
 * and what its log says about the tasks it left alone.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ada, api, lin, max, patch, place, project, raw, read, rule, runs, task, input } from './rules-kit.ts';

describe('a step that names a kind of column', () => {
  it('finds it in every project, whatever that calls it', async () => {
    const [english, german] = [await project(), await project()];
    await api(ada, `/api/states/${german.states.Cancelled}`, { name: 'Abgebrochen' }, 'PATCH');
    const button = await rule(null, { when: { on: 'button' }, then: [{ do: 'move', group: 'cancelled' }, { do: 'comment', text: 'No' }] });
    for (const p of [english, german]) {
      const t = await task(p);
      const { results } = await api(ada, `/api/rules/${button.id}/press`, { task_ids: [t.id], answers: {} });
      assert.equal(read(t.id).state_id, p.states.Cancelled);
      assert.equal(results[0].outcome.detail.skipped, undefined);
    }
  });

  it('is refused to somebody who may not move work into the column it comes to', async () => {
    const p = await project();
    await api(ada, `/api/states/${p.states.Done}`, { allowed_roles: ['admin'] }, 'PATCH');
    const finish = { when: { on: 'commented' }, then: [{ do: 'move', group: 'completed' }] };
    assert.equal((await raw(lin, `/api/workspaces/${place.ws}/rules`, input(p, finish))).status, 403);
    // For every project there is no one column to ask about, so the run asks.
    const wide = await rule(null, finish, {}, lin);
    const t = await task(p, {}, max);
    await api(max, `/api/workspaces/${place.ws}/comments`, { task_id: t.id, body: 'Ready' });
    assert.notEqual(read(t.id).state_id, p.states.Done);
    assert.equal(runs(wide.id).at(-1).skipped, 'failed');
  });
});

describe('the log of a rule that left a task alone', () => {
  it('keeps what was asked for and what the task had', async () => {
    const p = await project();
    const made = await rule(p, {
      when: { on: 'commented' }, then: [{ do: 'priority', to: 'high' }],
      if: [{ priority: ['urgent'], assignee: [lin.id], state: [p.states.Done], not: { label: [''] }, due: 'overdue' }],
    });
    const t = await task(p, { priority: 'low', assignees: [max.id], state_id: p.states.Backlog });
    await api(ada, `/api/workspaces/${place.ws}/comments`, { task_id: t.id, body: 'Hm' });
    await patch(t.id, { priority: 'urgent' });
    const { missed, had } = runs(made.id)[0].detail;
    assert.deepEqual(had, [{ priority: ['low'] }, { assignee: [max.id] }, { state: [p.states.Backlog] }, { label: [''] }, null].filter((_, at) => at < missed.length));
    assert.deepEqual(missed.map((filters: object) => Object.keys(filters)[0]), ['priority', 'assignee', 'state', 'not', 'due']);
  });
});

describe('a question nobody answered', () => {
  it('is said to be open in what the button writes', async () => {
    const p = await project();
    const button = await rule(p, {
      when: { on: 'button', ask: [{ id: 'reason', kind: 'text', label: 'Why?' }, { id: 'until', kind: 'date', label: 'Until?' }] },
      then: [{ do: 'comment', text: 'Deferred. Until: {until}. Why: {reason}' }, { do: 'tell', who: [{ kind: 'lead' }], text: 'x' }],
    });
    const t = await task(p);
    await api(ada, `/api/rules/${button.id}/press`, { task_ids: [t.id], answers: { reason: 'No budget' } });
    const [comment] = await api(ada, `/api/workspaces/${place.ws}/comments?task_id=${t.id}`);
    assert.equal(comment.body, 'Deferred. Until: not said. Why: No budget');
  });

  it('and a day is written as whoever pressed writes one', async () => {
    const p = await project();
    const button = await rule(p, {
      when: { on: 'button', ask: [{ id: 'until', kind: 'date', label: 'Until?' }] }, then: [{ do: 'comment', text: 'Until {until}' }, { do: 'tell', who: [{ kind: 'lead' }], text: 'x' }],
    });
    const t = await task(p);
    await api(ada, `/api/rules/${button.id}/press`, { task_ids: [t.id], answers: { until: '2027-03-14' } });
    const [comment] = await api(ada, `/api/workspaces/${place.ws}/comments?task_id=${t.id}`);
    assert.equal(comment.body, 'Until March 14, 2027');
  });
});
