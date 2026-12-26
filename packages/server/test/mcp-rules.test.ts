/**
 * Rules through an assistant: what it may read, write and set off.
 *
 * Two things are held here. An assistant is its owner with fewer hands: it
 * reads the rules its owner may read, and what a private project hides is
 * answered like something that was never there. And it cannot switch a rule
 * on. Every way of saving one from here ends with it off, a running rule
 * included, and the app knows why it is off without asking.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-mcp-rules-${process.pid}`;

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import {
  ACTIONS, MOMENTS, problemsOf, TRIGGERS, type RuleDefinition, type RuleStep, type RuleWhen,
} from '@kolibri/shared';

const { server } = await import('../src/index.ts');
const { all, get, run } = await import('../src/kernel/platform/db/index.ts');
const { STEP, WHEN } = await import('../src/adapters/mcp/rule-words.ts');

const DAY = 86_400_000;
let base = '';
type Who = { cookie: string; id: string; token: string; reader: string };
const who = (): Who => ({ cookie: '', id: '', token: '', reader: '' });
const ada = who();
const lin = who();
const guest = who();
let ws = '';

async function api(person: Who | null, path: string, body?: unknown, method?: string, token?: string): Promise<any> {
  const response = await fetch(`${base}${path}`, {
    method: method ?? (body !== undefined ? 'POST' : 'GET'),
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : person?.cookie ? { cookie: person.cookie } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const cookie = response.headers.get('set-cookie');
  if (cookie && person && !person.cookie) person.cookie = cookie.split(';')[0];
  const text = await response.text();
  if (!response.ok) throw new Error(`${response.status} ${path}: ${text}`);
  return text ? JSON.parse(text) : null;
}

let rpc = 0;
async function tool(token: string, name: string, args: Record<string, unknown> = {}): Promise<any> {
  const answer = await api(null, '/mcp', { jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } }, 'POST', token);
  if (answer.error) throw new Error(answer.error.message);
  const text = answer.result.content[0].text;
  if (answer.result.isError) throw new Error(text);
  return JSON.parse(text);
}
const refusal = async (token: string, name: string, args: Record<string, unknown> = {}): Promise<string> => {
  try { await tool(token, name, args); } catch (error) { return (error as Error).message; }
  assert.fail(`${name} was not refused`);
};

interface Project { id: string; key: string; states: Record<string, string> }
let keys = 0;
async function project(extra: Record<string, unknown> = {}, person = ada): Promise<Project> {
  const row = await api(person, `/api/workspaces/${ws}/projects`, { name: `Project ${++keys}`, key: `M${keys}X`, ...extra });
  const states = await api(person, `/api/workspaces/${ws}/states?project_id=${row.id}`);
  return { id: row.id, key: row.key, states: Object.fromEntries(states.map((state: any) => [state.name, state.id])) };
}
const task = (p: Project, body: Record<string, unknown> = {}, person = ada) => api(person, `/api/workspaces/${ws}/tasks`, { project_id: p.id, title: 'Work', ...body });
const read = (id: string): any => get(`SELECT * FROM tasks WHERE id = ?`, id);
const stored = (id: string): any => get(`SELECT * FROM automations WHERE id = ?`, id);
const saved = (p: Project | null, name: string, definition: Partial<RuleDefinition>, person = ada) => api(person, `/api/workspaces/${ws}/rules`, {
  name, project_id: p?.id ?? null, definition: { v: 1, if: [], options: {}, ...definition },
});
const count = (table: string): number => Number(get<any>(`SELECT count(*) AS n FROM ${table}`)!.n);

let open: Project;
let secret: Project;

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const session = await api(ada, '/api/auth/register', { email: 'ada@example.com', name: 'Ada', password: 'correct horse battery' });
  ada.id = session.user.id;
  ws = session.workspaces[0].id;
  for (const [person, name, role] of [[lin, 'Lin', 'member'], [guest, 'Gus', 'guest']] as const) {
    const invite = await api(ada, `/api/workspaces/${ws}/invites`, { role });
    person.id = (await api(person, '/api/auth/register', { email: `${name}@example.com`, name, password: 'another good pass' })).user.id;
    await api(person, `/api/invites/${invite.code}/accept`, {});
  }
  for (const person of [ada, lin, guest]) {
    person.token = (await api(person, '/api/tokens', { name: 'assistant', scopes: ['read', 'write'], workspaceId: ws })).token;
    person.reader = (await api(person, '/api/tokens', { name: 'reader', scopes: ['read'], workspaceId: ws })).token;
  }
  open = await project();
  secret = await project({ visibility: 'private', name: 'Acquisition' });
  // The rules every project starts with are not what these cases are about.
  run(`UPDATE automations SET enabled = 0`);
});
after(() => {
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});

describe('rule_vocabulary', () => {
  it('names every trigger, step and moment there is, and only the steps a trigger can lead to', async () => {
    const words = await tool(ada.token, 'rule_vocabulary');
    assert.deepEqual(words.when.map((entry: any) => entry.on).sort(), TRIGGERS.map((spec) => spec.on).sort());
    assert.deepEqual(words.then.map((entry: any) => entry.do).sort(), ACTIONS.filter((spec) => !spec.hidden).map((spec) => spec.do).sort());
    for (const entry of [...words.when, ...words.then]) assert.ok(entry.means && !/undefined|\{\w+\}.*when\./.test(entry.means), JSON.stringify(entry));
    const pages = words.when.find((entry: any) => entry.on === 'page_edited');
    assert.deepEqual(pages.steps.sort(), ['file', 'send', 'task', 'tell'], 'an edited page cannot change a task');
    const { moments } = words.when.find((entry: any) => entry.on === 'moment');
    assert.ok(moments.some((entry: any) => entry.moment === 'report_arrived'));
    assert.ok(moments.length < MOMENTS.length, 'an area that is switched off here is not offered');
  });

  it('gives examples that are rules', () => {
    // Read as they are written, with a name standing where an id would.
    for (const spec of TRIGGERS) {
      const when = WHEN[spec.on].example as RuleWhen;
      assert.deepEqual(problemsOf({ v: 1, when, if: [], then: [{ do: 'tell', who: [{ kind: 'lead' }], text: 'x' }] }, { project: 'p', admin: true }), [], spec.on);
    }
    for (const spec of ACTIONS) {
      const step = STEP[spec.do].example as RuleStep;
      assert.deepEqual(problemsOf({ v: 1, when: { on: 'created' }, if: [], then: [step] }, { project: 'p', admin: true }), [], spec.do);
    }
  });

  it('says who may use another system', async () => {
    const call = (words: any) => words.when.find((entry: any) => entry.on === 'call').needs;
    assert.match(call(await tool(ada.token, 'rule_vocabulary')), /owner is$/);
    const words = await tool(lin.token, 'rule_vocabulary');
    assert.match(call(words), /owner is not$/);
    assert.equal(words.connections, undefined);
  });
});

describe('draft_rule', () => {
  it('takes names, answers with the sentence, and saves it switched off', async () => {
    const answer = await tool(ada.token, 'draft_rule', {
      name: 'Review waiting', project: open.key,
      when: { on: 'waiting', states: ['in review'], days: 3 },
      if: { priority: 'urgent' },
      then: [{ do: 'tell', who: ['reviewer', 'Lin'], text: '{identifier} waits for you' }, { do: 'priority', to: 'high' }],
    });
    assert.equal(answer.on, false);
    assert.equal(answer.says, 'When a task has been in In Review for 3 days, only if its priority is urgent: tell the reviewer (otherwise the project lead) and Lin: “{identifier} waits for you” and set the priority to high.');
    assert.match(answer.next, /only a person can switch it on/);
    const row = stored(answer.id);
    assert.equal(row.enabled, 0);
    assert.equal(row.paused_reason, 'drafted');
    assert.equal(row.project_id, open.id);
    const definition = JSON.parse(row.definition);
    assert.deepEqual(definition.when, { on: 'waiting', states: [open.states['In Review']], days: 3 });
    assert.deepEqual(definition.then[0].who, [{ kind: 'reviewer' }, { kind: 'user', ref: lin.id }]);
    const [version] = all<any>(`SELECT * FROM rule_versions WHERE rule_id = ?`, answer.id);
    assert.equal(version.via, 'assistant', 'and the history says how it came about');
  });

  it('asks whether something waits for a review, as yes or no', async () => {
    const draft = (in_review: unknown) => tool(ada.token, 'draft_rule', { name: 'Reviews', project: open.key, when: 'commented', if: { in_review }, then: ['archive'] });
    assert.match((await draft(true)).says, /only if it is in a review column/);
    await assert.rejects(draft('yes'), /`in_review` is true or false/);
  });

  it('says the sentence and the place of the switch in the language its owner reads the app in', async () => {
    await api(ada, '/api/me', { locale: 'de' }, 'PATCH');
    const answer = await tool(ada.token, 'draft_rule', { name: 'Hoch', project: open.key, when: 'created', then: [{ do: 'priority', to: 'high' }] });
    await api(ada, '/api/me', { locale: 'en' }, 'PATCH');
    assert.match(answer.next, /“Einstellungen, Automatisierung”/);
    assert.match(answer.says, /Aufgabe/);
  });

  it('does nothing until a person switches it on, who then clears the note', async () => {
    const p = await project();
    const { id } = await tool(ada.token, 'draft_rule', { name: 'High', project: p.key, when: 'created', then: [{ do: 'priority', to: 'high' }] });
    assert.equal((await task(p)).priority, 'none');
    await api(lin, `/api/automations/${id}`, { enabled: 1 }, 'PATCH');
    assert.equal(stored(id).paused_reason, null);
    assert.equal((await task(p)).priority, 'high');
  });

  it('takes a whole definition as get_rule shows it', async () => {
    const first = await saved(open, 'Original', { when: { on: 'entered', states: [open.states['In Review']] }, then: [{ do: 'tell', who: [{ kind: 'lead' }], text: 'Look at {title}' }] });
    const { definition, says } = await tool(ada.token, 'get_rule', { rule: 'Original' });
    const copy = await tool(ada.token, 'draft_rule', { name: 'Copy', project: open.key, definition });
    assert.equal(copy.says, says);
    assert.notEqual(copy.id, first.id);
  });

  it('refuses what cannot work, says all of it, and saves nothing', async () => {
    const present = count('automations');
    const shape = await refusal(ada.token, 'draft_rule', {
      name: 'Broken', project: open.key, when: { on: 'entered', column: 'In Review' }, then: [{ do: 'priority', to: 'very high' }, { do: 'dance' }, { do: 'assign', who: ['Nobody Here'] }],
    });
    assert.match(shape, /when: there is no `column` here\. It takes: on, states, groups/);
    assert.match(shape, /step 1: the priority “very high” is not one of urgent/);
    assert.match(shape, /step 2: “dance” is not one of move/);
    assert.match(shape, /step 3: there is no person “Nobody Here”/);

    const sense = await refusal(ada.token, 'draft_rule', { name: 'Broken', project: open.key, when: 'page_edited', then: [{ do: 'archive' }, { do: 'tell', who: ['lead'], text: 'See {nonsense}' }] });
    assert.match(sense, /step 1: this step cannot follow “page_edited”\. These can: /);
    assert.match(sense, /step 2: nothing fills \{nonsense\} here\. These are known: \{title\}/);
    assert.match(sense, /As it stands it says: When a page was edited/);

    assert.match(await refusal(ada.token, 'draft_rule', { name: 'Broken', project: open.key, when: { on: 'entered', states: ['Reviewing'] }, then: [{ do: 'archive' }] }), /there is no column “Reviewing”\. There are: .*In Review/);
    assert.match(await refusal(ada.token, 'draft_rule', { name: 'Broken', when: 'created', then: [] }), /at least one step/);
    assert.equal(count('automations'), present);
  });

  it('takes no condition where there is no task to ask', async () => {
    const page = { name: 'Pages', project: open.key, when: 'page_edited', then: [{ do: 'tell', who: ['lead'], text: 'See {title}' }] };
    assert.match(await refusal(ada.token, 'draft_rule', { ...page, if: [{ priority: ['urgent'] }] }), /if: “page_edited” is not about a task, so it has no conditions\. Leave `if` out/);
    assert.equal((await tool(ada.token, 'draft_rule', page)).on, false);
    const rule = await saved(open, 'Was about tasks', { when: { on: 'created' }, if: [{ priority: ['urgent'] }], then: [{ do: 'tell', who: [{ kind: 'lead' }], text: 'See {title}' }] });
    const change = { rule: rule.id, saved_at: rule.saved_at, when: 'page_edited' };
    assert.match(await refusal(ada.token, 'update_rule', change), /or pass \[\]/, 'a condition it had before is not kept unasked');
    assert.equal((await tool(ada.token, 'update_rule', { ...change, if: [] })).says, 'When a page was edited: tell the project lead: “See {title}”.');
  });

  it('answers a private project like one that does not exist', async () => {
    const without = (text: string, name: string) => text.replaceAll(name, 'X');
    for (const args of [
      (name: string) => ({ project: name, when: 'created', then: [{ do: 'archive' }] }),
      (name: string) => ({ project: open.key, when: 'created', then: [{ do: 'move', project: name }] }),
      (name: string) => ({ project: open.key, when: 'created', if: [{ project: [name] }], then: [{ do: 'archive' }] }),
      (name: string) => ({ project: open.key, when: 'created', then: [{ do: 'task', project: name, title: 'Seen: {title}' }] }),
    ]) {
      const hidden = [secret.id, secret.key, 'Acquisition'];
      const nothing = without(await refusal(lin.token, 'draft_rule', { name: 'Peek', ...args('0c6f0c55') }), '0c6f0c55');
      for (const name of hidden) assert.equal(without(await refusal(lin.token, 'draft_rule', { name: 'Peek', ...args(name) }), name), nothing);
      assert.ok(!nothing.includes('Acquisition'), 'and it is not in the list of what there is');
    }
    assert.match(await refusal(lin.token, 'draft_rule', { name: 'Peek', when: { on: 'entered', states: [secret.states['In Review']] }, then: [{ do: 'archive' }] }), /there is no column/);
  });

  it('is for a token that may write, held by a member', async () => {
    const args = { name: 'No', project: open.key, when: 'created', then: [{ do: 'archive' }] };
    assert.match(await refusal(ada.reader, 'draft_rule', args), /read-only/);
    assert.match(await refusal(guest.token, 'draft_rule', args), /Guests/);
    assert.match(await refusal(lin.token, 'draft_rule', { ...args, when: { on: 'call', hook: 'x' } }), /there is no connection “x”/);
  });

  it('says which tasks a rule about waiting fits already', async () => {
    const p = await project();
    const late = await task(p, { due_date: new Date(Date.now() - 5 * DAY).toISOString().slice(0, 10) });
    const answer = await tool(ada.token, 'draft_rule', { name: 'Late', project: p.key, when: { on: 'due', days: 2 }, then: [{ do: 'priority', to: 'urgent' }] });
    assert.deepEqual([answer.fits_already.tasks, answer.fits_already.first], [1, [late.identifier]]);
  });
});

describe('list_rules and get_rule', () => {
  it('say what a rule says, whether it is on, why it is paused and what went wrong last', async () => {
    const p = await project();
    const rule = await saved(p, 'Bad day', { when: { on: 'commented' }, then: [{ do: 'set', patch: { due_date: '2027-01-01' } }] });
    // Fine when it was saved, and no date by the time it runs: a save refuses one that is none.
    run(`UPDATE automations SET definition = replace(definition, '2027-01-01', 'someday') WHERE id = ?`, rule.id);
    const mine = await task(p);
    await api(ada, `/api/workspaces/${ws}/comments`, { task_id: mine.id, body: 'hello' });
    const [entry] = (await tool(ada.token, 'list_rules', { project: p.key })).filter((one: any) => one.id === rule.id);
    assert.equal(entry.says, 'When somebody comments on a task: change its due date.');
    assert.equal(entry.on, true);
    assert.match(entry.last_problem.why, /it failed/);
    assert.match(entry.last_problem.error, /due_date|date/);

    const full = await tool(ada.token, 'get_rule', { rule: 'bad day' });
    assert.equal(full.saved_at, stored(rule.id).saved_at);
    assert.equal(full.saved_by, 'Ada');
    assert.deepEqual([full.runs.length, full.runs[0].on, full.runs[0].did], [1, mine.identifier, 'nothing']);

    for (let n = 0; n < 4; n += 1) await api(ada, `/api/workspaces/${ws}/comments`, { task_id: mine.id, body: 'again' });
    assert.match((await tool(ada.token, 'get_rule', { rule: rule.id })).paused, /failed five times/);
  });

  it('name the things a rule points at', async () => {
    const rule = await saved(open, 'Named', { when: { on: 'entered', states: [open.states['In Review']] }, then: [{ do: 'assign', how: 'add', who: [{ kind: 'user', ref: lin.id }] }] });
    const full = await tool(lin.token, 'get_rule', { rule: rule.id });
    assert.deepEqual(full.names, { [open.states['In Review']]: 'In Review', [lin.id]: 'Lin' });
  });

  it('leave out what the token’s owner cannot open', async () => {
    const hidden = await saved(secret, 'Quiet deal', { when: { on: 'created' }, then: [{ do: 'priority', to: 'high' }] });
    assert.ok(!(await tool(lin.token, 'list_rules')).some((rule: any) => rule.id === hidden.id));
    assert.ok((await tool(ada.token, 'list_rules')).some((rule: any) => rule.id === hidden.id));
    for (const name of ['get_rule', 'test_rule', 'update_rule']) {
      const args = (ref: string) => ({ rule: ref, ...(name === 'test_rule' ? { task: 'NOPE-1' } : {}) });
      for (const ref of [hidden.id, 'Quiet deal']) assert.equal(await refusal(lin.token, name, args(ref)), `Rule ${ref} not found`);
    }
    // A rule for every project that ran on private work says that it ran, and not on what.
    const wide = await saved(null, 'Everywhere', { when: { on: 'commented' }, then: [{ do: 'priority', to: 'low' }] });
    await api(ada, `/api/projects/${secret.id}/let-in`, { rule_id: wide.id, allow: true, saved_at: wide.saved_at });
    const private_ = await task(secret, { title: 'Sign the term sheet' });
    await api(ada, `/api/workspaces/${ws}/comments`, { task_id: private_.id, body: 'now' });
    assert.equal((await tool(ada.token, 'get_rule', { rule: wide.id })).runs[0].on, private_.identifier);
    const theirs = await tool(lin.token, 'get_rule', { rule: wide.id });
    assert.equal(theirs.runs.length, 1);
    assert.ok(!JSON.stringify(theirs).includes(private_.identifier) && !JSON.stringify(theirs).includes('term sheet'));
    assert.equal(theirs.may_change, false, 'and it is not theirs to change');
  });

  it('say which are buttons', async () => {
    await saved(open, 'Approve', { when: { on: 'button' }, then: [{ do: 'move', state: open.states.Done }] });
    const buttons = await tool(ada.reader, 'list_rules', { kind: 'button' });
    assert.ok(buttons.length && buttons.every((rule: any) => rule.kind === 'button'));
  });

  it('keep to the workspace a token is confined to', async () => {
    const other = (await api(ada, '/api/workspaces', { name: 'Elsewhere' })).workspace;
    const there = await api(ada, `/api/workspaces/${other.id}/rules`, { name: 'Over there', project_id: null, definition: { v: 1, when: { on: 'created' }, if: [], then: [{ do: 'archive' }] } });
    const confined = (await api(ada, '/api/tokens', { name: 'one', scopes: ['read', 'write'], workspaceId: ws, confined: true })).token;
    assert.match(await refusal(confined, 'list_rules', { workspace_id: other.id }), /Not a member/);
    assert.match(await refusal(confined, 'get_rule', { rule: there.id }), /not found/);
    assert.equal((await tool(ada.token, 'get_rule', { rule: there.id, workspace_id: other.id })).name, 'Over there');
  });
});

describe('test_rule', () => {
  it('shows what would happen, step by step, and changes nothing', async () => {
    const p = await project();
    const mine = await task(p, { priority: 'urgent' });
    const present = [count('tasks'), count('notifications'), count('automation_runs')];
    const answer = await tool(ada.reader, 'test_rule', {
      task: mine.identifier, project: p.key, when: { on: 'entered', states: ['In Review'] }, if: [{ priority: ['urgent'], assignee: [''] }],
      then: [{ do: 'assign', how: 'add', who: ['Lin'] }, { do: 'move', state: 'Done' }, { do: 'tell', who: ['Lin'], text: 'Yours' }, { do: 'label_prefix' }],
    });
    assert.deepEqual(answer.conditions[0], [{ says: 'its priority is urgent', holds: true }, { says: 'nobody is on it', holds: true }]);
    assert.equal(answer.would.did, 'something');
    assert.deepEqual(answer.would.changes.map((change: any) => [change.field, change.to]).sort(), [['column', 'Done'], ['who is on it', ['Lin']]]);
    assert.deepEqual(answer.would.told, ['Lin']);
    assert.deepEqual(answer.would.steps_without_effect.map((step: any) => [step.step, step.why]), [[4, 'the title does not begin with a [word] that is a label here']]);
    assert.equal(answer.nothing_was_changed, true);
    assert.deepEqual([count('tasks'), count('notifications'), count('automation_runs')], present);
    assert.equal(read(mine.id).state_id, mine.state_id);
  });

  it('says so when the rule would never hear of the task', async () => {
    const p = await project();
    const mine = await task(p);
    const { id } = await tool(ada.token, 'draft_rule', { name: 'Here only', project: open.key, when: 'created', then: [{ do: 'archive' }] });
    assert.match((await tool(ada.token, 'test_rule', { rule: id, task: mine.identifier })).why, new RegExp(`for ${open.key} only`));
    const hidden = await task(secret);
    const wide = await tool(ada.token, 'draft_rule', { name: 'Wide', when: 'created', then: [{ do: 'archive' }] });
    assert.match((await tool(ada.token, 'test_rule', { rule: wide.id, task: hidden.identifier })).why, /private/);
  });

  it('counts for a rule about waiting, and needs a task for every other', async () => {
    const counted = await tool(ada.token, 'test_rule', { project: open.key, when: { on: 'quiet', days: 30 }, then: [{ do: 'archive' }] });
    assert.equal(counted.fits_already.tasks, 0);
    assert.match(await refusal(ada.token, 'test_rule', { when: 'created', then: [{ do: 'archive' }] }), /Name the task/);
    assert.match(await refusal(ada.token, 'test_rule', { when: 'page_edited', then: [{ do: 'tell', who: ['lead'], text: 'x' }], task: (await task(open)).identifier }), /not about a task/);
  });

  it('does not read a task its owner cannot', async () => {
    const hidden = await task(secret);
    const args = (ref: string) => ({ task: ref, when: 'created', then: [{ do: 'archive' }] });
    assert.equal(await refusal(lin.token, 'test_rule', args(hidden.identifier)), `Task ${hidden.identifier} not found`);
    assert.equal(await refusal(lin.token, 'test_rule', args('NONE-1')), 'Task NONE-1 not found');
  });
});

describe('update_rule', () => {
  it('switches a running rule off with what it now says, and keeps what was not named', async () => {
    const p = await project();
    const rule = await saved(p, 'Urgent', { when: { on: 'created' }, if: [{ group: ['backlog'] }], then: [{ do: 'priority', to: 'high' }], options: { once: true } });
    const answer = await tool(lin.token, 'update_rule', { rule: rule.id, saved_at: rule.saved_at, then: [{ do: 'priority', to: 'urgent' }] });
    assert.equal(answer.on, false);
    assert.equal(answer.was_running, true);
    assert.match(answer.said, /set the priority to high/);
    assert.match(answer.says, /set the priority to urgent/);
    const row = stored(rule.id);
    assert.deepEqual([row.enabled, row.paused_reason, row.saved_by], [0, 'redrafted', lin.id]);
    const definition = JSON.parse(row.definition);
    assert.deepEqual([definition.if, definition.options], [[{ group: ['backlog'] }], { once: true }]);
    assert.match((await tool(ada.token, 'get_rule', { rule: rule.id })).paused, /An assistant changed what it says/);
  });

  it('leaves it running when only the name changes', async () => {
    const p = await project();
    const rule = await saved(p, 'Old name', { when: { on: 'created' }, then: [{ do: 'priority', to: 'high' }] });
    const answer = await tool(ada.token, 'update_rule', { rule: rule.id, saved_at: rule.saved_at, name: 'New name', then: [{ to: 'high', do: 'priority' }] });
    assert.deepEqual([answer.on, answer.name, answer.changed], [true, 'New name', 'the name only']);
    assert.equal((await task(p)).priority, 'high');
  });

  it('takes a rule back as get_rule shows it, whatever it does', async () => {
    const template = await api(ada, `/api/workspaces/${ws}/templates`, { kind: 'task', name: 'Check', title: 'Check {title}', project_id: open.id });
    const out = await api(ada, `/api/workspaces/${ws}/webhooks`, { name: 'Chat', url: 'https://example.com/x', direction: 'out', events: [] });
    const made = await saved(open, 'Everything', { when: { on: 'commented' }, options: { filed: false, once: true }, then: [
      { do: 'move', state: open.states['In Progress'] }, { do: 'due', in_days: null }, { do: 'assign', how: 'if_nobody', who: [{ kind: 'actor' }] },
      { do: 'file', template: template.id, who: [{ kind: 'user', ref: ada.id }], each: true, link: 'relates_to' }, { do: 'send', hook: out.id, text: '{title}' },
    ] });
    const shown = await tool(ada.token, 'get_rule', { rule: made.id });
    assert.equal((await tool(ada.token, 'update_rule', { rule: made.id, saved_at: shown.saved_at, definition: shown.definition })).note, 'It says that already.');
    const before = JSON.parse(stored(made.id).definition);
    await tool(ada.token, 'update_rule', { rule: made.id, saved_at: shown.saved_at, definition: { ...shown.definition, if: [{ priority: ['high'] }] } });
    assert.deepEqual(JSON.parse(stored(made.id).definition), { ...before, if: [{ priority: ['high'] }] });
  });

  it('hears a “no” as an answer', async () => {
    const made = await saved(open, 'Lower', { when: { on: 'commented' }, if: [{ priority: ['high'] }], then: [{ do: 'priority', to: 'low' }] });
    const only = [{ priority: ['high'], in_review: false }];
    const answer = await tool(ada.token, 'update_rule', { rule: made.id, saved_at: made.saved_at, if: only });
    assert.equal(answer.on, false);
    assert.match(answer.says, /not in a review column/);
    assert.deepEqual(JSON.parse(stored(made.id).definition).if, only);
    const again = await tool(ada.token, 'update_rule', { rule: made.id, saved_at: answer.saved_at, if: [{ in_review: false, priority: ['high'] }] });
    assert.equal(again.note, 'It says that already.', 'in whichever order');
  });

  it('needs the version it was read at', async () => {
    const p = await project();
    const rule = await saved(p, 'Raced', { when: { on: 'created' }, then: [{ do: 'priority', to: 'high' }] });
    const change = { rule: rule.id, then: [{ do: 'priority', to: 'low' }] };
    assert.match(await refusal(ada.token, 'update_rule', change), /Pass `saved_at`/);
    assert.match(await refusal(ada.token, 'update_rule', { ...change, saved_at: rule.saved_at - 1 }), /Somebody changed this rule in the meantime\. It says now: When a task is created: set the priority to high\./);
    assert.equal(stored(rule.id).enabled, 1);
  });

  it('is refused to whoever may not change it', async () => {
    const wide = await saved(null, 'Ada’s own', { when: { on: 'created' }, then: [{ do: 'label_prefix' }] });
    for (const change of [{ then: [{ do: 'archive' }] }, { name: 'Mine now' }]) {
      assert.match(await refusal(lin.token, 'update_rule', { rule: wide.id, saved_at: wide.saved_at, ...change }), /whoever wrote it or an administrator/);
    }
    assert.match(await refusal(ada.reader, 'update_rule', { rule: wide.id, saved_at: wide.saved_at, name: 'x' }), /read-only/);
    assert.deepEqual([stored(wide.id).name, stored(wide.id).enabled], ['Ada’s own', 1]);
  });

  it('cannot take over a rule that reaches where its owner may not', async () => {
    const rule = await saved(open, 'To the deal', { when: { on: 'created' }, if: [{ priority: ['urgent'] }], then: [{ do: 'move', project: secret.id }] });
    const text = await refusal(lin.token, 'update_rule', { rule: rule.id, saved_at: rule.saved_at, if: [] });
    assert.match(text, /step 1: there is no project/);
    assert.ok(!text.includes('Acquisition'));
    assert.equal(stored(rule.id).enabled, 1);
  });
});

describe('press_button', () => {
  it('does what the button does, as the token’s owner, and says what became of it', async () => {
    const p = await project();
    await saved(p, 'Accept', {
      when: { on: 'button', ask: [{ id: 'who', kind: 'person', label: 'Who takes it?', required: true }] },
      if: [{ group: ['backlog'] }], then: [{ do: 'move', state: p.states.Todo }, { do: 'assign', how: 'add', who: [{ kind: 'answer', ref: 'who' }] }, { do: 'comment', text: 'For {who}' }],
    });
    const first = await task(p);
    const second = await task(p, { state_id: p.states.Done });
    assert.match(await refusal(lin.token, 'press_button', { button: 'accept', tasks: [first.identifier] }), /who, “Who takes it\?” \(person\)/);
    const { results } = await tool(lin.token, 'press_button', { button: 'accept', tasks: [first.identifier, second.id], answers: { who: 'Ada' } });
    assert.deepEqual(results.map((one: any) => [one.task, one.did]), [[first.identifier, 'something'], [second.identifier, 'nothing']]);
    assert.match(results[1].why, /conditions/);
    assert.deepEqual([read(first.id).state_id, JSON.parse(read(first.id).assignees)], [p.states.Todo, [ada.id]]);
    const comment: any = get(`SELECT * FROM comments WHERE task_id = ?`, first.id);
    assert.deepEqual([comment.body, comment.author_id], ['For Ada', lin.id]);
  });

  it('presses nothing that is off, elsewhere, not a button, or not there to be seen', async () => {
    const p = await project();
    const button = await saved(p, 'Ship', { when: { on: 'button' }, then: [{ do: 'archive' }] });
    const mine = await task(p);
    const hidden = await task(secret);
    assert.equal(await refusal(lin.token, 'press_button', { button: 'Ship', tasks: [mine.identifier, hidden.identifier] }), `Task ${hidden.identifier} not found`);
    assert.equal(read(mine.id).archived, 0, 'a list with a wrong number in it presses nothing');
    assert.match(await refusal(lin.token, 'press_button', { button: 'Ship', tasks: [(await task(open)).identifier] }), /somewhere else/);
    assert.match(await refusal(ada.reader, 'press_button', { button: 'Ship', tasks: [mine.identifier] }), /read-only/);
    await api(ada, `/api/automations/${button.id}`, { enabled: 0 }, 'PATCH');
    assert.match(await refusal(lin.token, 'press_button', { button: 'Ship', tasks: [mine.identifier] }), /switched off/);
    await saved(p, 'By itself', { when: { on: 'created' }, then: [{ do: 'archive' }] });
    assert.match(await refusal(lin.token, 'press_button', { button: 'By itself', tasks: [mine.identifier] }), /not a button/);
  });

  it('tells its owner what the assistant pressed, who has not seen it happen', async () => {
    const p = await project();
    await saved(p, 'Shout', { when: { on: 'button' }, then: [{ do: 'tell', who: [{ kind: 'user', ref: lin.id }], text: 'Pressed on {identifier}' }], options: { skip_actor: true } });
    const mine = await task(p);
    await tool(lin.token, 'press_button', { button: 'Shout', tasks: [mine.identifier] });
    assert.equal(all(`SELECT 1 FROM notifications WHERE user_id = ? AND title = ?`, lin.id, `Pressed on ${mine.identifier}`).length, 1);
  });
});

describe('templates over MCP', () => {
  it('leave out those of a project the token’s owner cannot open', async () => {
    const template = await api(ada, `/api/workspaces/${ws}/templates`, { project_id: secret.id, name: 'Term sheet', title: 'Term sheet', kind: 'task' });
    assert.ok(!(await tool(lin.token, 'list_templates')).some((one: any) => one.id === template.id));
    assert.match(await refusal(lin.token, 'apply_template', { template: 'Term sheet', project: open.key }), /No template called/);
    assert.ok((await tool(ada.token, 'list_templates')).some((one: any) => one.id === template.id));
  });
});
