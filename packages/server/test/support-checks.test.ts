/**
 * A widget's test questions: how a line is read, when an answer is what it
 * wanted, and the route that asks one — with a model that says what it is told.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-support-checks-${process.pid}`;
process.env.ANTHROPIC_API_KEY = 'test-key';

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';

const { server } = await import('../src/index.ts');
const { all, get } = await import('../src/kernel/platform/db/index.ts');
const { resetRateLimits } = await import('../src/kernel/identity/ratelimit.ts');
const { AiError, provideModel } = await import('../src/modules/ai-review/model.ts');
const { TEST_QUESTIONS_MAX, TEST_QUESTION_CHARS, cleanTestQuestions, missOf, testOf } = await import('@kolibri/shared');

let base = '';
let cookie = '';
let workspaceId = '';
let projectId = '';
let widget: any;

const asked: string[] = [];
let reply: () => string = () => '';
provideModel('anthropic', () => ({
  model: 'fake',
  ask: async (request) => {
    asked.push(request.user);
    return reply();
  },
}));

async function call(path: string, body?: unknown, { method, token }: { method?: string; token?: string } = {}): Promise<{ status: number; body: any }> {
  const response = await fetch(`${base}${path}`, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token ? { authorization: `Bearer ${token}` } : cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = response.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function ok(path: string, body?: unknown, method?: string): Promise<any> {
  const answer = await call(path, body, { method });
  if (answer.status >= 400) throw new Error(`${answer.status} ${path}: ${JSON.stringify(answer.body)}`);
  return answer.body;
}

const says = (more: Record<string, unknown> = {}) => () =>
  JSON.stringify({ answer: 'The Team plan is **49 €** a month.', sources: ['Prices'], handover: false, person: false, suggestions: [], repeated: false, ...more });
const check = (line: string) => call(`/api/widgets/${widget.id}/check`, { line });

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const session = await ok('/api/auth/register', { email: 'ada@example.com', name: 'Ada', password: 'correct horse battery' });
  workspaceId = session.workspaces[0].id;
  projectId = (await ok(`/api/workspaces/${workspaceId}/projects`, { name: 'Support', key: 'SUP' })).id;
  await ok(`/api/workspaces/${workspaceId}`, { features: { support: true, ai: true } }, 'PATCH');
  const prices = await ok(`/api/workspaces/${workspaceId}/pages`, { title: 'Prices', content: 'The Team plan costs 49 EUR.', public_knowledge: true });
  widget = await ok(`/api/workspaces/${workspaceId}/widgets`, {
    project_id: projectId, name: 'Shop', identity: 'anonymous', origins: ['example.com'], assistant: 'answer', knowledge: [prices.id],
  });
});
beforeEach(() => {
  resetRateLimits();
  reply = says();
});
after(() => {
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});

describe('a test question', () => {
  it('is a question, and what is wanted of its answer after the last =', () => {
    assert.deepEqual(testOf('How much is the Team plan? = 49'), { question: 'How much is the Team plan?', wanted: '49' });
    assert.deepEqual(testOf('Is there parking? = ?'), { question: 'Is there parking?', wanted: '?' });
    assert.deepEqual(testOf('How do I cancel?'), { question: 'How do I cancel?', wanted: '' });
    assert.deepEqual(testOf('How much?=49'), { question: 'How much?', wanted: '49' });
    assert.deepEqual(testOf('How do I cancel? ='), { question: 'How do I cancel?', wanted: '' });
    assert.deepEqual(testOf('Where is x = y set? = /settings?tab=xy'), { question: 'Where is x = y set?', wanted: '/settings?tab=xy' });
    assert.deepEqual(testOf('What is /plans?tab=team for?'), { question: 'What is /plans?tab=team for?', wanted: '' });
  });

  it('is kept once a line, whole or not at all', () => {
    assert.deepEqual(cleanTestQuestions(' How  much? = 49 \n\nHow much? = 49\nHow much? = month\n= 49\nHi?'), ['How much? = 49', 'How much? = month', 'Hi?']);
    assert.deepEqual(cleanTestQuestions(['Hi?', 7, null, `${'x'.repeat(TEST_QUESTION_CHARS)}? = 1`]), ['Hi?']);
    assert.equal(cleanTestQuestions(Array.from({ length: 80 }, (_, at) => `Question ${at}?`)).length, TEST_QUESTIONS_MAX);
    assert.deepEqual(cleanTestQuestions({}), []);
  });

  it('is judged by what it wants', () => {
    const said = { answer: 'Under **Settings** → [Billing](app:/billing) it says 49\u00a0€.', sources: ['Prices'], handover: false };
    assert.equal(missOf('49 €', said), null, 'whichever space stands before the €');
    assert.equal(missOf('settings → billing', said), null, 'as it is read: no bold, a link by its words, any case');
    assert.equal(missOf('59', said), 'missing');
    for (const price of ['149 €', '490 €', '1.249 €']) assert.equal(missOf('49', { ...said, answer: `It is ${price}.` }), 'missing', price);
    for (const price of ['49', '€49.', '49,00 €', '149 € or 49 €']) assert.equal(missOf('49', { ...said, answer: price }), null, price);
    assert.equal(missOf('(plan) + 1?', { ...said, answer: 'The (PLAN) + 1? Yes.' }), null, 'words, not a pattern');
    assert.equal(missOf('', said), null);
    assert.equal(missOf('', { ...said, sources: [] }), 'unsourced');
    assert.equal(missOf('?', said), 'answered');
    const passed = { answer: 'Nothing here says what 49 is for. A person will reply.', sources: [], handover: true, why: 'unsure' as const };
    assert.equal(missOf('?', passed), null);
    assert.equal(missOf('49', passed), 'handover', 'naming it is not answering it');
    assert.equal(missOf('', passed), 'handover');
    assert.equal(missOf('?', { ...passed, why: 'failed' }), 'failed', 'a reply nobody could read is no hand-over that was wanted');
  });
});

describe('asking them', () => {
  const lines = ['How much is the Team plan? = 49', 'Is there parking? = ?', 'How do I cancel?'];

  it('keeps what the widget is given, cleaned, and shows it to no visitor', async () => {
    const saved = await ok(`/api/widgets/${widget.id}`, { test_questions: [...lines, ' ', lines[0]] }, 'PATCH');
    assert.deepEqual(saved.test_questions, lines);
    const seen = await (await fetch(`${base}/w/${widget.id}/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"Grace"}' })).text();
    assert.match(seen, /session/);
    assert.doesNotMatch(seen, /parking/);
  });

  it('answers with whether it holds and what came, writes nothing and counts it as a try', async () => {
    const before = all(`SELECT id FROM conversations`).length;
    assert.deepEqual((await check(lines[0])).body, { ok: true, why: null, answer: 'The Team plan is **49 €** a month.', sources: ['Prices'], handover: false });
    assert.match(asked.at(-1)!, /"text":"How much is the Team plan\?"/, 'the model is not told what is wanted');
    assert.deepEqual((await check(lines[1])).body, { ok: false, why: 'answered', answer: 'The Team plan is **49 €** a month.', sources: ['Prices'], handover: false });
    reply = says({ answer: 'The pages do not say. A person will reply here.', sources: [], handover: true });
    assert.equal((await check(lines[1])).body.ok, true);
    assert.deepEqual((await check(lines[2])).body, { ok: false, why: 'handover', answer: 'The pages do not say. A person will reply here.', sources: [], handover: true });
    reply = () => 'no JSON';
    assert.equal((await check(lines[1])).body.why, 'failed');
    assert.equal(all(`SELECT id FROM conversations`).length, before);
    assert.equal(get(`SELECT 1 FROM assistant_calls WHERE widget_id = ?`, widget.id), undefined, 'nor is it one of the day\'s answers');
  });

  it('asks only what is saved, for an admin who may write', async () => {
    const count = asked.length;
    assert.equal((await check('How much is the Shop plan?')).status, 404);
    assert.equal((await check(undefined as unknown as string)).status, 404);
    const { token } = await ok('/api/tokens', { name: 'reader', workspaceId, scopes: ['read'] });
    assert.equal((await call(`/api/widgets/${widget.id}/check`, { line: lines[0] }, { token })).status, 403);
    assert.equal(asked.length, count);
    reply = () => { throw new AiError('The model is busy', false); };
    const failed = await check(lines[0]);
    assert.deepEqual([failed.status, failed.body.error], [502, 'ai_failed']);
  });

  it('has room for the longest list twice, and not for a third time', async () => {
    const codes: number[] = [];
    for (let at = 0; at <= 2 * TEST_QUESTIONS_MAX; at += 1) codes.push((await check(lines[0])).status);
    assert.deepEqual([codes.filter((code) => code === 200).length, codes.at(-1)], [2 * TEST_QUESTIONS_MAX, 429]);
  });

  it('is set and read over MCP, and refused there where the form would drop a line', async () => {
    const { token } = await ok('/api/tokens', { name: 'mcp', workspaceId });
    const tool = async (name: string, args: Record<string, unknown> = {}) => {
      const { body } = await call('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { token });
      if (body.error || body.result?.isError) throw new Error(JSON.stringify(body.error ?? body.result.content));
      return body.result.structuredContent;
    };
    await tool('update_widget', { widget: 'Shop', test_questions: ['Do you ship? = Europe'] });
    assert.deepEqual((await tool('list_widgets')).widgets[0].test_questions, ['Do you ship? = Europe']);
    await assert.rejects(tool('update_widget', { widget: 'Shop', test_questions: ['Twice?', 'Twice?'] }), /none twice/);
  });
});
