/**
 * Deleting a column in one request, and taking it back.
 *
 * What it must not do is most of it: the cards go to another column and nobody
 * moved them, so no rule may run for them and nobody is told that their work
 * was finished or sent back.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { ada, all, api, DAY, get, guest, lin, max, patch, place, project, raw, read, row, rule, run, task, told, type Project } from './rules-kit.ts';

const remove = (state: string, body: Record<string, unknown> = {}, who = ada) => api(who, `/api/states/${state}/remove`, body);
const refused = async (state: string, body: Record<string, unknown>, who = ada) => (await raw(who, `/api/states/${state}/remove`, body)).status;
const undo = (state: string, removal: string, who = ada) => api(who, `/api/states/${state}/remove/${removal}/undo`, {});
const at = (id: string): string => get<any>(`SELECT s.name FROM tasks t JOIN states s ON s.id = t.state_id WHERE t.id = ?`, id).name;
const waitsFor = (id: string): string[] => JSON.parse(row(id).definition).when.states;
const notices = () => all<any>(`SELECT kind FROM notifications`).map((one) => one.kind);
const live = (state: string) => !get<any>(`SELECT deleted_at FROM states WHERE id = ?`, state).deleted_at;

beforeEach(() => { run(`DELETE FROM notifications`); });

/** A project with a column named Lab beside In Progress. */
async function shop(name = 'Lab'): Promise<Project & { lab: string }> {
  const p = await project();
  const lab = (await api(ada, `/api/workspaces/${place.ws}/states`, { project_id: p.id, name, group_key: 'started' })).id;
  return { ...p, lab };
}

describe('deleting a column', () => {
  it('moves its cards without setting off a rule, its own or one that waits where they go', async () => {
    const p = await shop();
    const doing = p.states['In Progress'];
    const its = await rule(p, { when: { on: 'entered', states: [p.lab] }, then: [{ do: 'comment', text: 'Checked in' }] });
    await rule(p, { when: { on: 'entered', states: [doing] }, then: [{ do: 'task', title: 'Set up {identifier}', who: [] }] });
    run(`UPDATE automations SET enabled = 0 WHERE id <> ?`, its.id);
    const cards = [await task(p), await task(p), await task(p)];
    for (const card of cards) await patch(card.id, { state_id: p.lab });
    run(`UPDATE automations SET enabled = 1 WHERE project_id = ?`, p.id);
    run(`UPDATE tasks SET updated_at = ?, touched_at = ? WHERE project_id = ?`, 5000, 4000, p.id);
    run(`DELETE FROM notifications`);

    const answer = await remove(p.lab, { tasks_to: doing, rules_to: doing });
    assert.deepEqual([answer.tasks, answer.rules, answer.left], [3, 1, []]);
    assert.equal(live(p.lab), false);
    assert.deepEqual([row(its.id).enabled, waitsFor(its.id)], [1, [doing]]);
    for (const card of cards) {
      const now = read(card.id);
      assert.deepEqual([at(card.id), now.priority, now.updated_at, now.touched_at], ['In Progress', 'none', 5000, 4000], 'nobody has touched it');
      assert.equal(get<any>(`SELECT count(*) AS n FROM comments WHERE task_id = ?`, card.id).n, 1, 'the one from when it came');
      const line = get<any>(`SELECT * FROM activities WHERE task_id = ? ORDER BY seq DESC LIMIT 1`, card.id);
      assert.deepEqual([line.field, line.old_value, line.new_value, line.actor_id, line.via], ['state_id', p.lab, doing, ada.id, null], 'its trail says where it went');
    }
    assert.equal(all(`SELECT id FROM tasks WHERE project_id = ?`, p.id).length, 3, 'no task was filed');
  });

  it('tells nobody that their work was finished or sent back', async () => {
    const p = await shop();
    const [back, on] = [await task(p, { state_id: p.lab, assignees: [lin.id] }), await task(p, { state_id: p.states['In Review'], assignees: [lin.id], reviewer_id: max.id })];
    run(`DELETE FROM notifications`);
    await remove(p.lab, { tasks_to: p.states.Todo });
    await remove(p.states['In Review'], { tasks_to: p.states.Done });
    assert.deepEqual([at(back.id), at(on.id)], ['Todo', 'Done']);
    assert.ok(read(on.id).completed_at, 'finished it is all the same');
    assert.deepEqual(notices(), []);
  });

  it('switches the rules that need it off, unless they may use another', async () => {
    const p = await shop();
    const one = await rule(p, { when: { on: 'entered', states: [p.lab] }, then: [{ do: 'priority', to: 'high' }] });
    const answer = await remove(p.lab);
    assert.deepEqual([answer.tasks, answer.rules], [0, 0]);
    assert.deepEqual([row(one.id).enabled, row(one.id).paused_reason], [0, 'gone:state:Lab']);
    assert.equal(told(ada, 'rule_problem').length, 1, 'whoever saved it hears that it stopped');
  });

  it('names a rule that is somebody else’s, and leaves it to them', async () => {
    // By a name no other project has: with a second one of it, the rule would not be about this one.
    const p = await shop('Dark room');
    const theirs = await rule(null, { when: { on: 'entered', states: [p.lab] }, then: [{ do: 'priority', to: 'high' }] }, { name: 'For everybody' });
    const answer = await remove(p.lab, { rules_to: p.states.Todo }, lin);
    assert.deepEqual([answer.rules, answer.left, row(theirs.id).enabled], [0, ['For everybody'], 0]);
  });

  it('takes the project’s columns for new work and for arrivals along', async () => {
    const p = await shop();
    await api(ada, `/api/projects/${p.id}`, { default_state_id: p.lab, arrival_state_id: p.lab }, 'PATCH');
    const { id } = await remove(p.lab, { tasks_to: p.states.Todo });
    const named = () => { const { default_state_id, arrival_state_id } = get<any>(`SELECT * FROM projects WHERE id = ?`, p.id); return [default_state_id, arrival_state_id]; };
    assert.deepEqual(named(), [p.states.Todo, p.states.Todo]);
    await undo(p.lab, id);
    assert.deepEqual(named(), [p.lab, p.lab]);
  });

  it('does all of it or nothing', async () => {
    const p = await shop();
    const other = await project();
    const card = await task(p, { state_id: p.lab });
    const its = await rule(p, { when: { on: 'entered', states: [p.lab] }, then: [{ do: 'priority', to: 'high' }] });
    await api(ada, `/api/states/${p.states['In Progress']}`, { needs: ['due_date'], needs_mode: 'refuse' }, 'PATCH');
    await api(ada, `/api/states/${p.states.Done}`, { allowed_roles: ['admin'] }, 'PATCH');
    const answers = [
      await refused(p.lab, {}),
      await refused(p.lab, { tasks_to: other.states.Todo }),
      await refused(p.lab, { tasks_to: p.states['In Progress'], rules_to: p.states.Todo }),
      await refused(p.lab, { tasks_to: p.states.Done }, lin),
      await refused(p.lab, { tasks_to: p.states.Todo, rules_to: other.states.Todo }),
      await refused(p.lab, { tasks_to: p.states.Todo }, guest),
    ];
    assert.deepEqual(answers, [400, 400, 409, 403, 400, 403]);
    assert.deepEqual([live(p.lab), at(card.id), waitsFor(its.id), row(its.id).enabled], [true, 'Lab', [p.lab], 1]);
    for (const [name, id] of Object.entries(other.states)) if (name !== 'Todo') await remove(id);
    assert.equal(await refused(other.states.Todo, {}), 400, 'the last one stays');
  });

  it('puts no card of the trash where it could not have been moved', async () => {
    const p = await shop();
    const { Todo: todo, Done: done } = p.states;
    await api(ada, `/api/projects/${p.id}`, { default_state_id: todo }, 'PATCH');
    // Kept to administrators, and to what somebody has looked at.
    await api(ada, `/api/states/${done}`, { allowed_roles: ['admin'], needs: ['reviewer'], needs_mode: 'refuse' }, 'PATCH');
    const binned = async (extra: Record<string, unknown> = {}) => {
      const card = await task(p, { state_id: p.lab, ...extra });
      await api(ada, `/api/tasks/${card.id}`, undefined, 'DELETE');
      return String(card.id);
    };
    const lab = async () => (await api(ada, `/api/workspaces/${place.ws}/states`, { project_id: p.id, name: 'Lab', group_key: 'started' })).id;

    const hers = await binned({ reviewer_id: max.id });
    const { id } = await remove(p.lab, { tasks_to: done }, lin);
    assert.equal(at(hers), 'Todo', 'not Lin’s column to fill, so it waits where new tasks start');
    await undo(p.lab, id, lin);
    assert.equal(at(hers), 'Lab');

    const lacks = await binned();
    await remove(p.lab, { tasks_to: done });
    assert.deepEqual([at(hers), at(lacks)], ['Done', 'Todo'], 'and an administrator’s only for what the column takes');
    await patch(lacks, { title: 'Back' });
    assert.deepEqual([at(lacks), read(lacks).deleted_at], ['Todo', null]);

    // With nowhere this person may put a card, it is refused like one that stands on the board.
    p.lab = await lab();
    const last = await binned();
    for (const state of [...Object.values(p.states), ...all<any>(`SELECT id FROM states WHERE project_id = ? AND deleted_at IS NULL`, p.id).map((one) => one.id)]) {
      if (state !== p.lab) await api(ada, `/api/states/${state}`, { allowed_roles: ['admin'] }, 'PATCH');
    }
    assert.equal(await refused(p.lab, { tasks_to: done }, lin), 403);
    assert.deepEqual([live(p.lab), at(last)], [true, 'Lab']);
  });

  it('of a private project is nobody’s who cannot open it', async () => {
    const p = await project({ visibility: 'private' });
    assert.equal(await refused(p.states.Todo, {}, lin), 404);
  });
});

describe('taking it back', () => {
  it('brings the column, the cards and the rules back as they were, and what has happened since stays', async () => {
    const p = await shop();
    const doing = p.states['In Progress'];
    const pointed = await rule(p, { when: { on: 'entered', states: [p.lab] }, then: [{ do: 'comment', text: 'Checked in' }] });
    const cards = [await task(p, { state_id: p.lab }), await task(p, { state_id: p.lab, assignees: [lin.id] }), await task(p, { state_id: p.lab })];
    const [stays, moved, gone] = cards.map((card) => String(card.id));
    const lain = Date.now() - 9 * DAY;
    run(`UPDATE tasks SET state_since = ?, touched_at = ? WHERE project_id = ?`, lain, lain, p.id);
    await api(ada, `/api/tasks/${gone}`, undefined, 'DELETE');
    const { id } = await remove(p.lab, { tasks_to: doing, rules_to: doing });
    assert.ok(read(stays).state_since > lain, 'it came to its new column today');
    await patch(moved, { state_id: p.states.Todo });
    run(`DELETE FROM notifications`);
    const said = () => get<any>(`SELECT count(*) AS n FROM comments WHERE body = 'Checked in'`).n;
    const before = said();

    assert.deepEqual(await undo(p.lab, id), { tasks: 1 });
    assert.ok(live(p.lab));
    assert.deepEqual([at(stays), read(stays).state_since, read(stays).touched_at], ['Lab', lain, lain]);
    assert.equal(at(moved), 'Todo', 'somebody has decided otherwise');
    assert.deepEqual([waitsFor(pointed.id), row(pointed.id).enabled], [[p.lab], 1]);
    assert.deepEqual([said(), notices()], [before, []], 'and nothing runs on the way back');
    // One from the trash is where it was when it is brought back.
    await patch(gone, { title: 'Back again' });
    assert.equal(at(gone), 'Lab');
    assert.equal((await raw(ada, `/api/states/${p.lab}/remove/${id}/undo`, {})).status, 404, 'once');
  });

  it('switches on the rules the deletion switched off, and says when a task had been finished', async () => {
    const p = await shop();
    const [off, already] = [
      await rule(p, { when: { on: 'entered', states: [p.states.Done] }, then: [{ do: 'priority', to: 'low' }] }),
      await rule(p, { when: { on: 'entered', states: [p.states.Done] }, then: [{ do: 'priority', to: 'low' }] }, { enabled: false }),
    ];
    const card = await task(p, { state_id: p.states.Done });
    run(`UPDATE tasks SET completed_at = 1000 WHERE id = ?`, card.id);
    const { id } = await remove(p.states.Done, { tasks_to: p.states.Todo });
    assert.deepEqual([row(off.id).enabled, read(card.id).completed_at], [0, null]);
    await undo(p.states.Done, id);
    assert.deepEqual([row(off.id).enabled, row(off.id).paused_reason, row(already.id).enabled], [1, null, 0]);
    assert.deepEqual([at(card.id), read(card.id).completed_at], ['Done', 1000]);
  });

  it('leaves the rules let in where they were, and stopped where nobody had let them in', async () => {
    const p = await shop(`Lab ${Date.now()}`);
    const [secret, other] = [await project({ visibility: 'private' }), await project({ visibility: 'private' })];
    const wide = await rule(null, { when: { on: 'created' }, if: [{ not: { state: [p.lab] } }], then: [{ do: 'priority', to: 'high' }] });
    await api(ada, `/api/projects/${secret.id}/let-in`, { rule_id: wide.id, allow: true, saved_at: wide.saved_at });
    const runsIn = async (one: Project) => read((await task(one)).id).priority === 'high';
    assert.deepEqual([await runsIn(secret), await runsIn(other)], [true, false]);
    const { id } = await remove(p.lab, { rules_to: p.states.Todo });
    assert.equal(await runsIn(secret), false, 'it says something else now, and nobody there has read that');
    await undo(p.lab, id);
    assert.deepEqual(JSON.parse(row(wide.id).definition).if, [{ not: { state: [p.lab] } }]);
    assert.deepEqual([await runsIn(secret), await runsIn(other)], [true, false]);
  });

  it('leaves a rule off that misses another column by now, and says which', async () => {
    const p = await shop();
    const next = (await api(ada, `/api/workspaces/${place.ws}/states`, { project_id: p.id, name: 'Next', group_key: 'started' })).id;
    const one = await rule(p, { when: { on: 'entered', states: [p.lab] }, then: [{ do: 'move', state: next }] });
    const { id } = await remove(p.lab);
    const second = await remove(next);
    await undo(p.lab, id);
    assert.deepEqual([row(one.id).enabled, row(one.id).paused_reason], [0, 'gone:state:Next']);
    assert.equal((await raw(ada, `/api/automations/${one.id}`, { enabled: 1 }, 'PATCH')).status, 400, 'as switching it on by hand would answer');
    await undo(next, second.id);
    assert.equal(row(one.id).enabled, 0, 'the second deletion had not switched it off');
    assert.equal((await raw(ada, `/api/automations/${one.id}`, { enabled: 1 }, 'PATCH')).status, 200);
  });

  it('is for whoever did it and the administrators', async () => {
    const p = await shop();
    const { id } = await remove(p.lab, {}, lin);
    assert.equal((await raw(max, `/api/states/${p.lab}/remove/${id}/undo`, {})).status, 403);
    await undo(p.lab, id);
    assert.ok(live(p.lab));
  });
});
