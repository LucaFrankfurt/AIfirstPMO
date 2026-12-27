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
import { ada, all, api, count, DAY, guest, lin, max, place, project, raw, read, row, rule, run, runs, task, template, told, type Who } from './rules-kit.ts';

let made = 0;
// A step ahead, so that what was changed a moment ago by hand is never the later of the two.
const clock = new Clock('press-queue', () => Date.now() + 20);
const edit = (entity: string, entityId: string, patch: Record<string, unknown>, button?: string): Mutation =>
  ({ id: `m-${++made}-${Date.now()}`, entity, entityId, op: 'upsert', patch, hlc: clock.now(), ...(button ? { button } : {}) }) as Mutation;
const rest = (button: any, press: Partial<QueuedPress> & { task_id: string }): Mutation => ({
  ...edit('automation', button.id, {}), press: { steps: [1], answers: {}, saved_at: button.saved_at, after: [], ...press },
});
const push = (who: Who, ...mutations: Mutation[]) => api(who, '/api/sync/push', { workspaceId: place.ws, clientId: 'test', mutations });
const patchState = (id: string, state_id: string) => api(ada, `/api/tasks/${id}`, { state_id }, 'PATCH');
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

  it('is each step once, whatever list of them arrives', async () => {
    const p = await project();
    const button = await rule(p, NOT_NOW(p.states.Cancelled));
    const t = await task(p, {}, lin);
    const before = told(lin).length;
    assert.deepEqual((await push(ada, rest(button, { task_id: t.id, steps: [1, 1, 1, 7] }))).rejected, []);
    assert.equal(told(lin).length, before + 1);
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

  it('has what the press said about the task beside it: refused with the same edit', async () => {
    const p = await project();
    const button = await rule(p, { when: { on: 'button' }, then: [{ do: 'move', state: p.states.Done }, { do: 'comment', text: 'Finished' }] });
    const [t, done] = [await task(p, {}, lin), p.states.Done];
    await api(ada, `/api/states/${done}`, { allowed_roles: ['admin'] }, 'PATCH');
    const moved = edit('task', t.id, { state_id: done }, button.id);
    const said = { ...edit('comment', `said-${t.id}`, { workspace_id: place.ws, task_id: t.id, body: 'Finished', author_id: lin.id }, button.id), after: [moved.id] };
    const { rejected } = await push(lin, moved, said);
    assert.deepEqual(rejected.map((entry: any) => entry.id), [moved.id, said.id]);
    assert.equal((await push(lin, said)).rejected[0].code, 'press_refused');
    assert.equal(count(`SELECT count(*) AS n FROM comments WHERE task_id = ?`, t.id), 0);
    await api(ada, `/api/states/${done}`, { allowed_roles: [] }, 'PATCH');
    assert.deepEqual((await push(lin, moved, said)).rejected, []);
    assert.equal(count(`SELECT count(*) AS n FROM comments WHERE task_id = ?`, t.id), 1);
  });

  it('is deleted like any other, and is as good as deleted where the server had never heard of it', async () => {
    const t = await task(await project(), {}, lin);
    const said = crypto.randomUUID();
    const gone = (entity: string, id: string) => ({ ...edit(entity, id, {}), op: 'delete' }) as Mutation;
    for (const entity of ['comment', 'task']) assert.deepEqual((await push(ada, gone(entity, said))).rejected, []);
    assert.equal(count(`SELECT count(*) AS n FROM comments WHERE id = ?`, said) + count(`SELECT count(*) AS n FROM tasks WHERE id = ?`, said), 0);
    assert.deepEqual((await push(ada, edit('comment', said, { task_id: t.id, body: 'Not now' }), gone('comment', said))).rejected, []);
    assert.equal(count(`SELECT count(*) AS n FROM comments WHERE id = ? AND deleted_at IS NOT NULL`, said), 1);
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

  /** A project whose finished tasks a rule hands to people Lin is not among, and a button that finishes one and does everything a button can. */
  const handedOver = async (own: boolean) => {
    const [secret, open] = [await project({ visibility: 'private' }), await project()];
    const { Done } = open.states;
    await rule(open, { when: { on: 'entered', states: [Done] }, then: [{ do: 'move', project: secret.id }] }, { name: 'Hand over' });
    const next = await template({ name: 'Follow-up', title: 'After {title}', project_id: open.id });
    const button = await rule(own ? open : null, {
      when: { on: 'button' },
      then: [{ do: 'move', state: Done }, { do: 'comment', text: 'Finished' }, { do: 'tell', who: [{ kind: 'user', ref: ada.id }], text: 'Finished {title}' },
        { do: 'file', template: next.id, who: [{ kind: 'user', ref: lin.id }], link: 'relates_to' }],
    }, { name: 'Finish' });
    return { secret, open, button };
  };
  const finish = (button: any, id: string, state: string, by = lin) => {
    const moved = edit('task', id, { state_id: state }, button.id);
    const say = (body = 'Finished') => ({ ...edit('comment', crypto.randomUUID(), { task_id: id, body, author_id: by.id }, button.id), after: [moved.id] });
    return { moved, say, tell: (steps = [2, 3]) => rest(button, { task_id: id, steps, after: [moved.id] }) };
  };
  /** What became of it: the comments on it, who was told, and what was filed beside it where. */
  const became = (title: string) => {
    const it: any = all(`SELECT id, project_id FROM tasks WHERE title = ?`, title)[0];
    return {
      project: it.project_id, said: all<any>(`SELECT body FROM comments WHERE task_id = ?`, it.id).map((entry) => entry.body), told: told(ada).filter((entry) => entry.title === `Finished ${title}`).length,
      filed: all<any>(`SELECT t.project_id FROM tasks t JOIN task_relations r ON r.task_id = t.id AND r.related_task_id = ? WHERE t.title = ?`, it.id, `After ${title}`).map((entry) => entry.project_id),
    };
  };

  it('is done where a rule has handed the task on by then, as it is with a connection', async () => {
    for (const own of [true, false]) {
      const { secret, open, button } = await handedOver(own);
      const [here, there] = [await task(open, { title: `Here ${own}` }), await task(open, { title: `There ${own}` })];
      await api(lin, `/api/rules/${button.id}/press`, { task_ids: [here.id] });
      const { moved, say, tell } = finish(button, there.id, open.states.Done);
      // Also when the queue is sent in two parts.
      assert.deepEqual([...(await push(lin, moved, say())).rejected, ...(await push(lin, tell())).rejected], []);
      const online = became(`Here ${own}`);
      assert.deepEqual(online, { project: secret.id, said: ['Finished'], told: 1, filed: [open.id] });
      assert.deepEqual(became(`There ${own}`), online);
    }
  });

  it('says its own comment beside the one of the rule that hands the task on', async () => {
    const [open, secret] = [await project(), await project({ visibility: 'private' })];
    await rule(open, { when: { on: 'entered', states: [open.states.Done] }, then: [{ do: 'comment', text: 'Handed over' }, { do: 'move', project: secret.id }] }, { name: 'Hand over' });
    const button = await rule(open, { when: { on: 'button' }, then: [{ do: 'move', state: open.states.Done }, { do: 'comment', text: 'Finished' }] }, { name: 'Finish' });
    const [here, there] = [await task(open, { title: 'Said here' }), await task(open, { title: 'Said there' })];
    await api(lin, `/api/rules/${button.id}/press`, { task_ids: [here.id] });
    const { moved, say } = finish(button, there.id, open.states.Done);
    assert.deepEqual((await push(lin, moved, say())).rejected, []);
    for (const title of ['Said here', 'Said there']) assert.deepEqual([became(title).project, became(title).said.sort()], [secret.id, ['Finished', 'Handed over']], title);
    assert.equal((await push(lin, say('And another thing'))).rejected.length, 1, 'the button says one thing');
  });

  it('files where the press left the task and tells who leads there, whatever a rule has made of the task since', async () => {
    const next = await template({ name: 'Next', title: 'After {title}' });
    for (const own of [true, false]) for (const moves of [true, false]) {
      const [from, into, on] = [await project(), await project(), await project()];
      for (const [p, who] of [[from, max], [into, ada], [on, guest]] as const) await api(ada, `/api/projects/${p.id}`, { lead_id: who.id }, 'PATCH');
      const left = moves ? into : from;
      await rule(left, { when: { on: 'changed', field: 'priority', to: ['high'] }, then: [{ do: 'move', project: on.id }] }, { name: 'Carry on' });
      const button = await rule(own ? from : null, {
        when: { on: 'button' },
        then: [...(moves ? [{ do: 'move', project: into.id, group: 'backlog' }] : []), { do: 'priority', to: 'high' }, { do: 'comment', text: 'On it' },
          { do: 'file', template: next.id, who: [{ kind: 'actor' }] }, { do: 'tell', who: [{ kind: 'lead' }], text: '{title} from {project}' }],
      }, { name: 'Go' });
      const name = `${own} ${moves}`;
      const [here, there] = [await task(from, { title: `Pressed ${name}` }), await task(from, { title: `Queued ${name}` })];
      await api(lin, `/api/rules/${button.id}/press`, { task_ids: [here.id] });
      const edited = edit('task', there.id, { priority: 'high', ...(moves ? { project_id: into.id, state_id: into.states.Backlog } : {}) }, button.id);
      const said = { ...edit('comment', crypto.randomUUID(), { task_id: there.id, body: 'On it', author_id: lin.id }, button.id), after: [edited.id] };
      const steps = moves ? [3, 4] : [2, 3];
      assert.deepEqual((await push(lin, edited, said, rest(button, { task_id: there.id, steps, after: [edited.id] }))).rejected, [], name);
      const what = (title: string) => [
        read(title === 'Pressed' ? here.id : there.id).project_id, all<any>(`SELECT project_id FROM tasks WHERE title = ?`, `After ${title} ${name}`).map((entry) => entry.project_id),
        [ada, max, guest].map((who) => told(who).filter((entry) => entry.title.startsWith(`${title} ${name} from`)).length),
      ];
      assert.deepEqual(what('Pressed'), [on.id, [left.id], moves ? [1, 0, 0] : [0, 1, 0]], name);
      assert.deepEqual(what('Queued'), what('Pressed'), name);
    }
  });

  it('opens the task to nobody whom the press has taken it away from', async () => {
    const { secret, open, button } = await handedOver(false);
    const t = await task(open, { title: 'Gone' });
    const { moved, say, tell } = finish(button, t.id, open.states.Done);
    assert.deepEqual((await push(lin, moved, say())).rejected, []);
    assert.equal((await push(lin, say('And another thing'))).rejected.length, 1, 'the button says one thing');
    // Not moved again where it is now, whatever steps a device says are left.
    const stands = read(t.id).state_id;
    await patchState(t.id, secret.states.Todo);
    await push(lin, tell([0, 2]));
    assert.deepEqual([read(t.id).state_id === secret.states.Todo, stands === secret.states.Todo, became('Gone').told], [true, false, 1]);
    assert.equal((await push(lin, tell())).rejected.length, 1, 'and once');

    // A press that has been over for a while is over.
    const late = await task(open, { title: 'Late' });
    const second = finish(button, late.id, open.states.Done);
    assert.deepEqual((await push(lin, second.moved)).rejected, []);
    run(`UPDATE applied_mutations SET applied_at = applied_at - 3600000 WHERE id LIKE 'offered:%' OR id = ?`, second.moved.id);
    assert.equal((await push(lin, second.say(), second.tell())).rejected.length, 2);
    // And a task that was never open to her is not made so by naming a button for every project.
    const theirs = await task(secret, { title: 'Theirs' });
    assert.equal((await push(lin, { ...edit('comment', crypto.randomUUID(), { task_id: theirs.id, body: 'x' }, button.id) }, rest(button, { task_id: theirs.id, steps: [2] }))).rejected.length, 2);
    assert.deepEqual([became('Late'), became('Theirs')].map(({ said, told: news }) => [said, news]), [[[], 0], [[], 0]]);
  });

  it('asks what the button is for as pressing it online does, whatever the device says it has done', async () => {
    const p = await project();
    const hook = await api(ada, `/api/workspaces/${place.ws}/webhooks`, { name: 'Deploy', url: 'https://kolibri.invalid/deploy', events: '' });
    const button = await rule(p, { when: { on: 'button' }, if: [{ state: [p.states.Done] }], then: [{ do: 'move', state: p.states.Todo }, { do: 'send', hook: hook.id, text: 'Deploy {title}' }] });
    const sent = () => count(`SELECT count(*) AS n FROM webhook_deliveries WHERE webhook_id = ?`, hook.id);
    const press = async (id: string, ...edits: Mutation[]) => (await push(lin, ...edits, rest(button, { task_id: id, after: edits.map((one) => one.id) }))).rejected.map((one: any) => one.code);
    const t = await task(p);
    assert.equal((await api(lin, `/api/rules/${button.id}/press`, { task_ids: [t.id] })).results[0].outcome.skipped, 'conditions');
    assert.deepEqual(await press(t.id), ['press_unfit']);
    // Nor does an edit that says it was the button's make the task one the button is for.
    assert.deepEqual(await press(t.id, edit('task', t.id, { priority: 'low' }, button.id)), ['press_unfit']);
    assert.equal(sent(), 0);

    await api(ada, `/api/tasks/${t.id}`, { state_id: p.states.Done }, 'PATCH');
    const moved = edit('task', t.id, { state_id: p.states.Todo }, button.id);
    assert.deepEqual(await press(t.id, moved), [], 'the press took it out of Done itself');
    assert.equal(sent(), 1);
    // Once for that press: the same edits named again are not another.
    assert.deepEqual((await push(lin, rest(button, { task_id: t.id, after: [moved.id] }))).rejected.map((one: any) => one.code), ['press_unfit']);
    assert.equal(sent(), 1);

    // One whose rest was taken back leaves nothing behind for a later one.
    await api(ada, `/api/tasks/${t.id}`, { state_id: p.states.Done }, 'PATCH');
    await push(lin, edit('task', t.id, { state_id: p.states.Todo }, button.id));
    run(`UPDATE applied_mutations SET applied_at = applied_at - 60000 WHERE id LIKE 'offered:%'`);
    assert.deepEqual(await press(t.id, edit('task', t.id, { priority: 'high' }, button.id)), ['press_unfit']);
  });

  it('is what the button is for as long as only the press itself has touched the task', async () => {
    const p = await project();
    const button = await rule(p, { when: { on: 'button' }, if: [{ quiet: 3 }], then: [{ do: 'comment', text: 'Still wanted?' }, { do: 'tell', who: [{ kind: 'creator' }], text: 'Asked' }] });
    const t = await task(p, {}, lin);
    run(`UPDATE tasks SET touched_at = ? WHERE id = ?`, Date.now() - 5 * DAY, t.id);
    const said = edit('comment', crypto.randomUUID(), { workspace_id: place.ws, task_id: t.id, body: 'Still wanted?', author_id: ada.id }, button.id);
    assert.deepEqual((await push(ada, said, rest(button, { task_id: t.id }))).rejected, []);
    assert.equal(told(lin).at(-1).title, 'Asked');
  });

  it('is each step once and in its order, whatever numbers a device sends', async () => {
    const p = await project();
    const button = await rule(p, { when: { on: 'button' }, then: [{ do: 'priority', to: 'high' }, { do: 'tell', who: [{ kind: 'creator' }], text: 'First' }, { do: 'tell', who: [{ kind: 'creator' }], text: 'Second' }] });
    const t = await task(p, {}, lin);
    const before = told(lin).length;
    const steps = [2, ...Array(20_000).fill(1), 2, 7, -1, 1.5, '1', null] as number[];
    assert.deepEqual((await push(ada, rest(button, { task_id: t.id, steps }))).rejected, []);
    assert.deepEqual(told(lin).slice(before).map((entry) => entry.title), ['First', 'Second']);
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
