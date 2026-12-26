/**
 * The rest of a button that was pressed without a connection, as it arrives.
 *
 * The app has changed the task already and sends that like any edit. Behind it
 * comes what only the server can do, and what is held here is that it is done
 * once, however often it is sent; that it does not go out beside an edit that
 * was refused; and that it is the button somebody pressed or nothing.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Clock, type Mutation, type QueuedPress } from '@kolibri/shared';
import { ada, api, count, guest, lin, place, project, raw, read, row, rule, runs, task, told, type Who } from './rules-kit.ts';

let made = 0;
const clock = new Clock('press-queue');
const edit = (entity: string, entityId: string, patch: Record<string, unknown>, button?: string): Mutation =>
  ({ id: `m-${++made}-${Date.now()}`, entity, entityId, op: 'upsert', patch, hlc: clock.now(), ...(button ? { button } : {}) }) as Mutation;
const rest = (button: any, press: Partial<QueuedPress> & { task_id: string }): Mutation => ({
  ...edit('automation', button.id, {}), press: { steps: [1], answers: {}, saved_at: button.saved_at, after: [], ...press },
});
const push = (who: Who, ...mutations: Mutation[]) => api(who, '/api/sync/push', { workspaceId: place.ws, clientId: 'test', mutations });
const NOT_NOW = (state: string) => ({
  when: { on: 'button' }, then: [{ do: 'move', state }, { do: 'tell', who: [{ kind: 'creator' }], text: 'Not now: {title}' }],
});

describe('a button an app pressed by itself', () => {
  it('has the steps that came to nothing in its log, and no other words', async () => {
    const p = await project();
    const button = await rule(p, { when: { on: 'button' }, then: [{ do: 'move', state: p.states.Done }, { do: 'comment', text: 'x' }] });
    const t = await task(p);
    const said = edit('comment', `c-${t.id}`, { workspace_id: place.ws, task_id: t.id, body: 'x', author_id: ada.id }, button.id);
    const short = [{ index: 0, why: 'needs', needs: ['assignee', 'bribe'] }, { index: 1, why: 'because I say so' }, { index: '2', why: 'moved' }];
    await push(ada, { ...said, short } as Mutation);
    assert.deepEqual(runs(button.id).map((entry) => entry.detail), [{ commented: true, skipped: [{ index: 0, why: 'needs', needs: ['assignee'] }] }]);
  });
});

describe('what is left of a press', () => {
  it('is carried out once, however often it arrives', async () => {
    const p = await project();
    const button = await rule(p, NOT_NOW(p.states.Cancelled));
    const t = await task(p, { title: 'Till' }, lin);
    const before = told(lin).length;
    const moved = edit('task', t.id, { state_id: p.states.Cancelled }, button.id);
    const queued = rest(button, { task_id: t.id, after: [moved.id] });
    for (let time = 0; time < 3; time++) assert.deepEqual((await push(ada, moved, queued)).rejected, []);
    assert.equal(read(t.id).state_id, p.states.Cancelled);
    assert.deepEqual(told(lin).slice(before).map((entry) => entry.title), ['Not now: Till']);
    assert.ok(runs(button.id).every((entry) => entry.skipped === ''));
  });

  it('is the same press as the one that was handed over, when only the answer got lost', async () => {
    const p = await project();
    const button = await rule(p, NOT_NOW(p.states.Cancelled));
    const t = await task(p, {}, lin);
    const before = told(lin).length;
    const id = 'press-once-0001';
    const pressed = () => api(ada, `/api/rules/${button.id}/press`, { task_ids: [t.id], answers: {}, id });
    assert.equal((await pressed()).results[0].outcome.skipped, '');
    assert.equal((await pressed()).results[0].outcome.skipped, 'again');
    assert.deepEqual((await push(ada, { ...rest(button, { task_id: t.id }), id: `${id}:${t.id}` })).rejected, []);
    assert.equal(told(lin).length, before + 1);
  });

  it('stays behind with the edit it belongs to, refused in the same push or in one before', async () => {
    const p = await project();
    const done = p.states.Done;
    await api(ada, `/api/states/${done}`, { allowed_roles: ['admin'] }, 'PATCH');
    const button = await rule(p, NOT_NOW(done));
    const t = await task(p, {}, ada);
    const before = told(ada).length;
    const moved = edit('task', t.id, { state_id: done }, button.id);
    const together = await push(lin, moved, rest(button, { task_id: t.id, after: [moved.id] }));
    assert.equal(together.rejected.length, 2);
    assert.equal(together.rejected[1].reason, together.rejected[0].reason);
    const alone = await push(lin, rest(button, { task_id: t.id, after: [moved.id] }));
    assert.equal(alone.rejected[0].code, 'press_refused');
    assert.equal(told(ada).length, before);
  });

  it('is not done when the button says something else by now, or is off', async () => {
    const p = await project();
    const button = await rule(p, NOT_NOW(p.states.Cancelled));
    const t = await task(p, {}, lin);
    const before = told(lin).length;
    await api(ada, `/api/rules/${button.id}`, { name: 'Not now', project_id: p.id, definition: { v: 1, if: [], ...NOT_NOW(p.states.Backlog) }, base: button.saved_at }, 'PUT');
    assert.equal((await push(ada, rest(button, { task_id: t.id }))).rejected[0].code, 'press_changed');
    await api(ada, `/api/automations/${button.id}`, { enabled: 0 }, 'PATCH');
    assert.equal((await push(ada, rest(row(button.id), { task_id: t.id }))).rejected[0].code, 'press_off');
    assert.equal(told(lin).length, before);
  });

  it('is done although the press has moved the task out of what the button is for', async () => {
    const [from, into] = [await project(), await project()];
    const button = await rule(from, {
      when: { on: 'button' }, if: [{ state: [from.states.Backlog] }],
      then: [{ do: 'move', project: into.id, group: 'backlog' }, { do: 'tell', who: [{ kind: 'creator' }], text: 'Taken: {project}' }],
    });
    const t = await task(from, { state_id: from.states.Backlog }, lin);
    const before = told(lin).length;
    const moved = edit('task', t.id, { project_id: into.id, state_id: into.states.Backlog }, button.id);
    assert.deepEqual((await push(ada, moved, rest(button, { task_id: t.id, after: [moved.id] }))).rejected, []);
    assert.match(told(lin).slice(before)[0].title, /^Taken: Project/);
    // A task of another project that this press did not bring there is not the button's.
    const other = await task(into, {}, lin);
    assert.equal((await push(ada, rest(button, { task_id: other.id }))).rejected.length, 1);
  });

  it('is logged under the numbers the steps have in the button', async () => {
    const p = await project();
    const button = await rule(p, {
      when: { on: 'button', ask: [{ id: 'who', kind: 'person', label: 'Who?' }] },
      then: [{ do: 'priority', to: 'high' }, { do: 'comment', text: 'x' }, { do: 'tell', who: [{ kind: 'answer', ref: 'who' }], text: 'y' }],
    });
    const t = await task(p);
    await push(ada, rest(button, { task_id: t.id, steps: [2] }));
    assert.deepEqual(runs(button.id).at(-1).detail.skipped, [{ index: 2, why: 'nobody' }]);
  });

  it('is refused to a guest, whatever it calls itself', async () => {
    const p = await project();
    const button = await rule(p, NOT_NOW(p.states.Cancelled));
    const t = await task(p, {}, lin);
    const before = told(lin).length;
    const pressed = rest(button, { task_id: t.id });
    for (const entity of ['automation', 'channelRead']) assert.equal((await push(guest, { ...pressed, id: `${pressed.id}-${entity}`, entity } as Mutation)).rejected.length, 1, entity);
    assert.equal(told(lin).length, before);
  });

  it('is refused to somebody who may not open the project', async () => {
    const p = await project({ visibility: 'private' });
    const button = await rule(p, NOT_NOW(p.states.Cancelled));
    const t = await task(p);
    const answer = await raw(lin, '/api/sync/push', { workspaceId: place.ws, clientId: 'x', mutations: [rest(button, { task_id: t.id })] });
    assert.equal(answer.body.rejected.length, 1);
    assert.equal(count(`SELECT count(*) AS n FROM automation_runs WHERE automation_id = ?`, button.id), 0);
  });
});
