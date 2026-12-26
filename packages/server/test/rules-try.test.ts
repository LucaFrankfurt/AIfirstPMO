/**
 * *Try it*, beyond what `rules.test.ts` says of it: the words that would go
 * out, and what a rule that is there already has done before.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { tokenOf, tool } from './doors-kit.ts';
import { ada, all, api, DAY, input, lin, place, project, raw, rule, runs, task, template } from './rules-kit.ts';

const at = (path: string) => `/api/workspaces/${place.ws}${path}`;
const comment = (id: string) => api(ada, at('/comments'), { task_id: id, body: 'go' });
const day = (days: number) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);

describe('trying a rule out', () => {
  it('shows every text with its names filled in, and the log keeps none of them', async () => {
    const p = await project();
    const check = await template({ project_id: p.id, title: 'Check {title}', description: 'By {actor}' });
    const out = await api(ada, at('/webhooks'), { name: 'Chat', url: 'https://example.com/x', direction: 'out', events: [] });
    const both = [{ kind: 'user', ref: lin.id }, { kind: 'user', ref: ada.id }];
    const definition = { when: { on: 'commented' }, then: [
      { do: 'tell', who: both, text: '{identifier} waits for you' }, { do: 'priority', to: 'high' }, { do: 'comment', text: '{actor} asked about {title}' },
      { do: 'file', template: check.id, who: both, each: true }, { do: 'task', title: 'Follow up: {title}', body: 'See {identifier}' }, { do: 'send', hook: out.id, text: '{title} is {state}' },
    ] };
    const mine = await task(p, { title: 'Offer' });
    const { outcome } = await api(ada, at('/rules/try'), { ...input(p, definition), task_id: mine.id });
    assert.deepEqual(outcome.texts, [
      { index: 0, do: 'tell', text: `${mine.identifier} waits for you` }, { index: 2, do: 'comment', text: 'Ada asked about Offer' },
      { index: 3, do: 'task', text: 'Check Offer', more: 'By Ada' }, { index: 4, do: 'task', text: 'Follow up: Offer', more: `See ${mine.identifier}` },
      { index: 5, do: 'send', text: 'Offer is Backlog' },
    ]);
    const made = await rule(p, definition);
    await comment(mine.id);
    const [run] = runs(made.id);
    assert.equal(run.skipped, '');
    assert.doesNotMatch(JSON.stringify(run.detail), /waits for you|asked about|is Backlog/);
  });

  it('shows the real number of days for a clock, and nothing where nobody is told', async () => {
    const p = await project();
    const late = await task(p, { due_date: day(-9) });
    const tell = (who: unknown[]) => input(p, { when: { on: 'due', days: 2 }, then: [{ do: 'tell', who, text: '{days} days late' }] } as never);
    const said = await api(ada, at('/rules/try'), { ...tell([{ kind: 'user', ref: lin.id }]), task_id: late.id });
    assert.deepEqual(said.outcome.texts.map((entry: any) => entry.text), ['9 days late']);
    const nobody = await api(ada, at('/rules/try'), { ...tell([{ kind: 'assignees' }]), task_id: late.id });
    assert.equal(nobody.outcome.texts, undefined);
  });

  it('shows what each entry of a call would write', async () => {
    const p = await project();
    const hook = await api(ada, at('/webhooks'), { name: 'Alerts', direction: 'in', events: '', url: '', enabled: 1, project_id: p.id });
    const definition = { when: { on: 'call', hook: hook.id, key: 'alerts.0.id' }, then: [{ do: 'task', title: '{body.alerts.0.name}', body: 'Now {body.alerts.0.value}' }] };
    const { calls } = await api(ada, at('/rules/try'), { ...input(p, definition), body: { alerts: [{ id: 'a', name: 'Disk', value: 97 }, { id: 'b', name: 'Memory', value: 80 }] } });
    assert.deepEqual(calls.map((call: any) => call.texts), [
      [{ index: 0, do: 'task', text: 'Disk', more: 'Now 97' }], [{ index: 0, do: 'task', text: 'Memory', more: 'Now 80' }],
    ]);
  });

  it('knows what a rule that is there has done once, and a new one starts fresh', async () => {
    const p = await project();
    const definition = { when: { on: 'commented' }, then: [{ do: 'comment', text: 'Welcome' }], options: { once: true } };
    const made = await rule(p, definition);
    const [mine, other] = [await task(p), await task(p)];
    await comment(mine.id);
    const tried = async (extra: Record<string, unknown>, who = ada) => (await api(who, at('/rules/try'), { ...input(p, definition), ...extra })).outcome.skipped;
    assert.deepEqual([await tried({ id: made.id, task_id: mine.id }), await tried({ id: made.id, task_id: other.id }), await tried({ task_id: mine.id })], ['already-run', '', '']);
    assert.equal(runs(made.id).length, 1, 'and trying it is no run');
    const asked = await tool(await tokenOf(ada), 'test_rule', { rule: made.id, task: mine.identifier });
    assert.match(JSON.stringify(asked.would), /once per task, and it had run on this one before/);
  });

  it('knows an alert that has its task already', async () => {
    const p = await project();
    const hook = await api(ada, at('/webhooks'), { name: 'Alerts', direction: 'in', events: '', url: '', enabled: 1, project_id: p.id });
    const { secret } = await api(ada, `/api/webhooks/${hook.id}/secret`);
    const definition = { when: { on: 'call', hook: hook.id, key: 'id' }, then: [{ do: 'task', title: '{body.name}' }, { do: 'tell', who: [{ kind: 'user', ref: lin.id }], text: 'New: {body.name}' }] };
    const made = await rule(p, definition);
    const send = (name: string) => raw({ cookie: '', id: '' }, `/api/hooks/${secret}`, { id: 'a', name });
    const tried = async (extra: Record<string, unknown>) => (await api(ada, at('/rules/try'), { ...input(p, definition), body: { id: 'a', name: 'Disk 95 %' }, ...extra })).calls[0];
    await send('Disk 90 %');
    const [filed] = all<any>(`SELECT id FROM tasks WHERE project_id = ?`, p.id);
    const again = await tried({ id: made.id });
    assert.equal(again.task, filed.id);
    assert.ok(!again.detail.filed && !again.detail.told && !again.texts, 'nothing is filed or said a second time');
    await send('Disk 95 %');
    assert.deepEqual(again.detail, runs(made.id).at(-1).detail, 'as the next call found');
    const fresh = await tried({});
    assert.equal(fresh.detail.filed.length, 1, 'and a new rule would start with it');
  });

  it('says of a rule that has stopped that it has, and of what somebody makes of it what that would do', async () => {
    const [open, secret] = [await project(), await project({ visibility: 'private' })];
    const outside = await template({ name: 'Check', title: 'One more task', target_project_id: open.id });
    const definition = { when: { on: 'commented' }, then: [{ do: 'file', template: outside.id, who: [{ kind: 'user', ref: ada.id }] }] };
    const made = await rule(secret, definition);
    const mine = await task(secret);
    await api(ada, `/api/templates/${outside.id}`, { title: 'Seen: {title}' }, 'PATCH');
    const tried = async (extra: Record<string, unknown>) => (await api(ada, at('/rules/try'), { ...input(secret, definition), id: made.id, task_id: mine.id, ...extra })).outcome;
    assert.deepEqual((await tried({})).detail.skipped, [{ index: 0, why: 'template_moved' }]);
    const asked = await tool(await tokenOf(ada), 'test_rule', { rule: made.id, task: mine.identifier });
    assert.equal(asked.would.did, 'nothing');
    assert.match(JSON.stringify(asked.would), /A person has to read both and save the rule again/);
    const changed = await tried({ definition: { v: 1, options: {}, ...definition, if: [{ project: [secret.id] }] } });
    assert.equal(changed.detail.filed.length, 1, 'saved like that, somebody has read it');
  });

  it('tells an assistant the words as well', async () => {
    const p = await project();
    const made = await rule(p, { when: { on: 'commented' }, then: [{ do: 'priority', to: 'low' }, { do: 'comment', text: 'About {title}' }] });
    const mine = await task(p, { title: 'Offer' });
    const asked = await tool(await tokenOf(ada), 'test_rule', { rule: made.id, task: mine.identifier });
    assert.deepEqual(asked.would_write, [{ step: 2, text: 'About Offer' }]);
    assert.equal(all(`SELECT 1 FROM comments WHERE task_id = ?`, mine.id).length, 0);
  });
});
