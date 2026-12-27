/**
 * Who set a rule off: as a condition it can ask, and as a name in what it
 * leaves behind.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SENT_BACK, TRIGGERS, type RuleMaker } from '@kolibri/shared';
import { base, tokenOf, tool, withToken } from './doors-kit.ts';
import { ada, all, api, DAY, get, input, lin, max, patch, place, project, raw, read, rule, run, runs, task, template, told, type Project } from './rules-kit.ts';

const { serverClock } = await import('../src/kernel/write-path/bootstrap.ts');
const { conversationFor, postVisitorMessage } = await import('../src/modules/support/support.ts');

const at = (path: string) => `/api/workspaces/${place.ws}${path}`;
const by = (...makers: RuleMaker[]) => [{ by: makers }];
const high = [{ do: 'priority', to: 'high' }];
/** Which of the tasks the rule took. */
const taken = (ruleId: string, tasks: { id: string }[]): boolean[] => tasks.map((one) => runs(ruleId).some((run) => run.task_id === one.id && run.skipped === ''));

describe('who made the change', () => {
  /** One new task through each door, as Ada. */
  const through = async (p: Project) => {
    const [assistant, script] = [await tokenOf(ada), await tokenOf(ada)];
    const byHand = await task(p, { title: 'By hand' });
    const made = await tool(assistant, 'create_task', { project: p.id, title: 'By an assistant' });
    const called = (await withToken(script, at('/tasks'), { project_id: p.id, title: 'By a script' })).body;
    return [byHand, { id: made.id }, called];
  };

  it('is a person, an assistant or another system, whosever name all three have', async () => {
    const p = await project();
    const made = await Promise.all((['person', 'assistant', 'system'] as const).map((maker) => rule(p, { when: { on: 'created' }, if: by(maker), then: [{ do: 'comment', text: maker }] })));
    const either = await rule(p, { when: { on: 'created' }, if: by('person', 'system'), then: [{ do: 'comment', text: 'either' }] });
    const tasks = await through(p);
    assert.deepEqual(made.map((one) => taken(one.id, tasks)), [[true, false, false], [false, true, false], [false, false, true]]);
    assert.deepEqual(taken(either.id, tasks), [true, false, true]);
    const [missed] = runs(made[0].id).filter((run) => run.skipped === 'conditions');
    assert.deepEqual(missed.detail.missed, [{ by: ['person'] }], 'and the log says that this is what did not fit');
  });

  it('is another system at every door a token has: a push, a report, a chat, a template, a button', async () => {
    const p = await project();
    await api(ada, `/api/workspaces/${place.ws}`, { features: { support: true } }, 'PATCH');
    const script = await tokenOf(ada);
    const call = async (path: string, body: unknown = {}) => (await withToken(script, path, body)).body;
    const push = async (...mutations: Record<string, unknown>[]) => (await call('/api/sync/push', { workspaceId: place.ws, clientId: 'script', mutations: mutations.map((one) => ({ id: crypto.randomUUID(), op: 'upsert', hlc: serverClock.now(), ...one })) })).rejected;

    const share = await api(ada, at('/shares'), { kind: 'intake', project_id: p.id, name: 'Report' });
    await fetch(`${base()}/s/${share.token}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ title: 'Broken' }), redirect: 'manual' });
    const widget = await api(ada, at('/widgets'), { project_id: p.id, name: 'Help', identity: 'anonymous' });
    const chat = conversationFor(get(`SELECT * FROM widgets WHERE id = ?`, widget.id)!, { id: 'v1', name: 'Grace', email: null, verified: false });
    postVisitorMessage(chat, 'The printer is on fire');
    const pushed = crypto.randomUUID();
    assert.deepEqual(await push({ entity: 'task', entityId: pushed, patch: { project_id: p.id, title: 'By a script that syncs' } }), []);

    const made = [
      { id: pushed },
      (await call(`/api/intakes/${get<any>(`SELECT id FROM intakes WHERE project_id = ?`, p.id).id}/accept`)).task,
      (await call(`/api/conversations/${chat.id}/task`)).task,
      await call(`/api/templates/${(await template({ project_id: p.id })).id}/apply`),
    ];
    const created = (id: string) => get<any>(`SELECT via FROM activities WHERE task_id = ? AND verb = 'created'`, id).via;
    assert.deepEqual(made.map((one) => created(one.id)), ['api', 'api', 'api', 'api']);

    // What is left of a press, and an edit that says it was one: the button's name, and the token's door.
    const button = await rule(p, { when: { on: 'button' }, then: [{ do: 'priority', to: 'high' }, { do: 'tell', who: [{ kind: 'user', ref: lin.id }], text: 'Look' }, { do: 'finish_subtasks' }] }, { name: 'Now' });
    const part = await task(p, { parent_id: made[1].id });
    assert.deepEqual(await push(
      { id: 'by-1', entity: 'task', entityId: made[1].id, patch: { priority: 'high' }, button: button.id },
      { entity: 'automation', entityId: button.id, patch: {}, press: { task_id: made[1].id, steps: [1, 2], answers: {}, saved_at: button.saved_at, after: ['by-1'] } },
    ), []);
    const line = (id: string, field: string) => get<any>(`SELECT via, cause_name FROM activities WHERE task_id = ? AND field = ?`, id, field);
    assert.deepEqual([line(made[1].id, 'priority'), line(part.id, 'state_id')].map(({ via, cause_name }) => [via, cause_name]), [['api', 'Now'], ['api', 'Now']]);
    assert.match(told(lin).at(-1).body, /API token/);
    assert.equal(runs(button.id).length, 2, 'and both are in the button’s log');

    // Work sent back is told as one act and is no button, so it stands in no log.
    const review = await task(p, { state_id: p.states['In Review'], assignees: [lin.id], reviewer_id: ada.id });
    assert.deepEqual(await push(
      { entity: 'comment', entityId: crypto.randomUUID(), patch: { task_id: review.id, body: 'Not yet' }, button: SENT_BACK },
      { entity: 'task', entityId: review.id, patch: { state_id: p.states['In Progress'] }, button: SENT_BACK },
    ), []);
    assert.deepEqual([told(lin, 'sent_back').at(-1).body, all(`SELECT 1 FROM automation_runs WHERE automation_id = ?`, SENT_BACK)], ['Not yet', []]);
  });

  it('is a rule where one rule sets off another', async () => {
    const p = await project();
    await rule(p, { when: { on: 'commented' }, then: high });
    const [people, rules] = [
      await rule(p, { when: { on: 'changed', field: 'priority' }, if: by('person'), then: [{ do: 'due', in_days: 1 }] }),
      await rule(p, { when: { on: 'changed', field: 'priority' }, if: by('rule'), then: [{ do: 'due', in_days: 2 }] }),
    ];
    const [talked, set] = [await task(p), await task(p)];
    await api(ada, at('/comments'), { task_id: talked.id, body: 'go' });
    await patch(set.id, { priority: 'low' });
    assert.deepEqual([taken(people.id, [talked, set]), taken(rules.id, [talked, set])], [[false, true], [true, false]]);
  });

  it('is whoever finished the task in the way, for the one that was waiting', async () => {
    const p = await project();
    const made = await rule(p, { when: { on: 'unblocked' }, if: by('assistant'), then: high });
    const [blocker, waiting] = [await task(p), await task(p)];
    await api(ada, at('/relations'), { task_id: blocker.id, related_task_id: waiting.id, kind: 'blocks' });
    await tool(await tokenOf(ada), 'update_task', { task: blocker.identifier, state: 'Done' });
    assert.deepEqual([read(waiting.id).priority, runs(made.id).length], ['high', 1]);
  });

  it('is whoever pressed the button, the assistant that pressed it included', async () => {
    const p = await project();
    const button = await rule(p, { when: { on: 'button' }, then: [...high, { do: 'tell', who: [{ kind: 'user', ref: lin.id }], text: 'x' }] }, { name: 'Urgent' });
    const [people, assistants] = [await rule(p, { when: { on: 'changed', field: 'priority' }, if: by('person'), then: [{ do: 'comment', text: 'p' }] }),
      await rule(p, { when: { on: 'changed', field: 'priority' }, if: by('assistant'), then: [{ do: 'comment', text: 'a' }] })];
    const [mine, theirs] = [await task(p), await task(p)];
    await api(ada, `/api/rules/${button.id}/press`, { task_ids: [mine.id] });
    await tool(await tokenOf(ada), 'press_button', { button: button.id, tasks: [theirs.identifier] });
    assert.deepEqual([taken(people.id, [mine, theirs]), taken(assistants.id, [mine, theirs])], [[true, false], [false, true]]);
  });

  it('is one of the things that have to hold, in each alternative by itself', async () => {
    const p = await project();
    const made = await rule(p, { when: { on: 'created' }, if: [{ by: ['assistant'] }, { by: ['person'], assignee: [''] }], then: high });
    const [free, given] = [await task(p), await task(p, { assignees: [max.id] })];
    assert.deepEqual(taken(made.id, [free, given]), [true, false]);
  });

  it('is asked only where somebody changed a task: not of a clock, a button or a call', async () => {
    const p = await project();
    const asks = async (when: Record<string, unknown>) => (await raw(ada, at('/rules'), input(p, { when, if: by('person'), then: high })));
    for (const { on } of TRIGGERS.filter((spec) => spec.made)) {
      const fields = on === 'entered' ? { groups: ['started'] } : on === 'changed' ? { field: 'priority' } : {};
      assert.equal((await asks({ on, ...fields })).status, 200, on);
    }
    for (const when of [{ on: 'due', days: 1 }, { on: 'quiet', days: 3 }, { on: 'button' }]) {
      const answer = await asks(when);
      assert.deepEqual([answer.status, answer.body.problems?.map((problem: any) => problem.code)], [400, ['conditions_by']], when.on);
    }
    assert.equal((await raw(ada, at('/rules'), input(p, { when: { on: 'created' }, if: [{ by: ['robot'] }], then: high } as never))).status, 400);
  });

  it('is whoever tries the rule out', async () => {
    const p = await project();
    const mine = await task(p);
    const tried = async (maker: RuleMaker) => api(ada, at('/rules/try'), { ...input(p, { when: { on: 'created' }, if: by(maker), then: high }), task_id: mine.id });
    const [person, assistant] = [await tried('person'), await tried('assistant')];
    assert.deepEqual([person.checks[0][0].ok, person.outcome.skipped, assistant.checks[0][0].ok, assistant.outcome.skipped], [true, '', false, 'conditions']);
  });

  it('can be drafted by an assistant, in the words it is given for it', async () => {
    const p = await project();
    const token = await tokenOf(ada);
    const words = await tool(token, 'rule_vocabulary');
    assert.match(words.if.fields.by, /person, assistant, rule, system/);
    const drafted = await tool(token, 'draft_rule', { name: 'Theirs', project: p.id, when: 'created', if: { by: 'system' }, then: [{ do: 'priority', to: 'low' }] });
    assert.match(JSON.stringify(drafted), /only if another system did it/);
    const refused = await tool(token, 'draft_rule', { name: 'Theirs', project: p.id, when: { on: 'due', days: 1 }, if: { by: 'robot' }, then: [{ do: 'priority', to: 'low' }] });
    assert.match(refused.refused, /who made the change “robot” is not one of person, assistant, rule, system/);
  });
});

describe('what a rule leaves behind', () => {
  const says = () => [{ do: 'tell', who: [{ kind: 'user', ref: lin.id }], text: '{identifier} ({actor})' }, { do: 'priority', to: 'high' }];
  /** The message about a task as Lin reads it, and the name under the rule's line in the task's trail. */
  const left = (id: string) => ({
    said: told(lin).filter((notice) => notice.task_id === id).map((notice) => [notice.title.replace(/^\S+ /, ''), notice.body]),
    trail: all<any>(`SELECT actor_id, cause_name FROM activities WHERE task_id = ? AND via = 'rule'`, id).map((line) => [line.actor_id, line.cause_name]),
  });

  it('says which rule it was and who set it off, in the reader’s language', async () => {
    const p = await project();
    await rule(p, { when: { on: 'created' }, then: says() }, { name: 'New work' });
    const mine = await task(p, {}, max);
    assert.deepEqual(left(mine.id), { said: [['(Max)', 'New work, set off by Max']], trail: [[max.id, 'New work']] });
    run(`UPDATE users SET locale = 'de' WHERE id = ?`, lin.id);
    const theirs = await tool(await tokenOf(ada), 'create_task', { project: p.id, title: 'x' });
    run(`UPDATE users SET locale = NULL WHERE id = ?`, lin.id);
    assert.deepEqual(left(theirs.id).said, [['(Ada)', 'New work, ausgelöst von Ada, über einen Assistenten']]);
  });

  it('names nobody where nobody did: the clock, a commit, a task that comes round again', async () => {
    const { sweep } = await import('../src/modules/automation/scheduler.ts');
    const p = await project();
    const hook = await api(ada, at('/webhooks'), { name: 'Git', direction: 'in', events: '', url: '', enabled: 1, project_id: p.id });
    const { secret } = await api(ada, `/api/webhooks/${hook.id}/secret`);
    const day = (days: number) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);
    const [late, named, round] = [await task(p, { due_date: day(-5) }), await task(p), await task(p, { due_date: day(20), recurrence: 'weekly' })];
    await patch(round.id, { state_id: p.states.Done });
    await rule(p, { when: { on: 'due', days: 2 }, then: says() }, { name: 'Late', include_present: true });
    await rule(p, { when: { on: 'commented' }, then: says() }, { name: 'Said' });
    await rule(p, { when: { on: 'created' }, then: says() }, { name: 'New' });
    sweep();
    await raw({ cookie: '', id: '' }, `/api/hooks/${secret}`, {
      ref: 'refs/heads/main', repository: { default_branch: 'main' }, commits: [{ id: 'a', message: `${named.identifier} a start`, url: 'https://git.example/a', author: { name: 'Grace' } }],
    });
    const again = get<any>(`SELECT id FROM tasks WHERE recurred_from = ?`, round.id);
    assert.deepEqual([late, named, again].map((one) => left(one.id)), [
      { said: [['()', 'Late']], trail: [['system', 'Late']] },
      { said: [['(Git)', 'Said']], trail: [['system', 'Said']] },
      { said: [['()', 'New']], trail: [['system', 'New']] },
    ]);
  });
});
