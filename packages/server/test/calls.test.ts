/**
 * Rules and other systems: what comes in starts them, and what they send goes
 * out.
 *
 * `inbound.test.ts` is about commits and `rules.test.ts` about the engine. This
 * is the join: a pull request that moves its task, an alert that opens one,
 * brings it up to date and finishes it, and two systems that answer each other
 * coming to an end. The payloads have the shape GitHub, GitLab, Alertmanager
 * and Grafana document, cut to the fields somebody would point at.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-calls-${process.pid}`;

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { rmSync } from 'node:fs';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { RuleDefinition } from '@kolibri/shared';

const { server } = await import('../src/index.ts');
const { all, get, run } = await import('../src/kernel/platform/db/index.ts');
const { env } = await import('../src/kernel/platform/env.ts');
const { resetRateLimits } = await import('../src/kernel/identity/ratelimit.ts');
const { pullRequestIn } = await import('../src/adapters/webhooks/pulls.ts');
const { kindOf, pruneCalls, sampleOf } = await import('../src/adapters/webhooks/inbox.ts');
const { flushDeliveries } = await import('../src/adapters/webhooks/webhooks.ts');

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
const arrived = async (n: number): Promise<void> => {
  for (let tries = 0; received.length < n && tries < 100; tries += 1) await new Promise((done) => setTimeout(done, 20));
  assert.equal(received.length, n);
};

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

describe('a pull request', () => {
  const DONE = (p: Project, hook: Hook): Partial<RuleDefinition> => ({
    when: { on: 'pull_request', hook: hook.id, what: 'merged' }, then: [{ do: 'move', state: p.states.Done }, { do: 'comment', text: 'Merged: {pull_request} by {actor}' }],
  });

  it('is read the same from GitHub and from GitLab, and only at the three moments a rule waits for', () => {
    const pull = { title: 'Add a limit', url: 'https://github.com/acme/shop/pull/41', branch: 'feature/limit', author: 'grace', body: '' };
    assert.deepEqual(pullRequestIn(merged()), { what: 'merged', ...pull });
    assert.deepEqual(pullRequestIn(github('closed')), { what: 'closed', ...pull });
    assert.deepEqual(pullRequestIn(github('reopened')), { what: 'opened', ...pull });
    for (const other of [github('labeled'), github('synchronize'), { commits: [] }, null, 'x', { pull_request: 7, action: 'opened' }]) assert.equal(pullRequestIn(other), null);
    const gitlab = (action: string) => ({
      object_kind: 'merge_request', user: { name: 'Grace', username: 'grace' },
      object_attributes: { action, title: 'Add a limit', url: 'https://gitlab.example/shop/-/merge_requests/7', source_branch: 'feature/limit', description: 'Closes it' },
    });
    assert.deepEqual(pullRequestIn(gitlab('merge')), {
      what: 'merged', title: 'Add a limit', url: 'https://gitlab.example/shop/-/merge_requests/7', branch: 'feature/limit', author: 'Grace', body: 'Closes it',
    });
    assert.deepEqual(['open', 'reopen', 'close', 'update', 'constructor'].map((action) => pullRequestIn(gitlab(action))?.what ?? null), ['opened', 'opened', 'closed', null, null]);
    assert.equal(pullRequestIn(github('opened', { html_url: 'javascript:alert(1)' }))!.url, '', 'what is not an address is not a link');
  });

  it('that is merged moves every task its title, branch or description names, once each', async () => {
    const p = await project();
    const hook = await incoming({ name: 'GitHub', project_id: p.id });
    const made = await rule(p, DONE(p, hook));
    const [one, two, three, template, other] = [await task(p), await task(p), await task(p), await task(p), await task(await project())];
    const body = merged({
      title: `${one.identifier} add a limit`, head: { ref: `feature/${two.identifier.toLowerCase()}_limit` },
      body: `Also ${three.identifier} and ${other.identifier}.\n<!-- name the task, e.g. ${template.identifier} -->`,
    });
    const answered = await send(hook, body, fromGithub());
    assert.equal(answered.rules, 3);
    assert.equal(answered.ignored, undefined);
    assert.deepEqual([one, two, three, template, other].map((row) => read(row.id).state), ['Done', 'Done', 'Done', 'Backlog', 'Backlog']);
    const [comment] = commentsOn(one.id);
    assert.equal(comment.body, 'Merged: https://github.com/acme/shop/pull/41 by grace');
    assert.equal(comment.rule_name, 'Rule');

    // Another delivery of the same merge, after somebody has taken the task up again.
    await api(`/api/tasks/${one.id}`, { state_id: p.states['In Progress'] }, 'PATCH');
    await send(hook, body, fromGithub());
    assert.equal(read(one.id).state, 'In Progress', 'merged is merged: it does not happen a second time');
    assert.equal(commentsOn(one.id).length, 1);
    assert.equal(runs(made.id).length, 3);
    assert.deepEqual((await calls(hook))[0].answers.map((entry: any) => entry.skipped), ['already-run', 'already-run', 'already-run']);
  });

  it('that is merged a second time as another request counts again', async () => {
    const p = await project();
    const hook = await incoming({ name: 'GitHub' });
    await rule(p, DONE(p, hook));
    const mine = await task(p);
    await send(hook, merged({ title: mine.identifier }), fromGithub());
    await api(`/api/tasks/${mine.id}`, { state_id: p.states['In Progress'] }, 'PATCH');
    await send(hook, merged({ title: mine.identifier, html_url: 'https://github.com/acme/shop/pull/42' }), fromGithub());
    assert.equal(read(mine.id).state, 'Done');
  });

  it('that is closed without a merge is not a merged one, and the card says what the rule waits for', async () => {
    const p = await project();
    const hook = await incoming({ name: 'GitHub' });
    await rule(p, DONE(p, hook), { name: 'Merged means done' });
    const mine = await task(p);
    const answered = await send(hook, github('closed', { title: mine.identifier }), fromGithub());
    assert.equal(answered.ignored, true);
    assert.equal(read(mine.id).state, 'Backlog');
    const [line] = await calls(hook);
    assert.equal(line.event, 'pull_request closed');
    assert.deepEqual(line.answers[0], { rule: line.answers[0].rule, name: 'Merged means done', skipped: 'other', missed: { path: '', is: ['merged'], was: 'closed' }, hidden: false, task: null, created: null });

    await send(hook, merged({ title: 'Names nothing' }), fromGithub());
    assert.equal((await calls(hook))[0].answers[0].skipped, 'no-task');
  });

  it('that is opened can leave a comment and nothing more', async () => {
    const p = await project();
    const hook = await incoming({ name: 'GitHub' });
    const when = { on: 'pull_request', hook: hook.id, what: 'opened' } as const;
    await assert.rejects(rule(p, { when, then: [{ do: 'move', state: p.states.Done }] }), /400/);
    await rule(p, { when, then: [{ do: 'comment', text: 'In review: {pull_request}' }] });
    const mine = await task(p);
    await send(hook, github('opened', { title: mine.identifier, state: 'open' }), fromGithub());
    assert.equal(commentsOn(mine.id)[0].body, 'In review: https://github.com/acme/shop/pull/41');
  });

  it('does not reach a private project through a rule for every project', async () => {
    const secret = await project({ visibility: 'private' });
    const hook = await incoming({ name: 'GitHub' });
    await rule(null, { when: { on: 'pull_request', hook: hook.id, what: 'merged' }, then: [{ do: 'priority', to: 'low' }] });
    const mine = await task(secret);
    await send(hook, merged({ title: mine.identifier }), fromGithub());
    assert.equal(read(mine.id).priority, 'none');
  });
});

describe('a call that names a task', () => {
  it('runs the rule once for each, when what it says fits', async () => {
    const p = await project();
    const hook = await incoming({ name: 'Deploy', project_id: p.id });
    const made = await rule(p, {
      when: { on: 'call', hook: hook.id, match: [{ path: 'environment', is: ['live', 'production'] }], tasks_in: ['tasks', 'note'] },
      then: [{ do: 'move', state: p.states.Done }, { do: 'comment', text: 'Live in {body.version}' }],
    });
    const [one, two] = [await task(p), await task(p)];
    await send(hook, { environment: 'staging', tasks: [one.identifier], note: '', version: '1.4' });
    assert.equal(read(one.id).state, 'Backlog');
    assert.deepEqual((await calls(hook))[0].answers[0].missed, { path: 'environment', is: ['live', 'production'], was: 'staging' });

    await send(hook, { environment: 'Production', tasks: [one.identifier, one.identifier], note: `with ${two.identifier.toLowerCase()}`, version: '1.4' });
    assert.deepEqual([one, two].map((row) => [read(row.id).state, commentsOn(row.id).map((comment) => comment.body)]), [['Done', ['Live in 1.4']], ['Done', ['Live in 1.4']]]);
    assert.equal(runs(made.id).length, 2);
    // Nobody signed in did this, and the trail says who did.
    const trail: any = get(`SELECT actor_id, via, cause_id FROM activities WHERE task_id = ? AND field = 'state_id'`, one.id);
    assert.deepEqual({ ...trail }, { actor_id: 'system', via: 'rule', cause_id: made.id });
  });

  it('finishes it where the call says it is over', async () => {
    const p = await project();
    const hook = await incoming({ name: 'Build' });
    await rule(p, { when: { on: 'call', hook: hook.id, tasks_in: ['ref'], done: { path: 'state', is: ['shipped'] } }, then: [{ do: 'priority', to: 'high' }] });
    const mine = await task(p);
    await send(hook, { ref: mine.identifier, state: 'building' });
    assert.deepEqual([read(mine.id).priority, read(mine.id).state], ['high', 'Backlog']);
    await send(hook, { ref: mine.identifier, state: 'shipped' });
    assert.equal(read(mine.id).state, 'Done');
    assert.match(commentsOn(mine.id)[0].body, /Build.*over/);
  });
});

describe('an alert', () => {
  it('opens one task, brings it up to date, finishes it, and opens the next', async () => {
    const p = await project();
    const hook = await incoming();
    const made = await rule(p, ALERTS(hook), { name: 'One task per alert' });

    await send(hook, grafana(alert('f1')));
    const [first] = tasksOf(p);
    assert.deepEqual([first.title, first.description, first.rule_id], ['HighLatency: p95 above 2 s', 'https://grafana.example/alerting/1', made.id]);

    await send(hook, grafana(alert('f1', 'firing', { annotations: { summary: 'p95 above 9 s' } })));
    assert.equal(tasksOf(p).length, 1, 'the same alert again is the same task');
    assert.equal(read(first.id).title, 'HighLatency: p95 above 9 s');
    const again = runs(made.id)[1];
    assert.deepEqual([again.skipped, again.task_id, again.detail.changed.map((change: any) => change.field)], ['', first.id, ['title']]);

    await send(hook, grafana(alert('f1', 'resolved')));
    assert.equal(read(first.id).state, 'Done');
    assert.match(commentsOn(first.id)[0].body, /Grafana.*over/);

    await send(hook, grafana(alert('f1')));
    assert.deepEqual(tasksOf(p).map((row) => read(row.id).state), ['Done', 'Backlog'], 'down again is a new thing');
  });

  it('is filed without the path of a field it came without, and says so only where a line has words of its own', async () => {
    const p = await project();
    const hook = await incoming();
    const made = await rule(p, {
      when: { on: 'call', hook: hook.id, key: 'alerts.0.fingerprint' },
      then: [
        { do: 'task', title: '{body.alerts.0.labels.alertname} {body.alerts.0.labels.host}', body: '{body.alerts.0.annotations.summary}\n\nSeverity: {body.alerts.0.labels.severity}\n\n{body.alerts.0.generatorURL}' },
        { do: 'tell', who: [{ kind: 'user', ref: ada.id }], text: '{body.alerts.0.annotations.summary}' },
      ],
    }, { name: 'One task per alert' });
    await send(hook, grafana(alert('whole', 'firing', { labels: { alertname: 'Disk', host: 'db-1', severity: 'low' } })));
    await send(hook, grafana(alert('bare', 'firing', { labels: { alertname: 'Disk' }, annotations: { summary: '' }, generatorURL: undefined })));
    await send(hook, grafana({ status: 'firing', fingerprint: 'nothing' }));
    assert.deepEqual(tasksOf(p).map((row) => [row.title, row.description]), [
      ['Disk db-1', 'p95 above 2 s\n\nSeverity: low\n\nhttps://grafana.example/alerting/1'],
      ['Disk', 'Severity: not given'],
      ['One task per alert', 'Severity: not given'],
    ]);
    const told = all<any>(`SELECT title FROM notifications WHERE user_id = ? AND kind = 'rule' ORDER BY rowid DESC LIMIT 3`, ada.id);
    assert.deepEqual(told.map((row) => row.title).reverse(), ['p95 above 2 s', 'not given', 'not given']);
    assert.deepEqual(runs(made.id).map((entry) => entry.skipped), ['', '', '']);
  });

  it('is one task for each alert of a call, and each ends by itself', async () => {
    const p = await project();
    const hook = await incoming();
    await rule(p, ALERTS(hook));
    const named = (name: string, fingerprint: string, status = 'firing') => alert(fingerprint, status, { labels: { alertname: name }, annotations: { summary: 'x' } });
    await send(hook, grafana(named('Disk', 'a'), named('CPU', 'b')));
    assert.deepEqual(tasksOf(p).map((row) => row.title), ['Disk: x', 'CPU: x']);
    await send(hook, grafana(named('Disk', 'a', 'resolved'), named('CPU', 'b'), named('RAM', 'c')));
    assert.deepEqual(tasksOf(p).map((row) => [row.title, read(row.id).state]), [['Disk: x', 'Done'], ['CPU: x', 'Backlog'], ['RAM: x', 'Backlog']]);
    await send(hook, grafana(...Array.from({ length: 70 }, (_, i) => named('Many', `m${i}`))));
    assert.equal(tasksOf(p).length, 3 + 50, 'and no more than fifty of them');
  });

  it('is a new task when somebody finished or deleted the last one', async () => {
    const p = await project();
    const hook = await incoming();
    await rule(p, ALERTS(hook));
    await send(hook, grafana(alert('f2')));
    await api(`/api/tasks/${tasksOf(p)[0].id}`, { state_id: p.states.Done }, 'PATCH');
    await send(hook, grafana(alert('f2', 'firing', { startsAt: '2026-12-26T11:00:00Z' })));
    assert.equal(tasksOf(p).length, 2);
    await api(`/api/tasks/${tasksOf(p)[1].id}`, undefined, 'DELETE');
    await send(hook, grafana(alert('f2', 'firing', { startsAt: '2026-12-26T12:00:00Z' })));
    assert.equal(tasksOf(p).length, 2);
    // Over, when what it was about is closed already: nothing to do, and nothing left behind.
    await api(`/api/tasks/${tasksOf(p)[1].id}`, { state_id: p.states.Done }, 'PATCH');
    await send(hook, grafana(alert('f2', 'resolved')));
    assert.equal((await calls(hook))[0].answers[0].skipped, 'not-open');
    assert.equal(get(`SELECT 1 FROM rule_marks WHERE mark = 'call:f2'`), undefined);
  });

  it('never writes over what somebody added to the task', async () => {
    const p = await project();
    const hook = await incoming();
    await rule(p, ALERTS(hook));
    await send(hook, grafana(alert('f3')));
    const [mine] = tasksOf(p);
    await api(`/api/tasks/${mine.id}`, { description: 'It is the new index.' }, 'PATCH');
    for (const summary of ['p95 above 3 s', 'p95 above 4 s']) await send(hook, grafana(alert('f3', 'firing', { annotations: { summary }, generatorURL: `https://grafana.example/${summary.length}` })));
    assert.deepEqual([read(mine.id).title, read(mine.id).description], ['HighLatency: p95 above 4 s', 'It is the new index.']);
  });

  it('that never fitted is not spoken of when it ends', async () => {
    const p = await project();
    const hook = await incoming();
    const definition = ALERTS(hook);
    Object.assign(definition.when!, { match: [{ path: 'alerts.0.labels.severity', is: ['critical'] }, { path: 'status', is: ['firing'] }] });
    await rule(p, definition);
    const minor = { labels: { alertname: 'Slow', severity: 'info' } };
    await send(hook, grafana(alert('f4', 'firing', minor)));
    await send(hook, grafana(alert('f4', 'resolved', minor)));
    assert.equal(tasksOf(p).length, 0);
    // One that did fit ends although its last call no longer says "firing".
    await send(hook, grafana(alert('f5')));
    await send(hook, grafana(alert('f5', 'resolved')));
    assert.equal(read(tasksOf(p)[0].id).state, 'Done');
  });

  it('is told apart from a retry by its key, where the sender numbers nothing', async () => {
    const p = await project();
    const hook = await incoming({ name: 'Uptime' });
    await rule(p, { when: { on: 'call', hook: hook.id, key: 'monitor', done: { path: 'status', is: ['up'] } }, then: [{ do: 'task', title: '{body.monitor} is down' }] });
    const plain = await rule(p, { when: { on: 'call', hook: hook.id, match: [{ path: 'status', is: ['down'] }] }, then: [{ do: 'tell', who: [{ kind: 'user', ref: ada.id }], text: 'Down' }] });
    const down = { monitor: 'shop', status: 'down' };
    for (const body of [down, down, { monitor: 'shop', status: 'up' }, down]) await send(hook, body);
    assert.deepEqual(tasksOf(p).map((row) => read(row.id).state), ['Done', 'Backlog']);
    assert.equal(runs(plain.id).length, 1, 'without a key the same bytes are the same call');
    // With an id of its own the sender has said it: the same one, for every rule.
    await send(hook, { ...down, n: 1 }, { 'idempotency-key': 'one' });
    assert.equal((await send(hook, { ...down, n: 2 }, { 'idempotency-key': 'one' })).repeat, true);
    assert.deepEqual((await calls(hook))[0].answers, []);
  });

  it('from a sender that leaves the field out is not taken for one', async () => {
    const p = await project();
    const hook = await incoming();
    await rule(p, ALERTS(hook));
    await send(hook, { zen: 'Keep it logically awesome.' });
    assert.equal(tasksOf(p).length, 0);
    assert.deepEqual((await calls(hook))[0].answers[0].missed, { path: 'alerts.0.fingerprint', is: [], was: null });
  });

  it('is refused as a rule when it says what is over and not what', async () => {
    const p = await project();
    const hook = await incoming();
    const save = (when: object) => raw(ada, `/api/workspaces/${ws}/rules`, {
      name: 'x', project_id: p.id, definition: { v: 1, when: { on: 'call', hook: hook.id, ...when }, if: [], then: [{ do: 'task', title: 'x' }] },
    });
    assert.deepEqual((await save({ done: { path: 'status', is: ['up'] } })).body.problems?.map((problem: any) => problem.code), ['key_needed']);
    for (const broken of [{ match: 'x' }, { match: [{ path: 1 }] }, { tasks_in: 'x' }, { key: {} }, { done: [] }]) {
      const { status, body } = await save(broken);
      assert.equal(status, 400);
      assert.match(body.message, new RegExp(`when\\.${Object.keys(broken)[0]}`), 'and says where it cannot be read');
    }
  });
});

describe('trying a rule on the last call', () => {
  it('says what each alert in it would become, and leaves nothing behind', async () => {
    const p = await project();
    const hook = await incoming();
    const definition = { v: 1, if: [], options: {}, ...ALERTS(hook) } as RuleDefinition;
    const attempt = async (when: object, body: unknown) => (await api(`/api/workspaces/${ws}/rules/try`, {
      name: 'x', project_id: p.id, body, definition: { ...definition, when: { ...definition.when, ...when } },
    })).calls.map((entry: any) => [entry.skipped, entry.title, entry.missed?.was]);
    const body = grafana(alert('t1'), alert('t2', 'resolved'));
    assert.deepEqual(await attempt({}, body), [['', 'HighLatency: p95 above 2 s', undefined], ['not-open', null, undefined]]);
    assert.deepEqual(await attempt({ match: [{ path: 'receiver', is: ['pager'] }] }, grafana(alert('t1'))), [['match', null, 'kolibri']]);
    assert.equal(tasksOf(p).length, 0);
    assert.equal(get(`SELECT 1 FROM rule_marks WHERE mark = 'call:t1'`), undefined);
  });
});

describe('what an assistant is told about a task', () => {
  it('is to name it in the pull request, and that merging moves it only where that is so', async () => {
    const p = await project();
    const hook = await incoming({ name: 'GitHub' });
    const mine = await task(p);
    const { token } = await api('/api/tokens', { name: 'assistant', workspaceId: ws });
    const line = async () => (await raw(null, '/mcp', {
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_task', arguments: { task: mine.identifier } },
    }, 'POST', { authorization: `Bearer ${token}` })).body.result.structuredContent.pull_request;
    assert.equal(await line(), `Write ${mine.identifier} into the title or description of the pull request, so that whoever reads it finds this task.`);
    await rule(p, { when: { on: 'pull_request', hook: hook.id, what: 'merged' }, then: [{ do: 'move', state: p.states.Done }] });
    assert.equal(await line(), `Write ${mine.identifier} into the title or description of the pull request, so that merging it moves this task.`);
    await api(`/api/webhooks/${hook.id}`, { enabled: 0 }, 'PATCH');
    assert.match(await line(), /finds this task/);
  });
});

describe('what goes out', () => {
  it('is the text a chat can read, or the task and its link', async () => {
    const p = await project();
    env.publicUrl = 'https://kolibri.example';
    try {
      const slack = await outgoing({ name: 'Slack', format: 'slack' });
      const discord = await outgoing({ name: 'Discord', format: 'discord' });
      const plain = await outgoing({ name: 'n8n' });
      await rule(p, {
        when: { on: 'changed', field: 'priority' },
        then: [{ do: 'send', hook: slack.id, text: 'Look: {title}' }, { do: 'send', hook: discord.id }, { do: 'send', hook: plain.id, text: '{identifier}' }],
      }, { name: 'Urgent goes out' });
      const mine = await task(p, 'Till <!channel> down');
      await api(`/api/tasks/${mine.id}`, { priority: 'urgent' }, 'PATCH');
      assert.deepEqual(queued(slack.id)[0].body, { text: 'Look: Till &lt;!channel&gt; down' });
      assert.deepEqual(queued(discord.id)[0].body, {
        content: `${mine.identifier} Till <!channel> down\nhttps://kolibri.example/t/${mine.id}`, allowed_mentions: { parse: [] },
      });
      const { event, instance, data } = queued(plain.id)[0].body;
      assert.deepEqual([event, instance, data.rule.name, data.text], ['rule.sent', 'https://kolibri.example', 'Urgent goes out', mine.identifier]);
      assert.deepEqual([data.task.identifier, data.task.priority, data.task.state_name, data.vars.title], [mine.identifier, 'urgent', 'Backlog', mine.title]);
      assert.equal(data.task.clocks, undefined, 'a task as a receiver sees one, not the row');
    } finally { env.publicUrl = ''; }
  });

  it('goes nowhere when the connection is off, and the log says so', async () => {
    const p = await project();
    const hook = await outgoing();
    const made = await rule(p, { when: { on: 'commented' }, then: [{ do: 'send', hook: hook.id }] });
    await api(`/api/webhooks/${hook.id}`, { enabled: 0 }, 'PATCH');
    const mine = await task(p);
    await api(`/api/workspaces/${ws}/comments`, { task_id: mine.id, body: 'x' });
    assert.equal(queued(hook.id).length, 0);
    assert.deepEqual(runs(made.id)[0].detail.skipped, [{ index: 0, why: 'no_connection' }]);
  });

  it('is not sent by trying the rule', async () => {
    const p = await project();
    const hook = await outgoing({ url: receiverUrl });
    const mine = await task(p);
    const tried = await api(`/api/workspaces/${ws}/rules/try`, {
      name: 'x', project_id: p.id, task_id: mine.id, definition: { v: 1, when: { on: 'commented' }, if: [], then: [{ do: 'send', hook: hook.id }] },
    });
    assert.deepEqual(tried.outcome.detail.sent, [hook.id], 'it says it would');
    await new Promise((done) => setTimeout(done, 150));
    assert.deepEqual([queued(hook.id).length, received.length], [0, 0]);
  });

  it('names the run of rules it is from, for a rule’s own step and for every event a rule brings about', async () => {
    const p = await project();
    const hook = await outgoing({ url: receiverUrl, events: 'task.moved,task.updated' });
    const made = await rule(p, { when: { on: 'commented' }, then: [{ do: 'move', state: p.states['In Review'] }, { do: 'send', hook: hook.id }] });
    const mine = await task(p);
    await api(`/api/tasks/${mine.id}`, { title: 'By hand' }, 'PATCH');
    await arrived(1);
    assert.equal(received[0].headers['x-kolibri-chain'], undefined, 'a person’s change answers nobody');
    await api(`/api/workspaces/${ws}/comments`, { task_id: mine.id, body: 'x' });
    await arrived(4);
    const [entry] = runs(made.id);
    assert.deepEqual(received.slice(1).map((call) => [call.headers['x-kolibri-event'], call.headers['x-kolibri-chain']]).sort(), [
      ['rule.sent', entry.chain_id], ['task.moved', entry.chain_id], ['task.updated', entry.chain_id],
    ]);
  });
});

describe('two systems that answer each other', () => {
  it('stop after one round when the chain is passed on', async () => {
    const p = await project();
    const hook = await incoming({ name: 'n8n' });
    const out = await outgoing();
    const [review, back] = [p.states['In Review'], p.states['In Progress']];
    const sending = await rule(p, { when: { on: 'entered', states: [review] }, then: [{ do: 'send', hook: out.id }] }, { name: 'Out' });
    const answering = await rule(p, { when: { on: 'call', hook: hook.id, tasks_in: ['task'] }, then: [{ do: 'move', state: review }] }, { name: 'Back' });
    const mine = await task(p);
    await api(`/api/tasks/${mine.id}`, { state_id: review }, 'PATCH');
    const chain = queued(out.id)[0].chain_id;
    assert.equal(chain, runs(sending.id)[0].chain_id);

    await api(`/api/tasks/${mine.id}`, { state_id: back }, 'PATCH');
    await send(hook, { task: mine.identifier, n: 1 }, { 'x-kolibri-chain': chain });
    assert.equal(read(mine.id).state_id, review, 'the answer is heard');
    assert.equal(runs(answering.id)[0].chain_id, chain);
    assert.equal(queued(out.id).length, 1, 'and not answered again');
    assert.deepEqual(runs(sending.id).map((entry) => entry.skipped), ['', 'loop']);

    await api(`/api/tasks/${mine.id}`, { state_id: back }, 'PATCH');
    await send(hook, { task: mine.identifier, n: 2 }, { 'x-kolibri-chain': chain });
    assert.equal(read(mine.id).state_id, back);
    assert.equal((await calls(hook))[0].answers[0].skipped, 'loop');
  });

  it('are stopped after ten rounds when it is not, and the rule’s owner hears of it once', async () => {
    const p = await project();
    const hook = await incoming({ name: 'n8n' });
    const made = await rule(p, { when: { on: 'call', hook: hook.id, tasks_in: ['task'] }, then: [{ do: 'comment', text: '{body.n}' }] }, { name: 'Echo' });
    const [mine, other] = [await task(p), await task(p)];
    for (let n = 0; n < 14; n += 1) await send(hook, { task: mine.identifier, n });
    assert.equal(commentsOn(mine.id).length, 10);
    assert.deepEqual(runs(made.id).filter((entry) => entry.skipped).map((entry) => [entry.skipped, entry.detail.often]), [['limit', 10]], 'one line, not one a call');
    assert.deepEqual((await calls(hook)).slice(0, 4).map((line) => line.answers[0].skipped), ['limit', 'limit', 'limit', 'limit']);
    const news = all<any>(`SELECT user_id, title, body FROM notifications WHERE kind = 'rule_problem' AND title LIKE '%Echo%'`);
    assert.deepEqual(news.map((row) => [row.user_id, row.body]), [[ada.id, mine.identifier]]);
    await send(hook, { task: other.identifier, n: 1 });
    assert.equal(commentsOn(other.id).length, 1, 'another task is another matter');
    run(`UPDATE automation_runs SET created_at = created_at - 660000 WHERE automation_id = ?`, made.id);
    await send(hook, { task: mine.identifier, n: 'later' });
    assert.equal(commentsOn(mine.id).length, 11);
  });

  it('are stopped after sixty when it is about nothing in particular', async () => {
    const p = await project();
    const hook = await incoming({ name: 'n8n' });
    await rule(p, { when: { on: 'call', hook: hook.id }, then: [{ do: 'task', title: '{body.n}' }] });
    for (let n = 0; n < 63; n += 1) await send(hook, { n });
    assert.equal(tasksOf(p).length, 60);
  });
});

describe('the list of calls', () => {
  it('has every one, also when nothing came of it, and an administrator’s eyes only', async () => {
    const p = await project();
    const hook = await incoming({ name: 'GitHub' });
    await send(hook, { zen: 'Design for failure.' }, fromGithub('ping'));
    const off = await rule(p, { when: { on: 'call', hook: hook.id }, then: [{ do: 'task', title: 'x' }] }, { name: 'Off', enabled: false });
    await send(hook, { type: 'invoice.paid' });
    const mine = await task(p);
    await send(hook, { commits: [{ message: `fixes ${mine.identifier}` }] }, fromGithub('push'));
    const lines = await calls(hook);
    assert.deepEqual(lines.map((line) => line.event), ['push', 'invoice.paid', 'ping']);
    assert.deepEqual(lines[0].result, { outcome: 'done', linked: 1, closed: 1, held: 0, asked: 1 });
    assert.deepEqual([lines[1].answers[0].rule, lines[1].answers[0].skipped], [off.id, 'off']);
    assert.deepEqual(lines[2].answers, []);
    for (const path of ['calls', 'sample']) assert.equal((await raw(lin, `/api/webhooks/${hook.id}/${path}`)).status, 403);
    for (let n = 0; n < 60; n += 1) await send(hook, { n });
    assert.equal((await calls(hook)).length, 63, 'a busy morning does not push its first call out');
  });

  it('does not tell an administrator what happened in a project they are not in', async () => {
    const secret = await project({ visibility: 'private' });
    const hook = await incoming({ name: 'Wide' });
    const own = await incoming({ name: 'Secret', project_id: secret.id });
    await rule(secret, { when: { on: 'call', hook: hook.id }, then: [{ do: 'task', title: 'Terminate a contract' }] }, { name: 'Contracts' });
    await send(hook, { a: 1 });
    await send(own, { a: 1 });
    assert.equal((await calls(hook))[0].answers[0].created.title, 'Terminate a contract');
    assert.deepEqual((await calls(hook, ben))[0].answers, [{ rule: null, name: null, skipped: '', hidden: true }]);
    for (const path of ['calls', 'sample']) assert.equal((await raw(ben, `/api/webhooks/${own.id}/${path}`)).status, 404);
  });

  it('keeps a call for a fortnight, and the body of the last one, as much of it as is of use', async () => {
    const hook = await incoming();
    const sample = async () => (await api(`/api/webhooks/${hook.id}/sample`)).sample;
    assert.equal(await sample(), null);
    await send(hook, { n: 1 });
    await send(hook, grafana(alert('s1')));
    const last = await sample();
    assert.equal(last.body.alerts[0].fingerprint, 's1');
    assert.ok(last.id && Date.now() - last.received_at < 5000);
    assert.equal(get<any>(`SELECT count(*) AS n FROM webhook_calls WHERE webhook_id = ? AND body IS NOT NULL`, hook.id).n, 1);

    await send(hook, { title: 'Big', list: Array.from({ length: 90 }, () => ({ text: 'x'.repeat(1000) })) });
    const cut = (await sample()).body;
    assert.deepEqual([cut.title, cut.list.length, cut.list[0].text.length], ['Big', 3, 201]);
    assert.equal(sampleOf(Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`field_${i}`, 'x'.repeat(50)]))), null);

    const back = (days: number) => run(`UPDATE webhook_calls SET received_at = received_at - ?`, days * 86_400_000);
    back(13);
    pruneCalls();
    assert.ok(await sample(), 'thirteen days later it is still there');
    assert.equal((await calls(hook)).length, 3);
    back(1);
    assert.equal(await sample(), null, 'and a day after that neither is shown, whether or not anything was cleared away yet');
    assert.deepEqual(await calls(hook), []);
    assert.ok(pruneCalls() >= 3);
    assert.equal(get(`SELECT 1 FROM webhook_calls`), undefined);
  });

  it('says what kind each was, from wherever the sender put it', () => {
    const kinds: [Record<string, string>, unknown, string | null][] = [
      [{ 'x-github-event': 'pull_request' }, { action: 'closed' }, 'pull_request closed'],
      [{ 'x-gitlab-event': 'Merge Request Hook' }, { object_kind: 'merge_request', object_attributes: { action: 'merge' } }, 'merge_request merge'],
      [{}, { status: 'firing', alerts: [] }, 'firing'], [{}, { type: 'invoice.paid', status: 'x' }, 'invoice.paid'],
      [{}, { event: { id: 1 } }, null], [{}, 'text', null], [{}, null, null],
    ];
    for (const [headers, body, kind] of kinds) assert.equal(kindOf(headers, body), kind);
  });
});

describe('the key a receiver asks for', () => {
  it('is sent with every call, kept sealed, and answered by no door', async () => {
    const hook = await outgoing({ url: receiverUrl, events: 'task.created' });
    const key = `/api/webhooks/${hook.id}/key`;
    const secret = 'Bearer s3cret-key';
    assert.deepEqual(await api(key, { header: 'Authorization', value: secret }, 'PUT'), { ok: true, auth_header: 'Authorization' });

    const p = await project();
    await task(p);
    await arrived(1);
    assert.equal(received[0].headers.authorization, secret);
    answer = { status: 401, body: `You sent ${secret}` };
    const test = await raw(ada, `/api/webhooks/${hook.id}/test`, {});
    assert.equal(received[1].headers.authorization, secret);
    assert.match(test.body.message, /You sent •••/);

    const doors = [test.body, await api(`/api/webhooks/${hook.id}`), await api(`/api/webhooks/${hook.id}/secret`), await api(`/api/webhooks/${hook.id}/deliveries`),
      await api(`/api/workspaces/${ws}/webhooks`), await api(`/api/sync/pull?workspace=${ws}&since=0`)];
    assert.doesNotMatch(JSON.stringify(doors), /s3cret/);
    assert.doesNotMatch(JSON.stringify(doors), /auth_value/);
    assert.doesNotMatch(String(get<any>(`SELECT auth_value FROM webhooks WHERE id = ?`, hook.id).auth_value), /s3cret/);
    assert.equal((await api(`/api/webhooks/${hook.id}`)).auth_header, 'Authorization');

    answer = { status: 204, body: '' };
    assert.equal((await api(key, undefined, 'DELETE')).auth_header, null);
    await task(p);
    await arrived(3);
    assert.equal(received[2].headers.authorization, undefined);
  });

  it('stays behind when the receiver redirects', async () => {
    const hook = await outgoing({ url: receiverUrl });
    await api(`/api/webhooks/${hook.id}/key`, { header: 'X-Api-Key', value: 'abc' }, 'PUT');
    answer = { status: 302, body: '', location: receiverUrl.replace('/hook', '/elsewhere') };
    await raw(ada, `/api/webhooks/${hook.id}/test`, {});
    assert.ok(received.length > 1);
    assert.deepEqual([...new Set(received.map((call, at) => `${at ? 'after' : 'first'} ${call.headers['x-api-key']}`))], ['first abc', 'after undefined']);
  });

  it('does not follow the address to another host', async () => {
    const hook = await outgoing({ url: 'https://api.example.com/a' });
    const row = () => get<any>(`SELECT auth_header, auth_value FROM webhooks WHERE id = ?`, hook.id);
    await api(`/api/webhooks/${hook.id}/key`, { header: 'X-Api-Key', value: 'abc' }, 'PUT');
    await api(`/api/webhooks/${hook.id}`, { url: 'https://api.example.com/b' }, 'PATCH');
    assert.equal(row().auth_header, 'X-Api-Key');
    await api(`/api/webhooks/${hook.id}`, { url: 'https://elsewhere.example/b' }, 'PATCH');
    assert.deepEqual({ ...row() }, { auth_header: null, auth_value: null });
  });

  it('is an administrator’s to set, on a call out, in a header that can carry one', async () => {
    const hook = await outgoing();
    const set = (body: unknown, who = ada, id = hook.id) => raw(who, `/api/webhooks/${id}/key`, body, 'PUT').then((reply) => reply.status);
    assert.equal(await set({ header: 'X-Api-Key', value: 'abc' }, lin), 403);
    for (const body of [{ header: 'Host', value: 'x' }, { header: 'x-kolibri-signature', value: 'x' }, { header: 'A b', value: 'x' }, { header: 'X', value: 'a\r\nB: c' }, { header: 'X', value: '' }, {}]) {
      assert.equal(await set(body), 400, JSON.stringify(body));
    }
    assert.equal(await set({ header: 'X-Api-Key', value: 'abc' }, ada, (await incoming()).id), 400);
  });

  it('that cannot be opened any more stops the call and says what to do', async () => {
    const hook = await outgoing({ url: receiverUrl, events: 'task.created' });
    run(`UPDATE webhooks SET auth_header = 'X-Key', auth_value = 'v1.a.b.c' WHERE id = ?`, hook.id);
    await task(await project());
    await flushDeliveries();
    assert.equal(received.length, 0, 'never without the key somebody set');
    const [line] = (await api(`/api/webhooks/${hook.id}/deliveries`)).deliveries;
    assert.ok(line.failed_at);
    assert.match(line.last_error, /Enter it again/);
  });
});

describe('a new address', () => {
  it('stops the old one at once', async () => {
    const hook = await incoming();
    await send(hook, { n: 1 });
    assert.equal((await raw(lin, `/api/webhooks/${hook.id}/renew`, {})).status, 403);
    const { secret, url } = await api(`/api/webhooks/${hook.id}/renew`, {});
    assert.ok(url.endsWith(`/api/hooks/${secret}`) && !hook.path.endsWith(secret));
    assert.equal((await raw(null, hook.path, { n: 2 })).status, 404);
    await send({ id: hook.id, path: await pathOf(hook.id) }, { n: 3 });
    assert.equal((await calls(hook)).length, 2, 'and what arrived before is still there');
  });

  it('is a new signing secret for one that calls out', async () => {
    const hook = await outgoing({ url: receiverUrl, events: 'task.created' });
    const before = (await api(`/api/webhooks/${hook.id}/secret`)).secret;
    const { secret, url } = await api(`/api/webhooks/${hook.id}/renew`, {});
    assert.ok(url === null && secret && secret !== before);
    await task(await project());
    await arrived(1);
    const { sign } = await import('../src/adapters/webhooks/webhooks.ts');
    assert.equal(received[0].headers['x-kolibri-signature'], sign(secret, JSON.stringify(received[0].body)));
  });
});
