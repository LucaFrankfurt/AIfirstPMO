// The standard dashboard decided offline: the second setting on the kernel's
// queue, so what is checked here is what is the standard's own — the address,
// the shape, a removal being a decision too — and that the queue's promises
// hold for it as they do for the roadmap's rule.
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { installBrowser, settle } from './browser.ts';

installBrowser();

const standard = await import('../src/kernel/dashboard/standard.ts');
const { standards, decideStandard } = standard;

const WS = 'ws-standard';
let answers: (() => Response | Promise<Response>)[] = [];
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

describe('a standard dashboard decided offline', () => {
  it('waits, and is what this device shows meanwhile', async () => {
    const result = await decideStandard(WS, { tiles: ['kpis.health', 'tasks.mine'], options: { 'tasks.mine': { rows: 3 } } });
    assert.equal(result, 'waiting');
    const pending = standards.pending(WS);
    assert.deepEqual(pending?.tiles, ['kpis.health', 'tasks.mine']);
    assert.deepEqual(pending?.options, { 'tasks.mine': { rows: 3 } });
    assert.ok(Math.abs((pending?.decided_at ?? 0) - Date.now()) < 60_000);
  });

  it('goes with its moment as a PUT, and is remembered once taken', async () => {
    standards.queue(WS, { tiles: ['tasks.mine'], options: {} });
    const decidedAt = standards.pending(WS)!.decided_at;
    answers = [() => json(200, { tiles: ['tasks.mine'], options: {}, decided_at: decidedAt, decided_by: 'u1' })];
    await standards.flush();
    assert.equal(sent[0]?.method, 'PUT');
    assert.equal(sent[0]?.url.endsWith(`/api/workspaces/${WS}/dashboard-default`), true);
    assert.deepEqual(sent[0]?.body, { tiles: ['tasks.mine'], options: {}, decided_at: decidedAt });
    assert.equal(standards.pending(WS), undefined);
    assert.deepEqual(standards.remembered(WS)?.tiles, ['tasks.mine']);
  });

  it('can be no standard at all, which is a decision too', async () => {
    answers = [() => json(200, { tiles: null, options: {}, decided_at: Date.now(), decided_by: 'u1' })];
    assert.equal(await decideStandard(WS, { tiles: null, options: {} }), 'taken');
    assert.equal(sent[0]?.body && (sent[0].body as { tiles: unknown }).tiles, null);
    assert.equal(standards.remembered(WS)?.tiles, null);
  });

  it('stays queued while the connection, the session or the server is the problem', async () => {
    standards.queue(WS, { tiles: ['tasks.mine'], options: {} });
    answers = [() => json(401, { error: 'unauthorized', message: 'Authentication required' })];
    await standards.flush();
    answers = [() => json(503, { error: 'error', message: 'Service Unavailable' })];
    await standards.flush();
    assert.ok(standards.pending(WS), 'a decision was thrown away for a problem that was not about it');
  });

  it('says so when another admin decided later, and shows what stands', async () => {
    answers = [
      () => json(409, { error: 'dashboard_default_newer', message: 'A newer standard dashboard was set after this one was decided' }),
      () => json(200, { tiles: ['budgets.health'], options: {}, decided_at: Date.now(), decided_by: 'u2' }),
    ];
    assert.equal(await decideStandard(WS, { tiles: ['tasks.mine'], options: {} }), 'overruled');
    assert.equal(standards.pending(WS), undefined);
    assert.equal(standards.lastOutcome(WS)?.kind, 'overruled');
    assert.deepEqual(standards.remembered(WS)?.tiles, ['budgets.health']);
  });

  it('is dropped with its reason when it is refused for what it is', async () => {
    answers = [() => json(403, { error: 'forbidden', message: 'Admins only' })];
    assert.equal(await decideStandard(WS, { tiles: ['tasks.mine'], options: {} }), 'refused');
    const outcome = standards.lastOutcome(WS);
    assert.equal(outcome?.kind, 'refused');
    standards.forgetOutcome(WS);
    assert.equal(standards.lastOutcome(WS), undefined);
  });

  // A decision queued while the one before it was still on its way used to be
  // lost: the pass cleared the key after sending, whatever it held by then.
  it('takes a decision made while the one before was on its way, in the same go', async () => {
    let release!: () => void;
    const gate = new Promise<void>((done) => { release = done; });
    answers = [
      async () => { await gate; return json(200, { tiles: ['tasks.mine'], options: {}, decided_at: 1, decided_by: 'u1' }); },
      () => json(200, { tiles: ['kpis.health'], options: {}, decided_at: 2, decided_by: 'u1' }),
    ];
    const first = decideStandard(WS, { tiles: ['tasks.mine'], options: {} });
    await settle(10);
    const second = decideStandard(WS, { tiles: ['kpis.health'], options: {} });
    release();
    assert.equal(await second, 'taken', 'the later decision was left waiting for the next sync');
    await first;
    assert.equal(sent.length, 2);
    assert.deepEqual((sent[1]?.body as { tiles: string[] }).tiles, ['kpis.health']);
    assert.equal(standards.pending(WS), undefined);
    assert.deepEqual(standards.remembered(WS)?.tiles, ['kpis.health']);
  });

  it('keeps two decisions in one millisecond in their order', () => {
    const one = standards.queue(WS, { tiles: ['tasks.mine'], options: {} });
    const two = standards.queue(WS, { tiles: ['kpis.health'], options: {} });
    assert.ok(two.decided_at > one.decided_at);
  });

  it('reads a corrupt entry as nothing remembered, and a stored one through the readers', () => {
    localStorage.setItem(`kolibri.dashboard.default.${WS}`, '{"tiles":"all of them"}');
    assert.equal(standards.remembered(WS), undefined);
    localStorage.setItem(`kolibri.dashboard.default.${WS}`, JSON.stringify({ tiles: ['tasks.mine', 'tasks.mine', 7], options: { 'tasks.mine': { rows: 99 } } }));
    assert.deepEqual(standards.remembered(WS)?.tiles, ['tasks.mine']);
    assert.deepEqual(standards.remembered(WS)?.options, {});
  });
});
