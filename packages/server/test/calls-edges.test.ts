/**
 * Webhooks and rules where they are least convenient.
 *
 * `calls.test.ts` says what a call does. This is the rest: the list in it that
 * is too long, the task that has gone somewhere else since, the answer that
 * comes three times, the key a receiver repeats. Every case here was once wrong.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-calls-edges-${process.pid}`;

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { rmSync } from 'node:fs';
import { after, before, beforeEach, describe, it } from 'node:test';
import { connect, type AddressInfo } from 'node:net';
import type { RuleDefinition } from '@kolibri/shared';

const { server } = await import('../src/index.ts');
const { all, get, run } = await import('../src/kernel/platform/db/index.ts');
const { env } = await import('../src/kernel/platform/env.ts');
const { resetRateLimits } = await import('../src/kernel/identity/ratelimit.ts');
const { pullRequestIn } = await import('../src/adapters/webhooks/pulls.ts');

type Who = { cookie: string; id: string };
const ada: Who = { cookie: '', id: '' };
const ben: Who = { cookie: '', id: '' };
const lin: Who = { cookie: '', id: '' };
let base = '';
let ws = '';

async function raw(who: Who | null, path: string, body?: unknown, method?: string, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const response = await fetch(`${base}${path}`, {
    method: method ?? (body !== undefined ? 'POST' : 'GET'),
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(who?.cookie ? { cookie: who.cookie } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const cookie = response.headers.get('set-cookie');
  if (who && cookie && !who.cookie) who.cookie = cookie.split(';')[0];
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}
async function api(path: string, body?: unknown, method?: string, who = ada): Promise<any> {
  const answer = await raw(who, path, body, method);
  if (answer.status >= 400) throw new Error(`${answer.status} ${path}: ${JSON.stringify(answer.body)}`);
  return answer.body;
}

interface Project { id: string; key: string; states: Record<string, string> }
interface Hook { id: string; path: string }
let keys = 0;
async function project(extra: Record<string, unknown> = {}): Promise<Project> {
  const row = await api(`/api/workspaces/${ws}/projects`, { name: `Project ${++keys}`, key: `C${keys}X`, ...extra });
  const states = await api(`/api/workspaces/${ws}/states?project_id=${row.id}`);
  return { id: row.id, key: row.key, states: Object.fromEntries(states.map((entry: any) => [entry.name, entry.id])) };
}
const pathOf = async (id: string): Promise<string> => `/api/hooks/${(await api(`/api/webhooks/${id}/secret`)).secret}`;
async function incoming(extra: Record<string, unknown> = {}): Promise<Hook> {
  const { id } = await api(`/api/workspaces/${ws}/webhooks`, { name: 'Grafana', direction: 'in', events: '', enabled: 1, ...extra });
  return { id, path: await pathOf(id) };
}
const outgoing = (extra: Record<string, unknown> = {}) =>
  api(`/api/workspaces/${ws}/webhooks`, { name: 'n8n', url: 'http://127.0.0.1:9/', events: '', enabled: 1, ...extra });
const rule = (p: Project | null, definition: Partial<RuleDefinition>, extra: Record<string, unknown> = {}) => api(`/api/workspaces/${ws}/rules`, {
  name: 'Rule', project_id: p?.id ?? null, definition: { v: 1, if: [], options: {}, ...definition }, ...extra,
});
const task = (p: Project, title = 'Work', extra: Record<string, unknown> = {}) => api(`/api/workspaces/${ws}/tasks`, { project_id: p.id, title, ...extra });
const send = async (hook: Hook, body: unknown, headers: Record<string, string> = {}): Promise<any> => {
  const answer = await raw(null, hook.path, body, 'POST', headers);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  return answer.body;
};
const read = (id: string): any => get(`SELECT t.*, s.name AS state, s.group_key FROM tasks t JOIN states s ON s.id = t.state_id WHERE t.id = ?`, id);
const tasksOf = (p: Project): any[] => all(`SELECT * FROM tasks WHERE project_id = ? AND deleted_at IS NULL ORDER BY number`, p.id);
const commentsOn = (id: string): any[] => all(`SELECT * FROM comments WHERE task_id = ? ORDER BY created_at, rowid`, id);
const runs = (id: string): any[] => all<any>(`SELECT * FROM automation_runs WHERE automation_id = ? ORDER BY created_at, rowid`, id)
  .map((row) => ({ ...row, detail: row.detail ? JSON.parse(row.detail) : null }));
const queued = (id: string): any[] => all<any>(`SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY rowid`, id)
  .map((row) => ({ ...row, body: JSON.parse(row.body) }));
const calls = async (hook: Hook, who = ada): Promise<any[]> => (await api(`/api/webhooks/${hook.id}/calls`, undefined, 'GET', who)).calls;

/* --------------------------------------------------------------- payloads */

const github = (action: string, more: Record<string, unknown> = {}) => ({
  action,
  number: 41,
  pull_request: {
    url: 'https://api.github.com/repos/acme/shop/pulls/41', html_url: 'https://github.com/acme/shop/pull/41', number: 41, state: 'closed',
    title: 'Add a limit', body: '', merged: false, user: { login: 'grace' }, head: { ref: 'feature/limit' }, base: { ref: 'main' }, ...more,
  },
  repository: { full_name: 'acme/shop', default_branch: 'main' },
  sender: { login: 'grace' },
});
const merged = (more: Record<string, unknown> = {}) => github('closed', { merged: true, ...more });
let deliveries = 0;
const fromGithub = (event = 'pull_request') => ({ 'x-github-event': event, 'x-github-delivery': `d-${++deliveries}` });

const alert = (fingerprint: string, status = 'firing', more: Record<string, unknown> = {}) => ({
  status, labels: { alertname: 'HighLatency', severity: 'critical' }, annotations: { summary: 'p95 above 2 s' },
  startsAt: '2026-12-26T10:00:00Z', generatorURL: 'https://grafana.example/alerting/1', fingerprint, ...more,
});
const grafana = (...alerts: unknown[]) => ({
  receiver: 'kolibri', status: (alerts as any[]).some((entry) => entry.status === 'firing') ? 'firing' : 'resolved', alerts,
  externalURL: 'https://grafana.example/', title: '[FIRING:1] HighLatency', version: '1',
});
const ALERTS = (hook: Hook): Partial<RuleDefinition> => ({
  when: { on: 'call', hook: hook.id, key: 'alerts.0.fingerprint', done: { path: 'alerts.0.status', is: ['resolved'] } },
  then: [{ do: 'task', title: '{body.alerts.0.labels.alertname}: {body.alerts.0.annotations.summary}', body: '{body.alerts.0.generatorURL}' }],
});

/* ----------------------------------------------------------------- set up */

const received: { headers: Record<string, any>; body: any }[] = [];
let answer: { status: number; body: string; location?: string } = { status: 204, body: '' };
const receiver = createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on('data', (chunk) => chunks.push(chunk as Buffer));
  request.on('end', () => {
    received.push({ headers: request.headers, body: JSON.parse(Buffer.concat(chunks).toString() || 'null') });
    response.writeHead(answer.status, answer.location ? { location: answer.location } : {}).end(answer.body || undefined);
  });
});
let receiverUrl = '';

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await new Promise<void>((done) => receiver.listen(0, '127.0.0.1', done));
  receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`;
  env.outbound.allowPrivate = true;
  const session = await api('/api/auth/register', { email: 'ada@example.com', name: 'Ada', password: 'correct horse battery' });
  ada.id = session.user.id;
  ws = session.workspaces[0].id;
  for (const [who, name, role] of [[ben, 'Ben', 'admin'], [lin, 'Lin', 'member']] as const) {
    const invite = await api(`/api/workspaces/${ws}/invites`, { role });
    who.id = (await raw(who, '/api/auth/register', { email: `${name}@example.com`, name, password: 'another good pass' })).body.user.id;
    await api(`/api/invites/${invite.code}/accept`, {}, 'POST', who);
  }
});
after(() => {
  server.close();
  receiver.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});
beforeEach(() => {
  run(`UPDATE automations SET enabled = 0`);
  run(`UPDATE webhooks SET enabled = 0`);
  received.length = 0;
  answer = { status: 204, body: '' };
  resetRateLimits();
});

const outcome = (entry: any) => entry.skipped;

describe('a task that a call keeps up to date', () => {
  it('is not written to once it is in a private project that never let the rule in', async () => {
    const open = await project();
    const secret = await project({ visibility: 'private' });
    const hook = await incoming();
    const made = await rule(null, {
      when: { on: 'call', hook: hook.id, key: 'id' }, then: [{ do: 'task', project: open.id, title: '{body.title}', body: '{body.text}' }],
    });
    await send(hook, { id: 'a1', title: 'Pump leaks', text: 'x' });
    const [filed] = tasksOf(open);
    await api(`/api/tasks/${filed.id}`, { project_id: secret.id }, 'PATCH');
    assert.equal(read(filed.id).project_id, secret.id);
    await send(hook, { id: 'a1', title: 'Pump leaks badly', text: 'y' });
    assert.deepEqual([read(filed.id).title, runs(made.id).at(-1).skipped], ['Pump leaks', 'left']);
  });

  it('is not written to by a project rule once it is in somebody else’s private project', async () => {
    const own = await project();
    const secret = await project({ visibility: 'private' });
    const hook = await incoming({ project_id: own.id });
    await rule(own, { when: { on: 'call', hook: hook.id, key: 'id' }, then: [{ do: 'task', title: '{body.title}' }] });
    await send(hook, { id: 'a1', title: 'Pump leaks' });
    const [filed] = tasksOf(own);
    await api(`/api/tasks/${filed.id}`, { project_id: secret.id }, 'PATCH');
    await send(hook, { id: 'a1', title: 'Pump leaks badly' });
    assert.equal(read(filed.id).title, 'Pump leaks');
  });

  it('keeps its title when a later call about it does not carry one', async () => {
    const p = await project();
    const hook = await incoming();
    await rule(p, { when: { on: 'call', hook: hook.id, key: 'id' }, then: [{ do: 'task', title: '{body.title}', body: '{body.text}' }] });
    await send(hook, { id: 'o-1', title: 'Broken pump', text: 'Third floor' });
    await send(hook, { id: 'o-1', event: 'acknowledged' });
    const [filed] = tasksOf(p);
    assert.deepEqual([filed.title, filed.description], ['Broken pump', 'Third floor']);
  });

  it('is finished when the call says it is over, however often its numbers changed before', async () => {
    const p = await project();
    const hook = await incoming();
    const made = await rule(p, {
      when: { on: 'call', hook: hook.id, key: 'check', done: { path: 'status', is: ['up'] } },
      then: [{ do: 'task', title: '{body.check} is slow: {body.value} s' }],
    });
    // A monitor that says every minute how bad it is.
    for (let minute = 0; minute < 10; minute += 1) await send(hook, { check: 'shop', status: 'down', value: 2 + minute / 10 });
    await send(hook, { check: 'shop', status: 'up', value: 0.2 });
    const [filed] = tasksOf(p);
    assert.deepEqual([runs(made.id).map(outcome).at(-1), read(filed.id).state], ['', 'Done']);
  });

  it('is finished when more than 300 alerts came and went in ten minutes', async () => {
    const p = await project();
    const hook = await incoming();
    await rule(p, ALERTS(hook));
    const many = (status: string, from: number) => grafana(...Array.from({ length: 50 }, (_, n) => alert(`m${from + n}`, status)));
    for (const from of [0, 50, 100, 150]) await send(hook, many('firing', from));
    for (const from of [0, 50, 100, 150]) await send(hook, many('resolved', from));
    const open = tasksOf(p).filter((row) => read(row.id).group_key !== 'completed').length;
    assert.deepEqual([tasksOf(p).length, open], [200, 0]);
  });
});

describe('answers to several calls out of one chain', () => {
  it('are each heard when a button sent several tasks', async () => {
    const p = await project();
    const back = await incoming({ name: 'n8n' });
    const out = await outgoing();
    const button = await rule(p, { when: { on: 'button' }, then: [{ do: 'send', hook: out.id }] }, { name: 'Build' });
    const answering = await rule(p, { when: { on: 'call', hook: back.id, tasks_in: ['task'] }, then: [{ do: 'move', state: p.states.Done }] }, { name: 'Built' });
    const mine = [await task(p), await task(p), await task(p)];
    await api(`/api/rules/${button.id}/press`, { task_ids: mine.map((row) => row.id) });
    // Three calls out, three executions of the flow, and each answers as n8n.md says.
    for (const call of queued(out.id)) await send(back, { task: call.body.data.task.identifier, ok: true }, { 'x-kolibri-chain': call.chain_id });
    assert.deepEqual([mine.map((row) => read(row.id).state), runs(answering.id).map(outcome)], [['Done', 'Done', 'Done'], ['', '', '']]);
  });

  it('are each heard when one push finished several tasks', async () => {
    const p = await project();
    const github = await incoming({ name: 'GitHub' });
    const back = await incoming({ name: 'n8n' });
    const out = await outgoing();
    await rule(p, { when: { on: 'entered', groups: ['completed'] }, then: [{ do: 'send', hook: out.id }] }, { name: 'Release' });
    const answering = await rule(p, { when: { on: 'call', hook: back.id, tasks_in: ['task'] }, then: [{ do: 'comment', text: 'Deployed' }] }, { name: 'Deployed' });
    const mine = [await task(p), await task(p)];
    await send(github, { commits: [{ message: `fixes ${mine[0].identifier}` }, { message: `fixes ${mine[1].identifier}` }] }, fromGithub('push'));
    for (const call of queued(out.id)) await send(back, { task: call.body.data.task.identifier }, { 'x-kolibri-chain': call.chain_id });
    assert.deepEqual([runs(answering.id).map(outcome), mine.map((row) => commentsOn(row.id).some((entry) => entry.body === 'Deployed'))], [['', ''], [true, true]]);
  });
});

describe('a renewed address', () => {
  it('does not take a call that was only begun at the old one', async () => {
    const p = await project();
    const hook = await incoming({ name: 'GitHub' });
    const mine = await task(p);
    const body = JSON.stringify({ commits: [{ message: `fixes ${mine.identifier}` }] });
    const { port } = new URL(base);
    const socket = connect(Number(port), '127.0.0.1');
    let said = '';
    socket.on('data', (chunk) => { said += String(chunk); });
    socket.write(`POST ${hook.path} HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body.slice(0, 5)}`);
    await new Promise((done) => setTimeout(done, 100));
    await api(`/api/webhooks/${hook.id}/renew`, {});
    await new Promise((done) => setTimeout(done, 100));
    socket.write(body.slice(5));
    await new Promise((done) => socket.on('close', done));
    assert.deepEqual([said.split('\r\n')[0], read(mine.id).state, commentsOn(mine.id).length], ['HTTP/1.1 404 Not Found', 'Backlog', 0]);
  });
});

describe('the key a receiver asks for', () => {
  it('is not shown when the receiver repeats it without the word before it', async () => {
    const hook = await outgoing({ url: receiverUrl });
    await api(`/api/webhooks/${hook.id}/key`, { header: 'Authorization', value: 'Bearer sk_live_51Hx0T' }, 'PUT');
    answer = { status: 401, body: '{"error":{"message":"Invalid API Key provided: sk_live_51Hx0T"}}' };
    // Ben runs the workspace as well, and did not type it.
    const test = await raw(ben, `/api/webhooks/${hook.id}/test`, {});
    assert.doesNotMatch(JSON.stringify(test.body), /sk_live_51Hx0T/);
  });
  it('is not shown when the receiver sends us to an address with it', async () => {
    const hook = await outgoing({ url: receiverUrl, events: 'task.created' });
    await api(`/api/webhooks/${hook.id}/key`, { header: 'X-Api-Key', value: 'sk_live_51Hx0T' }, 'PUT');
    answer = { status: 302, body: '', location: `${receiverUrl}?key=sk_live_51Hx0T` };
    const test = await raw(ben, `/api/webhooks/${hook.id}/test`, {});
    assert.doesNotMatch(JSON.stringify(test.body), /sk_live_51Hx0T/);
  });
});

describe('a call with an odd shape', () => {
  it('that is deeply nested still does what its rule says', async () => {
    const p = await project();
    const hook = await incoming();
    await rule(p, { when: { on: 'call', hook: hook.id }, then: [{ do: 'task', title: '{body.title}' }] });
    const deep = `{"title":"Deep","x":${'['.repeat(20_000)}${']'.repeat(20_000)}}`;
    const response = await fetch(`${base}${hook.path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: deep });
    assert.deepEqual([response.status, tasksOf(p).length, (await calls(hook)).length], [200, 1, 1]);
  });

  it('leaves no more of itself behind than the 64 KB that are promised', async () => {
    const p = await project();
    const hook = await incoming();
    const made = await rule(p, { when: { on: 'call', hook: hook.id, key: 'id' }, then: [{ do: 'task', title: 'x' }] });
    await send(hook, { id: 'k'.repeat(1_000_000) });
    const size = (sql: string, id: string) => Number(get<any>(sql, id).n ?? 0);
    const kept = {
      line: size(`SELECT max(length(result)) AS n FROM webhook_calls WHERE webhook_id = ?`, hook.id),
      log: size(`SELECT max(length(detail)) AS n FROM automation_runs WHERE automation_id = ?`, made.id),
      mark: size(`SELECT max(length(mark)) AS n FROM rule_marks WHERE rule_id = ?`, made.id),
    };
    assert.ok(kept.line < 65_536 && kept.log < 65_536 && kept.mark < 65_536, JSON.stringify(kept));
  });

  it('fills a field whose name has a space or an umlaut in it, as the editor offers it', async () => {
    const p = await project();
    const hook = await incoming();
    // `parts.tsx` inserts `{body.${path}}` for every path `pathsOf` lists.
    const { pathsOf } = await import('@kolibri/shared');
    const body = { 'Dein Name': 'Eva', Straße: 'Hafenweg 3', '@timestamp': '2026-12-26' };
    const title = pathsOf(body).map(({ path }) => `{body.${path}}`).join(' | ');
    await rule(p, { when: { on: 'call', hook: hook.id }, then: [{ do: 'task', title }] });
    await send(hook, body);
    assert.equal(tasksOf(p)[0].title, 'Eva | Hafenweg 3 | 2026-12-26');
  });
});

describe('where a call files', () => {
  it('is not a project somebody has archived', async () => {
    const p = await project();
    const hook = await incoming();
    const made = await rule(p, { when: { on: 'call', hook: hook.id }, then: [{ do: 'task', title: 'Into the archive' }] });
    await api(`/api/projects/${p.id}`, { archived: 1 }, 'PATCH');
    await send(hook, { n: 1 });
    assert.deepEqual([tasksOf(p).length, runs(made.id).map(outcome)], [0, ['nothing']]);
  });

  it('is not a project that has become private and never let the rule in', async () => {
    const p = await project();
    const hook = await incoming();
    const made = await rule(null, { when: { on: 'call', hook: hook.id }, then: [{ do: 'task', project: p.id, title: 'From outside' }] });
    await api(`/api/projects/${p.id}`, { visibility: 'private' }, 'PATCH');
    await send(hook, { n: 1 });
    assert.deepEqual([tasksOf(p).length, runs(made.id).map(outcome)], [0, ['nothing']]);
  });
});

describe('a list in a call', () => {
  it('sets a rule off for the entry that fits, not only when it is the first', async () => {
    const p = await project();
    const hook = await incoming();
    // "Only when alerts.0.labels.severity is critical", picked off the last call like every path is.
    const made = await rule(p, {
      when: { on: 'call', hook: hook.id, match: [{ path: 'alerts.0.labels.severity', is: ['critical'] }] },
      then: [{ do: 'tell', who: [{ kind: 'user', ref: ada.id }], text: '{body.alerts.0.labels.alertname}' }],
    });
    const warning = alert('w', 'firing', { labels: { alertname: 'DiskFilling', severity: 'warning' } });
    const critical = alert('c', 'firing', { labels: { alertname: 'ShopDown', severity: 'critical' } });
    await send(hook, grafana(critical, warning));
    assert.deepEqual(runs(made.id).map(outcome), ['']);
    await send(hook, grafana(warning, critical));
    assert.deepEqual([(await calls(hook))[0].answers.map(outcome), runs(made.id).map(outcome)], [[''], ['', '']]);
    await send(hook, grafana(warning, warning, warning));
    assert.deepEqual((await calls(hook))[0].answers.map(outcome), ['match'], 'and says once that none of them does');
  });

  it('that is longer than fifty says so somewhere', async () => {
    const p = await project();
    const hook = await incoming();
    await rule(p, ALERTS(hook));
    await send(hook, grafana(...Array.from({ length: 60 }, (_, n) => alert(`z${n}`))));
    const [line] = await calls(hook);
    assert.equal(tasksOf(p).length, 50);
    assert.deepEqual([line.answers[0].skipped, line.answers[0].left], ['cut', 10], 'said first, because a line keeps thirty answers');
  });
});

describe('a call that says it is over', () => {
  it('does not switch the rule off because only the owner may finish work here', async () => {
    const p = await project();
    const hook = await incoming();
    await api(`/api/states/${p.states.Done}`, { allowed_roles: ['owner'] }, 'PATCH');
    // Ben is an administrator, may write this rule, and nothing refuses it.
    const made = await api(`/api/workspaces/${ws}/rules`, { name: 'Alerts', project_id: p.id, definition: { v: 1, if: [], options: {}, ...ALERTS(hook) } }, 'POST', ben);
    const five = [0, 1, 2, 3, 4];
    await send(hook, grafana(...five.map((n) => alert(`f${n}`))));
    await send(hook, grafana(...five.map((n) => alert(`f${n}`, 'resolved'))));
    await send(hook, grafana(alert('new')));
    assert.deepEqual(
      [get<any>(`SELECT enabled, paused_reason FROM automations WHERE id = ?`, made.id).paused_reason, tasksOf(p).length], [null, 6],
      runs(made.id).at(-1).detail.error,
    );
  });

  it('does not let go of a task that the finished column would not take', async () => {
    const p = await project();
    const hook = await incoming();
    await rule(p, ALERTS(hook));
    await send(hook, grafana(alert('n1')));
    await api(`/api/states/${p.states.Done}`, { needs: ['estimate'], needs_mode: 'refuse' }, 'PATCH');
    for (let flap = 0; flap < 3; flap += 1) {
      await send(hook, grafana(alert('n1', 'resolved', { endsAt: `2026-12-26T1${flap}:30:00Z` })));
      await send(hook, grafana(alert('n1', 'firing', { startsAt: `2026-12-26T1${flap}:45:00Z` })));
    }
    // One alert, one task: `api.md` opens a new one after the old was finished or deleted, and it was neither.
    assert.deepEqual(tasksOf(p).map((row) => read(row.id).state), ['Backlog']);
  });
});

describe('a column that refuses what lacks something', () => {
  it('refuses a commit as it refuses a merged pull request, a person and a token', async () => {
    const p = await project();
    const hook = await incoming({ name: 'GitHub' });
    await api(`/api/states/${p.states.Done}`, { needs: ['reviewer'], needs_mode: 'refuse' }, 'PATCH');
    const mine = await task(p);
    assert.equal((await raw(ada, `/api/tasks/${mine.id}`, { state_id: p.states.Done }, 'PATCH')).status, 409);
    const made = await rule(p, { when: { on: 'pull_request', hook: hook.id, what: 'merged' }, then: [{ do: 'move', state: p.states.Done }] });
    await send(hook, merged({ title: mine.identifier }), fromGithub());
    assert.deepEqual([read(mine.id).state, runs(made.id)[0].detail.skipped[0].why], ['Backlog', 'needs']);
    const said = await send(hook, { ref: 'refs/heads/main', repository: { default_branch: 'main' }, commits: [{ message: `fixes ${mine.identifier}` }] }, fromGithub('push'));
    assert.deepEqual([read(mine.id).state, said.closed], ['Backlog', 0]);
  });
});

describe('what the list of calls keeps to itself', () => {
  it('is the name of a private project’s rule, also after the rule is gone for good', async () => {
    const secret = await project({ visibility: 'private' });
    const hook = await incoming({ name: 'Wide' });
    const made = await rule(secret, { when: { on: 'call', hook: hook.id, match: [{ path: 'type', is: ['exit'] }] }, then: [{ do: 'task', title: 'x' }] }, { name: 'Dismiss Mr Brown' });
    await send(hook, { type: 'other' });
    assert.doesNotMatch(JSON.stringify(await calls(hook, ben)), /Brown/);
    await api(`/api/automations/${made.id}`, undefined, 'DELETE');
    assert.doesNotMatch(JSON.stringify(await calls(hook, ben)), /Brown/);
    await new Promise((done) => setTimeout(done, 5));
    const emptied = await raw(ada, `/api/workspaces/${ws}/trash/empty`, {});
    assert.ok(emptied.status < 300, JSON.stringify(emptied));
    assert.equal(get(`SELECT 1 FROM automations WHERE id = ?`, made.id), undefined);
    assert.doesNotMatch(JSON.stringify(await calls(hook, ben)), /Brown/);
  });

  it('is what arrived for a private project, to an administrator who is not in it, whatever they do to the hook', async () => {
    const secret = await project({ visibility: 'private' });
    const own = await incoming({ name: 'Secret', project_id: secret.id });
    await send(own, { salary: 90000 });
    assert.equal((await raw(ben, `/api/webhooks/${own.id}/sample`)).status, 404);
    const moved = await raw(ben, `/api/webhooks/${own.id}`, { project_id: null }, 'PATCH');
    const sample = await raw(ben, `/api/webhooks/${own.id}/sample`);
    assert.doesNotMatch(JSON.stringify(sample.body), /90000/, `after a PATCH answered ${moved.status}`);
  });
});

describe('a pull request that is merged somewhere else', () => {
  it('leaves its tasks open until the work is on the main branch', async () => {
    const p = await project();
    const hook = await incoming({ name: 'GitHub' });
    const made = await rule(p, { when: { on: 'pull_request', hook: hook.id, what: 'merged' }, then: [{ do: 'move', state: p.states.Done }] });
    const one = await task(p);
    await send(hook, merged({ title: `${one.identifier} add a limit`, base: { ref: 'next' } }), fromGithub());
    assert.equal(read(one.id).state, 'Backlog');
    const [entry] = (await calls(hook))[0].answers;
    assert.deepEqual([entry.skipped, entry.missed.was], ['branch', 'next']);
    await send(hook, merged({ title: `${one.identifier} add a limit` }), fromGithub());
    assert.equal(read(one.id).state, 'Done');
    assert.equal(runs(made.id).length, 1);

    const gitlab = (into: string) => ({
      object_kind: 'merge_request', project: { default_branch: 'main' },
      object_attributes: { action: 'merge', title: 'x', url: 'https://gitlab.example/1', source_branch: 'a', target_branch: into, description: '' },
    });
    assert.deepEqual([pullRequestIn(gitlab('next'))!.aside, pullRequestIn(gitlab('main'))!.aside], ['next', undefined]);
  });
});

describe('a form', () => {
  it('that carries no JSON is read by its own fields', async () => {
    const p = await project();
    const hook = await incoming();
    await rule(p, { when: { on: 'call', hook: hook.id }, then: [{ do: 'task', title: '{body.What is broken?}' }] });
    const answered = await fetch(`${base}${hook.path}`, { method: 'POST', body: new URLSearchParams({ 'What is broken?': 'The pump' }) });
    assert.equal(answered.status, 200);
    assert.deepEqual(tasksOf(p).map((entry) => entry.title), ['The pump']);
  });
});

describe('one chain that goes round and round with something new each time', () => {
  it('comes to an end', async () => {
    const p = await project();
    const hook = await incoming();
    const made = await rule(p, { when: { on: 'call', hook: hook.id, key: 'id' }, then: [{ do: 'task', title: '{body.id}' }] });
    const chain = 'round-and-round-1';
    for (let n = 0; n < 104; n += 1) await send(hook, { id: `n${n}` }, { 'x-kolibri-chain': chain });
    assert.equal(tasksOf(p).length, 100);
    assert.deepEqual(runs(made.id).map(outcome).filter(Boolean), ['limit'], 'and is said once');
  });
});
