/**
 * What a rule was, who changed it, and that every bit of it comes back.
 *
 * The history is what makes it safe that a team shares its rules. So nothing
 * that changes what happens may be missing from it, and a version is brought
 * back into the workspace as it is by then: labels merged, columns gone.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ada, api, input, lin, patch, place, project, raw, read, row, rule, task, template, type Project } from './rules-kit.ts';

const at = (path: string) => `/api/workspaces/${place.ws}${path}`;
const switchRule = (id: string, enabled: number, who = ada) => raw(who, `/api/automations/${id}`, { enabled }, 'PATCH');
const versions = (id: string): Promise<any[]> => api(ada, `/api/rules/${id}/versions`);
/** Newest first: what happened, and by whom. */
const lines = async (id: string) => (await versions(id)).map((entry) => [entry.what, entry.actor_id === ada.id ? 'Ada' : entry.actor_id === lin.id ? 'Lin' : entry.actor_id]);
const restore = (id: string, version: string, who = ada) => raw(who, `/api/rules/${id}/versions/${version}/restore`, {});
const column = async (p: Project, name: string) => { p.states[name] = (await api(ada, at('/states'), { project_id: p.id, name, group_key: 'started' })).id; };
const label = async (p: Project, name: string) => { p.labels[name] = (await api(ada, at('/labels'), { project_id: p.id, name })).id; };
const high = [{ do: 'priority', to: 'high' }];

describe('the place of a rule in the list', () => {
  it('is in its history with whoever moved it, and comes back', async () => {
    const p = await project();
    const going = (state: string) => ({ when: { on: 'entered', states: [p.states['In Progress']] }, then: [{ do: 'move', state }] });
    await rule(p, going(p.states['In Review']), { name: 'To review' });
    const second = await rule(p, going(p.states.Done), { name: 'To done' });
    const lands = async () => { const one = await task(p); await patch(one.id, { state_id: p.states['In Progress'] }); return read(one.id).state_id; };
    assert.equal(await lands(), p.states['In Review'], 'the first in the list moves it');
    await api(lin, `/api/automations/${second.id}`, { sort_order: '0' }, 'PATCH');
    assert.equal(await lands(), p.states.Done);
    assert.deepEqual(await lines(second.id), [['moved', 'Lin'], ['saved', 'Ada']]);

    const [, before] = await versions(second.id);
    assert.equal((await restore(second.id, before.id)).status, 200);
    assert.equal(row(second.id).sort_order, second.sort_order);
    assert.equal(await lands(), p.states['In Review'], 'as before it was moved');
    assert.deepEqual(await lines(second.id), [['moved', 'Ada'], ['moved', 'Lin'], ['saved', 'Ada']], 'its place is all that has changed');
  });
});

describe('a save that switches the rule as well', () => {
  it('does both at once, and the history says both', async () => {
    const p = await project();
    const made = await rule(p, { when: { on: 'commented' }, then: high }, { enabled: false });
    const saved = await api(lin, `/api/rules/${made.id}`, { ...input(p, { when: { on: 'created' }, then: high }, { enabled: 1 }), base: made.saved_at }, 'PUT');
    assert.equal(saved.enabled, 1);
    assert.deepEqual(await lines(made.id), [['on', 'Lin'], ['saved', 'Lin'], ['saved', 'Ada']]);
    await api(ada, `/api/rules/${made.id}`, { ...input(p, { when: { on: 'commented' }, then: high }), base: saved.saved_at }, 'PUT');
    assert.equal(row(made.id).enabled, 1, 'a save that says nothing about it leaves it on');
    assert.deepEqual((await lines(made.id))[0], ['saved', 'Ada']);
  });

  it('repairs one that was switched off because its column had gone', async () => {
    const p = await project();
    await column(p, 'Lab');
    const made = await rule(p, { when: { on: 'entered', states: [p.states.Lab] }, then: high });
    await api(lin, `/api/states/${p.states.Lab}`, undefined, 'DELETE');
    assert.deepEqual([row(made.id).enabled, row(made.id).paused_reason], [0, 'gone:state:Lab']);
    const [off] = await versions(made.id);
    assert.deepEqual([off.what, off.actor_id, off.snapshot.paused_reason], ['off', lin.id, 'gone:state:Lab'], 'whoever deleted the column, and why it stopped');
    await api(ada, `/api/rules/${made.id}`, {
      ...input(p, { when: { on: 'entered', states: [p.states.Done] }, then: high }, { enabled: true }), base: row(made.id).saved_at,
    }, 'PUT');
    assert.deepEqual([row(made.id).enabled, row(made.id).paused_reason], [1, null]);
    assert.deepEqual((await lines(made.id)).slice(0, 2), [['on', 'Ada'], ['saved', 'Ada']]);
  });
});

describe('a rule that uses another system', () => {
  it('is an administrator’s to switch on, and anybody’s to stop', async () => {
    const p = await project();
    const hook = await api(ada, at('/webhooks'), { name: 'Chat', direction: 'out', events: '', url: 'https://chat.example.com/x', enabled: 1 });
    const made = await rule(p, { when: { on: 'created' }, then: [{ do: 'send', hook: hook.id, text: '{title}' }] }, { enabled: false });
    assert.equal((await switchRule(made.id, 1, lin)).status, 403);
    assert.equal(row(made.id).enabled, 0);
    assert.equal((await switchRule(made.id, 1)).status, 200);
    assert.equal((await switchRule(made.id, 0, lin)).status, 200, 'stopping one asks nobody');
    assert.equal((await switchRule(made.id, 1, lin)).status, 403);
    const plain = await rule(p, { when: { on: 'created' }, then: high }, { enabled: false });
    assert.equal((await switchRule(plain.id, 1, lin)).status, 200, 'every other rule of the project is the team’s');
    // On is one value, and nobody gets around the question with another that would read as on.
    for (const other of [2, -1, 0.5, '1', null]) assert.equal((await switchRule(made.id, other as number, lin)).status, 400, String(other));
    assert.equal(row(made.id).enabled, 0);
  });
});

describe('an earlier version', () => {
  it('knows a merged label by its name, in a rule that is there and in one that was deleted', async () => {
    const [a, b] = [await project(), await project()];
    for (const p of [a, b]) await label(p, 'Nova');
    const definition = { when: { on: 'changed', field: 'labels', to: [a.labels.Nova] }, then: high };
    const [kept, gone] = [await rule(a, definition, { name: 'Kept' }), await rule(a, definition, { name: 'Gone' })];
    await api(ada, `/api/automations/${gone.id}`, undefined, 'DELETE');
    await api(ada, at('/labels/merge'), { names: ['Nova'], dry_run: false });
    assert.equal((await restore(kept.id, (await versions(kept.id)).at(-1).id)).status, 200);
    assert.equal((await restore(gone.id, (await versions(gone.id))[0].id)).status, 200);
    const [shared] = (await api(ada, at(`/labels`))).filter((one: any) => one.name === 'Nova' && !one.project_id);
    for (const { id } of [kept, gone]) {
      assert.deepEqual([JSON.parse(row(id).definition).when.to, row(id).enabled, row(id).paused_reason], [[shared.id], 1, null]);
    }
  });

  it('is let in again by the private project that had read it, and by no other word of it', async () => {
    const secret = await project({ visibility: 'private' });
    const wide = await rule(null, { when: { on: 'created' }, then: [{ do: 'priority', to: 'high' }] });
    await api(ada, `/api/projects/${secret.id}/let-in`, { rule_id: wide.id, allow: true, saved_at: wide.saved_at });
    const [first] = await api(ada, `/api/rules/${wide.id}/versions`);
    const lets = async () => (await api(ada, `/api/projects/${secret.id}/let-in`)).find((entry: any) => entry.rule.id === wide.id).let_in;
    const definition = { ...wide.definition, then: [{ do: 'priority', to: 'low' }] };
    await api(ada, `/api/rules/${wide.id}`, { name: 'Rule', project_id: null, definition, base: wide.saved_at }, 'PUT');
    assert.equal(await lets(), false);
    await api(ada, `/api/rules/${wide.id}/versions/${first.id}/restore`, {});
    assert.equal(await lets(), true);
  });

  it('is back and switched off where a column of it is gone, and says which', async () => {
    const p = await project();
    await column(p, 'Lab');
    const made = await rule(p, { when: { on: 'entered', states: [p.states.Lab] }, then: high });
    await api(ada, `/api/automations/${made.id}`, undefined, 'DELETE');
    await api(ada, `/api/states/${p.states.Lab}`, undefined, 'DELETE');
    const back = await restore(made.id, (await versions(made.id))[0].id);
    assert.equal(back.status, 200, JSON.stringify(back.body));
    assert.deepEqual([row(made.id).deleted_at, row(made.id).enabled, row(made.id).paused_reason], [null, 0, 'gone:state:Lab']);
    assert.equal((await switchRule(made.id, 1)).status, 400, 'and is not switched on as it is');
  });

  it('is refused whoever could not have saved it, however much of it is gone', async () => {
    const p = await project();
    await column(p, 'Lab');
    const hook = await api(ada, at('/webhooks'), { name: 'Out', direction: 'out', events: '', url: 'https://out.example.com/x', enabled: 1 });
    const made = await rule(p, { when: { on: 'entered', states: [p.states.Lab] }, then: [{ do: 'send', hook: hook.id }] });
    await api(ada, `/api/automations/${made.id}`, undefined, 'DELETE');
    await api(ada, `/api/states/${p.states.Lab}`, undefined, 'DELETE');
    assert.equal((await restore(made.id, (await versions(made.id))[0].id, lin)).status, 400);
    assert.ok(row(made.id).deleted_at);
  });
});

describe('an earlier version that names what somebody may not see', () => {
  it('is refused, and not taken for one whose project has gone', async () => {
    const [p, secret] = [await project(), await project({ visibility: 'private' })];
    const made = await rule(p, { when: { on: 'commented' }, then: [{ do: 'move', project: secret.id }] });
    const version = (await versions(made.id))[0].id;
    await api(lin, `/api/rules/${made.id}`, { ...input(p, { when: { on: 'commented' }, then: high }), base: made.saved_at }, 'PUT');
    assert.equal((await restore(made.id, version, lin)).status, 400);
    assert.deepEqual([row(made.id).enabled, JSON.parse(row(made.id).definition).then], [1, high]);
    await api(ada, `/api/projects/${secret.id}`, undefined, 'DELETE');
    assert.equal((await restore(made.id, version, lin)).status, 200);
    assert.deepEqual([row(made.id).enabled, row(made.id).paused_reason], [0, 'gone:project:'], 'nor is it named to her');
  });
});

describe('one rule in the place of several', () => {
  it('is offered by what the templates say now, whenever each rule was saved', async () => {
    const files = async (p: Project, title: string) => {
      const check = await template({ project_id: p.id, name: 'Check', title });
      return rule(p, { when: { on: 'commented' }, then: [{ do: 'file', template: check.id, who: [{ kind: 'lead' }] }] }, { name: 'Check' });
    };
    const [early, late] = [await files(await project(), 'Look'), await files(await project(), 'Look twice')];
    await api(ada, `/api/templates/${JSON.parse(row(early.id).definition).then[0].template}`, { title: 'Look twice' }, 'PATCH');
    const groups = (await api(ada, at('/rules/same'))).map((group: any) => group.rules.map((entry: any) => entry.id));
    assert.deepEqual(groups, [[early.id, late.id]]);
  });

  it('taken back, brings each back on its own and names the project where it had to stay off', async () => {
    const projects = [await project(), await project(), await project(), await project()];
    const olds: string[] = [];
    for (const p of projects) {
      await column(p, 'Lab');
      olds.push((await rule(p, { when: { on: 'entered', states: [p.states.Lab] }, then: high }, { name: 'Lab' })).id);
    }
    const group = (await api(ada, at('/rules/same'))).find((one: any) => one.rules.length === 4);
    const { rule: one, replaced } = await api(ada, at('/rules/same'), { rules: group.rules.map((entry: any) => entry.id) });
    assert.equal(one.sort_order, row(olds[0]).sort_order, 'in the place of the first');
    assert.deepEqual(await lines(one.id), [['saved', 'Ada']], 'put there, not moved there');
    // One project has lost the column by then, and one is not there at all.
    await api(ada, `/api/states/${projects[2].states.Lab}`, undefined, 'DELETE');
    await api(ada, `/api/projects/${projects[3].id}`, undefined, 'DELETE');
    const undone = await api(ada, at('/rules/same/undo'), { rule: one.id, replaced });
    const { name } = await api(ada, `/api/projects/${projects[2].id}`);
    assert.deepEqual(undone, { back: 3, off: [name] });
    assert.deepEqual(olds.map((id) => [!!row(id).deleted_at, row(id).enabled, row(id).paused_reason]), [
      [false, 1, null], [false, 1, null], [false, 0, 'gone:state:Lab'], [true, row(olds[3]).enabled, row(olds[3]).paused_reason],
    ]);
    assert.ok(row(one.id).deleted_at);
  });
});
