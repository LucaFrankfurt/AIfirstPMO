// The roadmap rule decided offline: kept with its moment, sent with the next
// good sync, and dropped only on an answer about the decision itself.
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { installBrowser } from './browser.ts';

installBrowser();

const queue = await import('../src/modules/products/rule-queue.ts');

const WS = 'ws-rule';
let answers: (() => Response)[] = [];
let sent: { method: string; url: string; body: unknown }[] = [];
Object.defineProperty(globalThis, 'fetch', {
  configurable: true,
  writable: true,
  value: async (url: string, init?: RequestInit) => {
    sent.push({ method: init?.method ?? 'GET', url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const next = answers.shift();
    if (!next) throw new TypeError('Failed to fetch');
    return next();
  },
});
const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  localStorage.clear();
  answers = [];
  sent = [];
});

describe('a rule decided offline', () => {
  it('is kept with the moment it was decided, and shown as waiting', () => {
    const pending = queue.queueRule(WS, 90);
    assert.equal(queue.pendingRule(WS)?.hide_available_after_days, 90);
    assert.ok(Math.abs(pending.decided_at - Date.now()) < 60_000);
  });

  it('stays queued while the connection, the session or the server is the problem', async () => {
    queue.queueRule(WS, 90);
    await queue.flushRules();                                   // no answer at all
    assert.ok(queue.pendingRule(WS), 'thrown away for being offline');
    answers = [() => json(401, { error: 'unauthorized', message: 'Authentication required' })];
    await queue.flushRules();
    assert.ok(queue.pendingRule(WS), 'thrown away for a session that had lapsed');
    answers = [() => json(503, { error: 'error', message: 'Service Unavailable' })];
    await queue.flushRules();
    assert.ok(queue.pendingRule(WS), 'thrown away for a server that was down');
  });

  it('goes with its moment, and is remembered as the rule once taken', async () => {
    const pending = queue.queueRule(WS, 60);
    answers = [() => json(200, { hide_available_after_days: 60, decided_at: pending.decided_at, decided_by: 'u1', hidden_now: 2 })];
    await queue.flushRules();
    assert.equal(sent[0]?.method, 'PATCH');
    assert.deepEqual(sent[0]?.body, { hide_available_after_days: 60, decided_at: pending.decided_at });
    assert.equal(queue.pendingRule(WS), undefined);
    assert.equal(queue.rememberedRule(WS)?.hide_available_after_days, 60);
    assert.equal(queue.lastOutcome(WS), undefined);
  });

  it('says so when somebody decided later, and shows what stands', async () => {
    queue.queueRule(WS, 30);
    answers = [
      () => json(409, { error: 'roadmap_rule_newer', message: 'A newer roadmap rule was set after this one was decided' }),
      () => json(200, { hide_available_after_days: 180, decided_at: Date.now(), decided_by: 'u2' }),
    ];
    await queue.flushRules();
    assert.equal(queue.pendingRule(WS), undefined);
    assert.equal(queue.lastOutcome(WS)?.kind, 'overruled');
    assert.equal(queue.rememberedRule(WS)?.hide_available_after_days, 180);
  });

  it('is dropped with its reason when it is refused for what it is', async () => {
    queue.queueRule(WS, 30);
    answers = [() => json(403, { error: 'forbidden', message: 'Not allowed' })];
    await queue.flushRules();
    assert.equal(queue.pendingRule(WS), undefined);
    const outcome = queue.lastOutcome(WS);
    assert.equal(outcome?.kind, 'refused');
    queue.forgetOutcome(WS);
    assert.equal(queue.lastOutcome(WS), undefined);
  });

  it('is overtaken by a later decision that got through', async () => {
    const older = queue.queueRule(WS, 30);
    answers = [() => json(200, { hide_available_after_days: 90, decided_at: older.decided_at + 1000, decided_by: 'u1', hidden_now: 0 })];
    await queue.sendRule(WS, { hide_available_after_days: 90, decided_at: older.decided_at + 1000 });
    assert.equal(queue.pendingRule(WS), undefined, 'the older decision would only be refused as older');
  });

  it('does not take a corrupt entry for a rule', () => {
    localStorage.setItem(`kolibri.roadmapRule.${WS}`, '{"hide_available_after_days":"lots"}');
    assert.equal(queue.rememberedRule(WS), undefined);
  });
});
