/**
 * Paging a pull.
 *
 * The client used to infer "there is more" from a page being exactly full.
 * That is right until a workspace has exactly one page of changes, and being
 * wrong there means a client stops syncing and never says so — which is why
 * this is worth the two thousand rows it takes to reproduce.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-pages-${process.pid}`;

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { PullResponse } from '@kolibri/shared';

const { server } = await import('../src/index.ts');
const { get, run, nextSeq, limitOf } = await import('../src/kernel/platform/db/index.ts');
const { backfillTaskStamps } = await import('../src/modules/work/stamps.ts');

const PAGE_SIZE = 2000;
let base = '';
let cookie = '';
let workspaceId = '';
let projectId = '';
let stateId = '';

async function api<T = any>(path: string, body?: unknown, method?: string): Promise<T> {
  const response = await fetch(`${base}${path}`, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = response.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const text = await response.text();
  if (!response.ok) throw new Error(`${response.status} ${path}: ${text}`);
  return text ? JSON.parse(text) : (null as T);
}

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const session = await api('/api/auth/register', { email: 'ada@example.com', name: 'Ada', password: 'correct horse battery' });
  workspaceId = session.workspaces[0].id;
  const project = await api(`/api/workspaces/${workspaceId}/projects`, { name: 'Bulk', key: 'BLK' });
  projectId = project.id;
  stateId = (await api(`/api/workspaces/${workspaceId}/states?project_id=${projectId}`))[0].id;
});

after(() => {
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});

/** Straight into the table: two thousand HTTP round trips would test the wrong thing. */
function fillTasks(count: number): void {
  const now = Date.now();
  for (let index = 0; index < count; index++) {
    run(
      `INSERT INTO tasks (id, workspace_id, project_id, identifier, number, title, state_id, priority,
                          created_by, sort_order, created_at, updated_at, seq, clocks)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'none', NULL, 'V', ?, ?, ?, '{}')`,
      `bulk-${index}`, workspaceId, projectId, `BLK-${1000 + index}`, 1000 + index,
      `Bulk task ${index}`, stateId, now, now, nextSeq(),
    );
  }
}

describe('pulling more than fits in one page', () => {
  it('says so rather than leaving the client to guess', async () => {
    const quiet = await api<PullResponse>(`/api/sync/pull?workspace=${workspaceId}&since=0`);
    assert.equal(quiet.hasMore, false, 'a small workspace arrives in one page');

    fillTasks(PAGE_SIZE + 25);

    const first = await api<PullResponse>(`/api/sync/pull?workspace=${workspaceId}&since=0`);
    assert.equal(first.hasMore, true, 'the server truncated and admits it');
    assert.equal(first.changes.task?.length, PAGE_SIZE, 'exactly a page of the entity that overflowed');

    // Following the cursor drains the rest, and the last page says it is last.
    let cursor = first.cursor;
    let pages = 1;
    let seen = first.changes.task?.length ?? 0;
    let response = first;
    while (response.hasMore) {
      response = await api<PullResponse>(`/api/sync/pull?workspace=${workspaceId}&since=${cursor}`);
      assert.ok(response.cursor > cursor, 'every page moves the cursor forward');
      cursor = response.cursor;
      seen += response.changes.task?.length ?? 0;
      pages++;
      assert.ok(pages < 10, 'and the loop terminates');
    }
    assert.equal(seen, PAGE_SIZE + 25, 'every row arrived exactly once');
  });

  it('does not claim more when a page is exactly full', async () => {
    // The case the old heuristic got wrong: a page that is full to the row and
    // has nothing behind it. The client would have asked again forever, or —
    // worse, depending on the guard — stopped early.
    const drained = await api<PullResponse>(`/api/sync/pull?workspace=${workspaceId}&since=0`);
    let cursor = drained.cursor;
    let response = drained;
    while (response.hasMore) {
      response = await api<PullResponse>(`/api/sync/pull?workspace=${workspaceId}&since=${cursor}`);
      cursor = response.cursor;
    }

    const nothingNew = await api<PullResponse>(`/api/sync/pull?workspace=${workspaceId}&since=${cursor}`);
    assert.equal(nothingNew.hasMore, false);
    assert.equal(nothingNew.changes.task, undefined, 'and nothing is sent twice');
  });
});

describe('tasks that were written in one go, under one seq', () => {
  /** Everything a device is sent from `since` on, the way the app asks for it. */
  const drain = async (since: number) => {
    const ids: string[] = [];
    let cursor = since;
    let more = true;
    let pages = 0;
    while (more) {
      const page = await api<PullResponse>(`/api/sync/pull?workspace=${workspaceId}&since=${cursor}`);
      ids.push(...(page.changes.task ?? []).map((row) => String(row.id)));
      more = !!page.hasMore && page.cursor > cursor;
      cursor = page.cursor;
      assert.ok(++pages < 10, 'and the loop terminates');
    }
    return { ids, cursor };
  };
  const all = Array.from({ length: PAGE_SIZE + 25 }, (_, index) => `bulk-${index}`).sort();
  const bulk = (ids: string[]) => ids.filter((id) => id.startsWith('bulk-')).sort();

  it('arrive whole where a page would have ended between two of them', async () => {
    run(`UPDATE tasks SET seq = ? WHERE id IN (SELECT id FROM tasks WHERE id LIKE 'bulk-%' ORDER BY seq LIMIT 50 OFFSET ?)`, nextSeq(), PAGE_SIZE - 30);
    assert.deepEqual(bulk((await drain(0)).ids), all);
  });

  it('arrive whole where they are more than a page', async () => {
    run(`UPDATE tasks SET seq = ? WHERE id LIKE 'bulk-%'`, nextSeq());
    assert.deepEqual(bulk((await drain(0)).ids), all);
  });

  it('are sent again, each under its own, to a device that was left with some of them', async () => {
    const { cursor } = await drain(0);
    // As a start left them that had dated every task and given all of them one seq.
    run(`UPDATE tasks SET state_since = created_at, touched_at = created_at`);
    assert.equal(backfillTaskStamps(), 0, 'nothing is left to date');
    const shared = () => get<{ n: number }>(`SELECT count(*) - count(DISTINCT seq) AS n FROM tasks`)!.n;
    assert.equal(shared(), 0);
    const again = await drain(cursor);
    assert.deepEqual(bulk(again.ids), all);
    // Once: the next start has nothing to repair and sends nobody anything.
    backfillTaskStamps();
    assert.deepEqual((await drain(again.cursor)).ids, []);
  });

  it('get their dates and a seq of their own in one start', async () => {
    const { cursor } = await drain(0);
    run(`UPDATE tasks SET state_since = NULL, touched_at = NULL`);
    assert.ok(backfillTaskStamps() >= all.length);
    assert.equal(get<{ n: number }>(`SELECT count(*) - count(DISTINCT seq) AS n FROM tasks`)!.n, 0);
    assert.deepEqual(bulk((await drain(cursor)).ids), all);
  });
});

describe('a list limit', () => {
  it('is clamped to 1..cap, never passed to SQLite as LIMIT -1', async () => {
    assert.deepEqual(['-1', '0', 'x', '2.9', '1e9'].map((raw) => limitOf(raw, 50, 200)), [1, 50, 50, 2, 200]);

    // The rows filled above outnumber every cap below.
    const rest = (limit: string) => api<unknown[]>(`/api/workspaces/${workspaceId}/tasks?limit=${limit}`);
    assert.equal((await rest('-1')).length, 1);
    assert.equal((await rest('5000')).length, 1000);

    const { token } = await api('/api/tokens', { name: 'mcp', workspaceId });
    const listTasks = async (limit: number) => {
      const response = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_tasks', arguments: { project: 'BLK', limit } } }),
      });
      return ((await response.json()) as any).result.structuredContent.result as unknown[];
    };
    assert.equal((await listTasks(-1)).length, 1);
    assert.equal((await listTasks(5000)).length, 200);
  });
});

describe('paging the audit log', () => {
  it('reaches every entry, however many share a millisecond or sit in a private project', async () => {
    const at = Date.now() - 60_000;
    for (let index = 0; index < 6; index++) {
      run(
        `INSERT INTO activities (id, workspace_id, verb, created_at, updated_at, seq, clocks)
         VALUES (?, ?, 'updated', ?, ?, ?, '{}')`,
        `same-ms-${index}`, workspaceId, at, at, nextSeq(),
      );
    }
    // A whole page of entries the admin may not see must not end the paging.
    const hidden = await api(`/api/workspaces/${workspaceId}/projects`, { name: 'Hidden', key: 'HID', visibility: 'private' });
    run(`UPDATE project_members SET deleted_at = ? WHERE project_id = ?`, Date.now(), hidden.id);
    for (let index = 0; index < 3; index++) {
      run(
        `INSERT INTO activities (id, workspace_id, project_id, verb, created_at, updated_at, seq, clocks)
         VALUES (?, ?, ?, 'updated', ?, ?, ?, '{}')`,
        `hidden-${index}`, workspaceId, hidden.id, at + 10, at + 10, nextSeq(),
      );
    }

    const everything = (await api(`/api/workspaces/${workspaceId}/audit?limit=500`)).entries.map((row: any) => row.id);
    assert.ok(everything.length >= 6 && everything.length < 500);
    assert.ok(!everything.some((id: string) => id.startsWith('hidden-')), 'the private project stays out');

    const seen: string[] = [];
    let query = '';
    for (let pages = 0; pages < 100; pages++) {
      const page = await api(`/api/workspaces/${workspaceId}/audit?limit=2${query}`);
      seen.push(...page.entries.map((row: any) => row.id));
      if (!page.entries.length || page.oldest == null) break;
      query = `&before=${page.oldest}&before_id=${page.oldest_id}`;
    }
    assert.deepEqual(seen, everything, 'every entry once, in the same order');
  });
});
