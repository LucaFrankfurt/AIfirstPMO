/**
 * Putting a card back where it stood a minute ago.
 *
 * The app's Undo is an ordinary edit, so the server is asked the same question
 * by an undo, by somebody who drags the card back, and by a device that comes
 * out of a tunnel with both. What answers it is the trail and nothing a client
 * says, so most of this is about when the answer has to be no.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Clock } from '@kolibri/shared';
import { ada, api, DAY, get, lin, max, patch, place, project, raw, read, rule, run, runs, task, type Who } from './rules-kit.ts';

const column = (id: string, body: unknown) => api(ada, `/api/states/${id}`, body, 'PATCH');
const at = (id: string): string => get<any>(`SELECT s.name FROM tasks t JOIN states s ON s.id = t.state_id WHERE t.id = ?`, id).name;
const status = async (who: Who, id: string, body: unknown) => (await raw(who, `/api/tasks/${id}`, body, 'PATCH')).status;
const asks = { needs: ['assignee'], needs_mode: 'refuse' };
let pushes = 0;
const push = async (who: Who, entityId: string, change: Record<string, unknown>) => (await api(who, '/api/sync/push', {
  workspaceId: place.ws, clientId: `device-${who.id}`,
  mutations: [{ id: `back-${++pushes}`, entity: 'task', entityId, op: 'upsert', patch: change, hlc: new Clock(`d${pushes}`, () => Date.now() + 1000 + pushes).now() }],
})).rejected as { reason: string }[];

describe('a card goes back where the same person took it out of', () => {
  it('into a column that asks for what the card never had', async () => {
    const p = await project();
    const one = await task(p, { state_id: p.states['In Progress'] });
    // The column began to insist after this card was in it, which it is not asked again for.
    await column(p.states['In Progress'], asks);
    assert.deepEqual(await push(ada, one.id, { state_id: p.states.Done }), []);
    assert.deepEqual(await push(ada, one.id, { state_id: p.states['In Progress'], completed_at: null }), []);
    assert.equal(at(one.id), 'In Progress');
    // Dragged out and back by a program working for them, it is the same.
    assert.equal(await status(ada, one.id, { state_id: p.states.Todo }), 200);
    assert.equal(await status(ada, one.id, { state_id: p.states['In Progress'] }), 200);
  });

  it('into a column that is other people’s to fill', async () => {
    const p = await project();
    const one = await task(p, { state_id: p.states['In Review'] });
    const two = await task(p);
    await column(p.states['In Review'], { allowed_roles: ['admin'] });
    assert.deepEqual(await push(lin, one.id, { state_id: p.states.Todo }), [], 'taking work out is open to everybody');
    assert.deepEqual(await push(lin, one.id, { state_id: p.states['In Review'] }), []);
    assert.equal(at(one.id), 'In Review');
    assert.equal((await push(lin, two.id, { state_id: p.states['In Review'] })).length, 1, 'one that was never in it stays out');
    // A slip taken back before the server heard of it arrives as the column it is in.
    assert.deepEqual(await push(lin, one.id, { state_id: p.states['In Review'] }), []);
  });

  it('out of another project, with its parts', async () => {
    const [from, to] = [await project(), await project()];
    const parent = await task(from, { state_id: from.states['In Progress'] });
    const part = await task(from, { state_id: from.states['In Progress'], parent_id: parent.id });
    await column(from.states['In Progress'], { needs: ['due_date'], needs_mode: 'refuse' });
    const [mine, its] = [read(parent.id).touched_at, read(part.id).touched_at];
    await new Promise((done) => setTimeout(done, 5));
    // The app says for each of them where it goes; the server takes the parts along with their parent besides.
    for (const id of [parent.id, part.id]) assert.deepEqual(await push(ada, id, { project_id: to.id, state_id: to.states['In Progress'] }), []);
    for (const id of [parent.id, part.id]) assert.deepEqual(await push(ada, id, { project_id: from.id, state_id: from.states['In Progress'] }), []);
    for (const [id, touched] of [[parent.id, mine], [part.id, its]]) {
      assert.deepEqual([read(id).project_id, at(id), read(id).touched_at], [from.id, 'In Progress', touched]);
    }
  });
});

describe('it is asked like any other', () => {
  it('when somebody else puts it there', async () => {
    const p = await project();
    const one = await task(p, { state_id: p.states['In Progress'] });
    await column(p.states['In Progress'], asks);
    await patch(one.id, { state_id: p.states.Todo });
    assert.equal(await status(lin, one.id, { state_id: p.states['In Progress'] }), 409);
  });

  it('when somebody else has moved it since, who may have decided just that', async () => {
    const p = await project();
    const one = await task(p, { state_id: p.states.Done });
    await column(p.states.Done, { allowed_roles: ['admin'] });
    await patch(one.id, { state_id: p.states.Todo }, lin);
    await patch(one.id, { state_id: p.states.Done }, lin);
    await patch(one.id, { state_id: p.states['In Progress'] });
    assert.equal(await status(lin, one.id, { state_id: p.states.Done }), 403);
    // Two of her own in a row are still hers to take back, one after the other.
    const two = await task(p, { state_id: p.states.Done });
    for (const state of ['Todo', 'In Progress', 'Todo', 'Done']) assert.equal(await status(lin, two.id, { state_id: p.states[state] }), 200, state);
  });

  it('when that was not a moment ago', async () => {
    const p = await project();
    const one = await task(p, { state_id: p.states['In Progress'] });
    await column(p.states['In Progress'], asks);
    await patch(one.id, { state_id: p.states.Todo });
    run(`UPDATE activities SET created_at = created_at - ? WHERE task_id = ?`, 20 * 60_000, one.id);
    assert.equal(await status(ada, one.id, { state_id: p.states['In Progress'] }), 409);
  });

  it('when it was another column it came out of', async () => {
    const p = await project();
    const one = await task(p, { state_id: p.states.Backlog });
    await column(p.states['In Progress'], asks);
    await patch(one.id, { state_id: p.states.Todo });
    assert.equal(await status(ada, one.id, { state_id: p.states['In Progress'] }), 409);
  });

  it('when a rule wants it there', async () => {
    const p = await project();
    const one = await task(p, { state_id: p.states['In Progress'] });
    await column(p.states['In Progress'], asks);
    await rule(p, { when: { on: 'commented' }, then: [{ do: 'move', state: p.states['In Progress'] }] });
    await patch(one.id, { state_id: p.states.Todo });
    await api(ada, `/api/workspaces/${place.ws}/comments`, { task_id: one.id, body: 'go' });
    assert.equal(at(one.id), 'Todo');
  });
});

describe('a rule that waits for work to be sent back', () => {
  it('is not set off by whoever takes back their own move, and is by anybody else', async () => {
    const p = await project();
    const made = await rule(p, { when: { on: 'sent_back' }, then: [{ do: 'priority', to: 'high' }] });
    const one = await task(p, { state_id: p.states['In Progress'] });
    await push(ada, one.id, { state_id: p.states.Done });
    await push(ada, one.id, { state_id: p.states['In Progress'] });
    assert.equal(runs(made.id).length, 0);
    await push(ada, one.id, { state_id: p.states.Done });
    await push(lin, one.id, { state_id: p.states['In Progress'] });
    assert.equal(runs(made.id).length, 1);
  });

  it('is set off by a move back that is no slip any more', async () => {
    const p = await project();
    const made = await rule(p, { when: { on: 'sent_back' }, then: [{ do: 'priority', to: 'high' }] });
    const one = await task(p, { state_id: p.states['In Progress'] });
    await patch(one.id, { state_id: p.states['In Review'] });
    run(`UPDATE activities SET created_at = created_at - ? WHERE task_id = ?`, 20 * 60_000, one.id);
    await patch(one.id, { state_id: p.states['In Progress'] });
    assert.equal(runs(made.id).length, 1);
  });
});

describe('how long a task has lain there', () => {
  const lain = Date.now() - 20 * DAY;
  const old = async (state: string, extra: Record<string, unknown> = {}) => {
    const p = await project();
    const one = await task(p, { state_id: p.states[state], ...extra });
    run(`UPDATE tasks SET touched_at = ?, state_since = ? WHERE id = ?`, lain, lain, one.id);
    return { p, id: String(one.id) };
  };
  const dates = (id: string) => [read(id).touched_at, read(id).state_since];

  it('is what it was once a slip is taken back', async () => {
    const { p, id } = await old('In Progress');
    await push(ada, id, { state_id: p.states.Todo });
    assert.ok(dates(id).every((date) => date > lain), 'moved, it has not lain there');
    await push(ada, id, { state_id: p.states['In Progress'] });
    assert.deepEqual(dates(id), [lain, lain]);
    // The same for a field no column asks about.
    await push(ada, id, { assignees: [max.id], priority: 'high' });
    assert.ok(read(id).touched_at > lain);
    await push(ada, id, { assignees: [], priority: 'none' });
    assert.deepEqual(dates(id), [lain, lain]);
  });

  it('is not, where the way back brings something new along', async () => {
    const { p, id } = await old('In Progress');
    await push(ada, id, { state_id: p.states.Todo });
    await push(ada, id, { state_id: p.states['In Progress'], priority: 'high' });
    assert.ok(read(id).touched_at > lain, 'somebody has touched it');
    assert.equal(read(id).state_since, lain, 'and it has never really left its column');
  });

  it('is not, where somebody has said something in between', async () => {
    const { p, id } = await old('In Progress');
    await push(ada, id, { state_id: p.states.Todo });
    await new Promise((done) => setTimeout(done, 5));
    await api(lin, `/api/workspaces/${place.ws}/comments`, { task_id: id, body: 'I am on it' });
    await push(ada, id, { state_id: p.states['In Progress'] });
    assert.ok(read(id).touched_at > lain);
  });

  it('is untouched by a change that says what the task says already', async () => {
    const { p, id } = await old('In Progress', { assignees: [max.id] });
    await push(ada, id, { state_id: p.states['In Progress'], assignees: [max.id], description: null });
    assert.deepEqual(dates(id), [lain, lain]);
  });

  it('is nobody’s to read out of the trail', async () => {
    const { p, id } = await old('In Progress');
    await push(ada, id, { state_id: p.states.Todo });
    const lines = await api(ada, `/api/tasks/${id}/activity`);
    assert.ok(lines.length > 1 && lines.every((line: object) => !('was_touched' in line)));
  });
});
