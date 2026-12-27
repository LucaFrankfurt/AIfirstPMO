/**
 * The hourly look: what it finds, what it says about it, and that the server
 * goes on answering while it looks.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ada, api, DAY, input, lin, patch, place, project, read, row, rule, run, runs, task, told } from './rules-kit.ts';

const { clockTurns, runClock } = await import('../src/modules/automation/clock.ts');
const day = (days: number) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);
const tells = (text: string) => [{ do: 'tell', who: [{ kind: 'assignees' }], text }];
const low = [{ do: 'priority', to: 'low' }];
const saidAbout = (identifier: string) => told(lin).map((notice) => notice.title).filter((title) => title.startsWith(`${identifier} `));

describe('a rule that is saved again', () => {
  const at = (path: string) => `/api/workspaces/${place.ws}${path}`;
  const overdue = (days: number, text: string) => ({ when: { on: 'due', days }, then: tells(text) });

  it('still finds what has come up since the last look, unless it now asks for something else', async () => {
    const p = await project();
    const made = await rule(p, overdue(2, '{identifier} is late'));
    const save = (definition: any) => api(ada, `/api/rules/${made.id}`, { ...input(p, definition), base: row(made.id).saved_at }, 'PUT');
    const [first, second] = [await task(p, { assignees: [lin.id] }), await task(p, { assignees: [lin.id] })];
    await patch(first.id, { due_date: day(-3) });
    await save(overdue(2, '{identifier} is overdue'));
    runClock();
    assert.deepEqual(saidAbout(first.identifier), [`${first.identifier} is overdue`]);
    await patch(second.id, { due_date: day(-3) });
    await save(overdue(1, '{identifier} is overdue'));
    runClock();
    assert.deepEqual(saidAbout(second.identifier), [], 'another question starts from now on');
  });

  it('has nothing to say about the time it was away', async () => {
    const p = await project();
    const made = await rule(p, overdue(2, '{identifier} is late'));
    await api(ada, `/api/automations/${made.id}`, undefined, 'DELETE');
    const missed = await task(p, { assignees: [lin.id], due_date: day(-3) });
    const { version } = (await api(ada, at('/rules/deleted'))).find((one: any) => one.id === made.id);
    await api(ada, `/api/rules/${made.id}/versions/${version}/restore`, {});
    assert.equal(row(made.id).enabled, 1);
    runClock();
    assert.deepEqual(saidAbout(missed.identifier), []);
  });
});

describe('a rule about time that is switched on again', () => {
  it('counts the tasks that fit and it has not dealt with, and takes them where somebody says so', async () => {
    const p = await project();
    const definition = { when: { on: 'due', days: 2 }, then: tells('{identifier} is late') };
    const [had, came] = [await task(p, { assignees: [lin.id], due_date: day(-3) }), await task(p, { assignees: [lin.id] })];
    const made = await rule(p, definition, { include_present: true });
    runClock();
    await api(ada, `/api/automations/${made.id}`, { enabled: 0 }, 'PATCH');
    await patch(came.id, { due_date: day(-3) });
    // What the switch asks before it turns, and what it does with the answer.
    const count = async (id?: string) => (await api(ada, `/api/workspaces/${place.ws}/rules/try`, { ...input(p, definition), id })).present.count;
    assert.deepEqual([await count(made.id), await count()], [1, 2]);
    await api(ada, `/api/rules/${made.id}`, { ...input(p, definition), base: row(made.id).saved_at, enabled: true, include_present: true }, 'PUT');
    runClock();
    assert.deepEqual([had, came].map((one) => saidAbout(one.identifier).length), [1, 1]);
  });
});

describe('a message about a date', () => {
  it('says how many days it really is, not the number in the rule', async () => {
    const p = await project();
    const [late, later] = [await task(p, { due_date: day(-2), assignees: [lin.id] }), await task(p, { due_date: day(-40), assignees: [lin.id] })];
    await rule(p, { when: { on: 'due', days: 2 }, then: tells('{identifier} is {days} days overdue') }, { include_present: true });
    runClock();
    assert.deepEqual([late, later].map((one) => saidAbout(one.identifier)), [
      [`${late.identifier} is 2 days overdue`], [`${later.identifier} is 40 days overdue`],
    ]);
  });

  it('nor before one, when the date is pulled forward', async () => {
    const p = await project();
    const soon = await task(p, { due_date: day(30), assignees: [lin.id] });
    await rule(p, { when: { on: 'due', days: -3 }, then: tells('{identifier} is due, days left: {days}') });
    await patch(soon.id, { due_date: day(1) });
    runClock();
    assert.deepEqual(saidAbout(soon.identifier), [`${soon.identifier} is due, days left: 1`]);
  });

  it('is not sent before a date that has passed already', async () => {
    const p = await project();
    const gone = await task(p, { due_date: day(-1), assignees: [lin.id] });
    await rule(p, { when: { on: 'due', days: -3 }, then: tells('{identifier} is due') }, { include_present: true });
    runClock();
    assert.deepEqual(saidAbout(gone.identifier), []);
  });
});

describe('what a clock looks at', () => {
  it('is what its conditions mean in each project, by name', async () => {
    const [a, b] = [await project(), await project()];
    const named: string[] = [];
    for (const p of [a, b]) named.push((await api(ada, `/api/workspaces/${place.ws}/labels`, { project_id: p.id, name: 'Contract' })).id);
    await rule(null, { when: { on: 'due', days: 1 }, if: [{ label: [named[0]] }], then: low }, { include_present: true });
    const tasks = [
      await task(a, { due_date: day(-3), labels: [named[0]] }), await task(b, { due_date: day(-3), labels: [named[1]] }), await task(b, { due_date: day(-3) }),
    ];
    runClock();
    assert.deepEqual(tasks.map((one) => read(one.id).priority), ['low', 'low', 'none']);
  });

  it('is taken once for each stay in a column, whichever kind of column it is', async () => {
    const p = await project();
    const made = await rule(p, { when: { on: 'waiting', groups: ['started'], days: 2 }, then: [{ do: 'comment', text: 'since {days} days' }] });
    const mine = await task(p, { state_id: p.states['In Progress'] });
    const waits = () => { run(`UPDATE tasks SET state_since = ? WHERE id = ?`, Date.now() - 5 * DAY, mine.id); runClock(); runClock(); return runs(made.id).length; };
    assert.equal(waits(), 1);
    await patch(mine.id, { state_id: p.states.Todo });
    await patch(mine.id, { state_id: p.states['In Progress'] });
    assert.equal(waits(), 2);
  });
});

describe('a round through the rules', () => {
  it('pauses after each of them, so whoever waits for the server gets an answer', async () => {
    const p = await project();
    const [first, second] = [
      await rule(p, { when: { on: 'due', days: 1 }, then: low }, { include_present: true }), await rule(p, { when: { on: 'due', days: 0 }, then: tells('{identifier} late') }, { include_present: true }),
    ];
    await rule(p, { when: { on: 'created' }, then: [{ do: 'comment', text: 'no clock' }] });
    await task(p, { due_date: day(-3), assignees: [lin.id] });
    const turns = clockTurns();
    assert.equal(turns.next().done, false);
    assert.deepEqual([runs(first.id).length, runs(second.id).length], [1, 0]);
    // Somebody switches the next one off in the meantime.
    await api(ada, `/api/automations/${second.id}`, { enabled: 0 }, 'PATCH');
    assert.deepEqual(turns.next(), { done: true, value: 1 });
    assert.equal(runs(second.id).length, 0);
  });
});
