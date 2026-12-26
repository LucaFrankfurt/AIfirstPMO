/**
 * Who set a rule off: as a condition it can ask, and as a name in what it
 * leaves behind.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TRIGGERS, type RuleMaker } from '@kolibri/shared';
import { tokenOf, tool, withToken } from './doors-kit.ts';
import { ada, api, input, lin, max, patch, place, project, raw, read, rule, runs, task, type Project } from './rules-kit.ts';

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
