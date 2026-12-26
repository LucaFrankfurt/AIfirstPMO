/**
 * Lines of a page given to people, over MCP.
 *
 * The case this was built for: an assistant writes a code audit as a page and
 * gives each finding to whoever should fix it — and later asks who holds what.
 * The owner is `{@handle}` in the text, so the write is a rewrite of the body
 * and the read is a reading of it; what is pinned here is that the tools spell
 * a handle that names exactly one person, replace an owner rather than add a
 * second, refuse what cannot be owned by saying so, and show a token holder
 * nothing of a page its owner may not see.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-mcp-assign-${process.pid}`;

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';

const { server } = await import('../src/index.ts');
const { resetRateLimits } = await import('../src/kernel/identity/ratelimit.ts');
const { all, run } = await import('../src/kernel/platform/db/index.ts');

let base = '';
const cookies: Record<string, string> = {};

async function api<T = any>(who: string, path: string, options: { method?: string; body?: unknown; token?: string } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  else if (cookies[who]) headers.cookie = cookies[who];
  const response = await fetch(`${base}${path}`, {
    method: options.method ?? (options.body !== undefined ? 'POST' : 'GET'),
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const set = response.headers.get('set-cookie');
  if (set) cookies[who] = set.split(';')[0];
  const text = await response.text();
  const payload = text ? JSON.parse(text) : null;
  if (!response.ok) throw new Error(`${response.status} ${path}: ${payload?.message ?? text}`);
  return payload as T;
}

let rpc = 0;
async function tool(token: string, name: string, args: Record<string, unknown> = {}): Promise<any> {
  const response = await api('rpc', '/mcp', { token, body: { jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } } });
  if (response.error) throw new Error(`refused: ${response.error.message}`);
  if (response.result?.isError) throw new Error(`refused: ${JSON.stringify(response.result.content)}`);
  return response.result.structuredContent;
}

const AUDIT = [
  '# Code audit',
  '',
  '- [ ] **F-01** SQL injection in `users.ts`',
  '- [ ] **F-02** secrets written to the log',
  '- [ ] **F-03** open redirect after login',
  '',
  '```',
  'F-99 an example in code',
  '```',
].join('\n');

let ada = '';
let richard = '';
let richardId = '';
let workspaceId = '';

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  resetRateLimits();
  const registered = await api('ada', '/api/auth/register', {
    body: { email: 'ada@assign.test', name: 'Ada', password: 'a perfectly fine password' },
  });
  workspaceId = registered.workspaces[0].id;
  ada = (await api('ada', '/api/tokens', { body: { name: 'ada', workspaceId } })).token;
  // Richard Miles is `richard@`, so `{@richard}` is his: Roe has to be spelt out.
  for (const [who, name, email] of [['richard', 'Richard Roe', 'roe'], ['miles', 'Richard Miles', 'richard']]) {
    const invite = await api('ada', `/api/workspaces/${workspaceId}/invites`, { body: { role: 'member' } });
    resetRateLimits();
    const session = await api(who, '/api/auth/register', { body: { email: `${email}@assign.test`, name, password: 'another fine password' } });
    await api(who, `/api/invites/${invite.code}/accept`, { body: {} });
    if (who === 'richard') {
      richardId = session.user.id;
      richard = (await api('richard', '/api/tokens', { body: { name: 'richard', workspaceId } })).token;
    }
  }
});

after(() => {
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});

describe('giving the findings of an audit away', () => {
  let page = '';

  it('writes a handle that names exactly one of two Richards', async () => {
    page = (await tool(ada, 'create_page', { title: 'Code audit', content: AUDIT })).id;
    const given = await tool(ada, 'assign_lines', { page, match: 'f-01', person: 'Richard Roe' });
    // `richard` is the other Richard's address, so this one is spelt out —
    // and the bold and the code span on the line are no obstacle to finding it.
    assert.deepEqual(given.lines, [{ line: 2, text: 'F-01 SQL injection in users.ts', people: [{ id: richardId, name: 'Richard Roe' }] }]);
    const body = (await tool(ada, 'get_page', { page })).content as string;
    assert.equal(body.split('\n')[2], '- [ ] **F-01** SQL injection in `users.ts` {@richardroe}');
  });

  it('gives lines by number, refusing what cannot be owned and saying which', async () => {
    const given = await tool(ada, 'assign_lines', { page, lines: [3, 4, 1, 7, 99], person: 'richardroe' });
    assert.deepEqual(given.lines.map((line: any) => line.line), [3, 4]);
    assert.deepEqual(given.not_ownable, [1, 7, 99], 'a blank line, a line of code and one past the end');
  });

  it('does not find a line by an example quoted in code', async () => {
    await assert.rejects(() => tool(ada, 'assign_lines', { page, match: 'F-99', person: 'Ada' }), /No line/);
  });

  it('replaces the owners with `person`, rather than adding a second', async () => {
    await tool(ada, 'assign_lines', { page, lines: [4], person: 'ada@assign.test' });
    const held = await tool(ada, 'assigned_lines', { page });
    assert.deepEqual(held.lines.map((line: any) => [line.line, line.people.map((one: any) => one.name)]), [
      [2, ['Richard Roe']], [3, ['Richard Roe']], [4, ['Ada']],
    ]);
  });

  it('gives a line to several people, and takes one of them off again', async () => {
    const added = await tool(ada, 'assign_lines', { page, lines: [4], add: ['Richard Miles'] });
    assert.deepEqual(added.lines[0].people.map((one: any) => one.name), ['Ada', 'Richard Miles'], 'added behind Ada, not instead of her');
    const body = (await tool(ada, 'get_page', { page })).content as string;
    // Miles is `richard@`, so his handle is the short one.
    assert.equal(body.split('\n')[4], '- [ ] **F-03** open redirect after login {@ada} {@richard}');

    const both = await tool(ada, 'assign_lines', { page, lines: [4], people: ['Richard Roe', 'Richard Miles'] });
    assert.deepEqual(both.lines[0].people.map((one: any) => one.name), ['Richard Roe', 'Richard Miles'], '`people` is exactly these two');

    const fewer = await tool(ada, 'assign_lines', { page, lines: [4], remove: ['richard'] });
    assert.deepEqual(fewer.lines[0].people.map((one: any) => one.name), ['Richard Roe']);

    await assert.rejects(() => tool(ada, 'assign_lines', { page, lines: [4], add: ['Nobody Atall'] }), /Nobody in this workspace matches/);
    await assert.rejects(() => tool(ada, 'assign_lines', { page, lines: [4] }), /Say who/);
    await tool(ada, 'assign_lines', { page, lines: [4], person: 'Ada' });
  });

  it('answers "what is mine" for the token owner, and leaves ticked lines out when asked', async () => {
    const body = (await tool(ada, 'get_page', { page })).content as string;
    await tool(ada, 'update_page', { page, content: body.replace('- [ ] **F-01**', '- [x] **F-01**') });
    const mine = await tool(richard, 'assigned_lines', {});
    assert.equal(mine.total, 2);
    assert.deepEqual(mine.lines.map((line: any) => line.done), [true, false]);
    assert.equal((await tool(richard, 'assigned_lines', { open_only: true })).total, 1);
  });

  it('takes lines back with an empty person', async () => {
    const taken = await tool(ada, 'assign_lines', { page, lines: [3], person: '' });
    assert.deepEqual(taken.lines[0].people, []);
    assert.equal((await tool(ada, 'assigned_lines', { page, person: 'richardroe' })).total, 1);
  });

  it('told Richard about each line he was newly given, and Ada about the ones her assistant gave her', async () => {
    const told = all<any>(`SELECT body FROM notifications WHERE user_id = ? AND kind = 'assigned' ORDER BY created_at, rowid`, richardId);
    // F-03 a second time: Ada took it from him, and `people` gave it back
    // alongside Miles — a line he did not hold a moment ago.
    assert.deepEqual(told.map((row) => row.body), [
      '– F-01 SQL injection in users.ts',
      '– F-02 secrets written to the log\n– F-03 open redirect after login',
      '– F-03 open redirect after login',
    ]);
    // Her name is on the write and her hands were not: it used to be taken for
    // "you did it yourself", and she heard about none of these. Twice, because
    // the line was taken off her in between.
    const hers = all<any>(`SELECT body FROM notifications WHERE user_id = (SELECT id FROM users WHERE email = 'ada@assign.test') AND kind = 'assigned'`);
    assert.deepEqual(hers.map((row) => row.body), ['– F-03 open redirect after login', '– F-03 open redirect after login']);
  });

  it('shows nothing of a page its token holder may not see', async () => {
    const hidden = (await tool(ada, 'create_page', { title: 'Ada only', content: '- mine {@richardroe}' })).id;
    assert.ok((await tool(richard, 'assigned_lines', {})).lines.some((line: any) => line.page.id === hidden), 'seen while it is open');
    run(`UPDATE pages SET access = 'private' WHERE id = ?`, hidden);
    assert.ok(!(await tool(richard, 'assigned_lines', {})).lines.some((line: any) => line.page.id === hidden));
    await assert.rejects(() => tool(richard, 'assign_lines', { page: hidden, lines: [0], person: 'Ada' }));
  });
});
