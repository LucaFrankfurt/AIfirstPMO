/**
 * Emptying the trash.
 *
 * The interesting part is not the deleting — it is that a delete in this app is
 * a *tombstone*, and dropping the row would leave every device that has one
 * showing the thing in its own trash with a button offering to put it back. So
 * a purge leaves a marker behind, and these tests are mostly about the marker:
 * that it exists, that it syncs, and that it names what went.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-trash-${process.pid}`;

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import { Clock } from '@kolibri/shared';

const { server } = await import('../src/index.ts');
const { emptyTrash, purgeable } = await import('../src/modules/trash/trash.ts');
const { all, get } = await import('../src/kernel/platform/db/index.ts');

let base = '';
let cookie = '';
let workspaceId = '';
let projectId = '';

async function ok(path: string, body?: unknown, method?: string): Promise<any> {
  const response = await fetch(`${base}${path}`, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = response.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const text = await response.text();
  if (response.status >= 400) throw new Error(`${response.status} ${path}: ${text}`);
  return text ? JSON.parse(text) : null;
}

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const session = await ok('/api/auth/register', { email: 'ada@example.com', name: 'Ada', password: 'correct horse battery' });
  workspaceId = session.workspaces[0].id;
  projectId = (await ok(`/api/workspaces/${workspaceId}/projects`, { name: 'Bin', key: 'BIN' })).id;
});

after(() => {
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});

const makeTask = (title: string) => ok(`/api/workspaces/${workspaceId}/tasks`, { project_id: projectId, title });

describe('what is waiting in the trash', () => {
  it('counts the tombstones and nothing else', async () => {
    const kept = await makeTask('Still wanted');
    const gone = await makeTask('Deleted on purpose');
    await ok(`/api/tasks/${gone.id}`, undefined, 'DELETE');

    const counts = purgeable(workspaceId, Date.now());
    assert.equal(counts.total, 1, 'the live task is not in the trash');
    assert.equal(counts.entries.find((entry) => entry.entity === 'task')?.count, 1);
    assert.ok(get(`SELECT id FROM tasks WHERE id = ?`, kept.id), 'and it is still there');
  });

  it('leaves out anything younger than the window somebody asked about', async () => {
    // Everything deleted in this test file was deleted seconds ago, so a
    // thirty-day policy takes none of it — which is the whole point of one.
    const counts = purgeable(workspaceId, Date.now() - 30 * 86_400_000);
    assert.equal(counts.total, 0);
  });
});

describe('emptying it', () => {
  it('removes the row and leaves a marker naming what went', async () => {
    const doomed = await makeTask('Not long for this world');
    await ok(`/api/tasks/${doomed.id}`, undefined, 'DELETE');

    const done = emptyTrash(workspaceId, 'manual', Date.now());
    assert.ok(done.purged >= 1);
    assert.equal(get(`SELECT id FROM tasks WHERE id = ?`, doomed.id), undefined, 'the row is gone, not just marked');

    const marker = get<any>(`SELECT * FROM purges WHERE row_id = ?`, doomed.id);
    assert.ok(marker, 'and something remembers that it went');
    assert.equal(marker.entity, 'task');
    assert.equal(marker.reason, 'manual');
    assert.ok(Number(marker.seq) > 0, 'with a seq, so it reaches every device on the next pull');
  });

  it('sends the marker down the sync, which is how another device forgets it too', async () => {
    const doomed = await makeTask('Seen on two devices');
    await ok(`/api/tasks/${doomed.id}`, undefined, 'DELETE');
    // A device that has pulled everything so far, and is about to hear the news.
    const before = (await ok(`/api/sync/pull?workspace=${workspaceId}&since=0`)).cursor;

    emptyTrash(workspaceId, 'manual', Date.now());

    const after = await ok(`/api/sync/pull?workspace=${workspaceId}&since=${before}`);
    const purges = after.changes.purge ?? [];
    assert.ok(purges.some((purge: any) => purge.row_id === doomed.id && purge.entity === 'task'));
    assert.equal(
      (after.changes.task ?? []).some((task: any) => task.id === doomed.id), false,
      'and the task itself does not come down again — there is nothing left to send',
    );
  });

  it('takes the search index with it', async () => {
    const doomed = await makeTask('Findable until it is not');
    await ok(`/api/tasks/${doomed.id}`, undefined, 'DELETE');
    emptyTrash(workspaceId, 'manual', Date.now());
    assert.equal(all(`SELECT rowid FROM search_index WHERE ref_id = ?`, doomed.id).length, 0);
  });

  it('takes the audit entry that quoted it, because a button that says gone has to mean it', async () => {
    const doomed = await makeTask('Named in the log');
    await ok(`/api/tasks/${doomed.id}`, undefined, 'DELETE');
    assert.ok(
      all(`SELECT id FROM activities WHERE task_id = ?`, doomed.id).length > 0,
      'the deletion was recorded, as it should be',
    );

    emptyTrash(workspaceId, 'manual', Date.now());
    assert.equal(
      all(`SELECT id FROM activities WHERE task_id = ?`, doomed.id).length, 0,
      'and once the task is destroyed, the log is the last copy of its title',
    );
  });

  it('is refused to somebody who is not an admin here', async () => {
    const mine = cookie;
    const other = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'grace@example.com', name: 'Grace', password: 'correct horse battery' }),
    });
    const theirCookie = other.headers.get('set-cookie')!.split(';')[0];

    const refused = await fetch(`${base}/api/workspaces/${workspaceId}/trash/empty`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: theirCookie },
      body: '{}',
    });
    assert.ok(refused.status === 403 || refused.status === 404, `expected a refusal, got ${refused.status}`);
    cookie = mine;
  });
});

describe('what hangs off it', () => {
  const live = (table: string, id: string) => !!get(`SELECT id FROM ${table} WHERE id = ? AND deleted_at IS NULL`, id);
  const parts = async (title: string) => {
    const task = await makeTask(title);
    const other = await makeTask(`${title}, related`);
    const comment = await ok(`/api/workspaces/${workspaceId}/comments`, { task_id: task.id, body: 'A remark' });
    const relation = await ok(`/api/workspaces/${workspaceId}/relations`, { task_id: task.id, related_task_id: other.id, kind: 'blocks' });
    const child = await ok(`/api/workspaces/${workspaceId}/tasks`, { project_id: projectId, title: `${title}, sub`, parent_id: task.id });
    return { task, other, comment, relation, child };
  };

  it('takes a task’s comments, relations and sub-tasks into the trash with it, and out of it', async () => {
    const { task, other, comment, relation, child } = await parts('Has parts');
    await ok(`/api/tasks/${task.id}`, undefined, 'DELETE');
    assert.deepEqual([live('comments', comment.id), live('task_relations', relation.id), live('tasks', child.id)], [false, false, false]);
    assert.ok(live('tasks', other.id), 'the task at the other end of the relation is not part of this one');

    // The way the trash screen restores: an outbox write.
    // A step ahead, so that what was changed a moment ago by hand is never the later of the two.
    const clock = new Clock('trash-parts', () => Date.now() + 20);
    await ok('/api/sync/push', {
      workspaceId, clientId: 'trash-parts',
      mutations: [{ id: crypto.randomUUID(), entity: 'task', entityId: task.id, op: 'upsert', patch: { deleted_at: null }, hlc: clock.now() }],
    });
    assert.deepEqual([live('comments', comment.id), live('task_relations', relation.id), live('tasks', child.id)], [true, true, true]);
  });

  describe('several at once, and one of them part of another', () => {
    const real = Date.now;
    /** No two writes in the same millisecond: what one deletion takes is told by its date, and a fast machine hides a wrong one. */
    before(() => { let ticks = 0; Date.now = () => real() + (ticks += 1); });
    after(() => { Date.now = real; });
    // By the real one: the time above runs ahead of the server's, which would stay there for the tests after these.
    const clock = new Clock('trash-several', () => real() + 20);
    const push = (ids: string[], change: Record<string, unknown>) => ok('/api/sync/push', {
      workspaceId, clientId: 'trash-several',
      mutations: ids.map((entityId) => ({ id: crypto.randomUUID(), entity: 'task', entityId, hlc: clock.now(), ...change })),
    });
    const remove = (ids: string[]) => push(ids, { op: 'delete', patch: {} });
    const restore = (ids: string[]) => push(ids, { op: 'upsert', patch: { deleted_at: null } });
    const remark = async (task_id: string) => (await ok(`/api/workspaces/${workspaceId}/comments`, { task_id, body: 'A remark' })).id;
    const link = async (task_id: string, related_task_id: string) => (await ok(`/api/workspaces/${workspaceId}/relations`, { task_id, related_task_id, kind: 'blocks' })).id;

    it('brings back what was said on a sub-task that was deleted beside its own task', async () => {
      const { task, child } = await parts('Both ticked');
      const said = await remark(child.id);
      await remove([task.id, child.id]);
      const went = (table: string, id: string) => get<any>(`SELECT deleted_at FROM ${table} WHERE id = ?`, id)!.deleted_at;
      assert.deepEqual([went('tasks', child.id), went('comments', said)], [went('tasks', task.id), went('tasks', task.id)], 'one deletion, one date');
      await restore([child.id, task.id]);
      assert.deepEqual([live('tasks', task.id), live('tasks', child.id), live('comments', said)], [true, true, true]);
    });

    it('brings back what connects two sub-tasks, and two tasks of a project', async () => {
      const task = await makeTask('Two parts');
      const [one, two] = await Promise.all(['one', 'two'].map((title) => ok(`/api/workspaces/${workspaceId}/tasks`, { project_id: projectId, title, parent_id: task.id })));
      const between = await link(one.id, two.id);
      await remove([task.id]);
      assert.equal(live('task_relations', between), false);
      await restore([task.id]);
      assert.deepEqual([live('tasks', one.id), live('tasks', two.id), live('task_relations', between)], [true, true, true]);
      // Each by itself as well, whichever is first: a device puts back row by row.
      for (const order of [[one.id, two.id, task.id], [two.id, one.id, task.id]]) {
        await remove([task.id, one.id, two.id]);
        await restore(order);
        assert.ok(live('task_relations', between));
      }
      // Two that were ticked and have nothing above them go one after the other, and come back the other way round.
      const [left, right] = [await makeTask('left'), await makeTask('right')];
      const beside = await link(left.id, right.id);
      await remove([left.id, right.id]);
      await restore([right.id, left.id]);
      assert.ok(live('task_relations', beside));

      const project = await ok(`/api/workspaces/${workspaceId}/projects`, { name: 'Whole', key: 'WHL' });
      const [first, second] = await Promise.all(['first', 'second'].map((title) => ok(`/api/workspaces/${workspaceId}/tasks`, { project_id: project.id, title })));
      const across = await link(first.id, second.id);
      await ok(`/api/projects/${project.id}`, undefined, 'DELETE');
      await ok('/api/sync/push', {
        workspaceId, clientId: 'trash-several',
        mutations: [{ id: crypto.randomUUID(), entity: 'project', entityId: project.id, op: 'upsert', patch: { deleted_at: null }, hlc: clock.now() }],
      });
      assert.deepEqual([live('tasks', first.id), live('tasks', second.id), live('task_relations', across)], [true, true, true]);
    });
  });

  it('leaves nothing of a purged task live', async () => {
    const { task, comment, relation, child } = await parts('Purged with parts');
    await ok(`/api/tasks/${task.id}`, undefined, 'DELETE');
    emptyTrash(workspaceId, 'manual', Date.now());
    for (const [table, id] of [['tasks', task.id], ['comments', comment.id], ['task_relations', relation.id], ['tasks', child.id]]) {
      assert.equal(get(`SELECT id FROM ${table} WHERE id = ?`, id), undefined, `${table} ${id} is gone`);
    }
  });

  it('takes a purged page’s earlier versions, which hold its text', async () => {
    const page = await ok(`/api/workspaces/${workspaceId}/pages`, { project_id: projectId, title: 'Versioned', content: 'v1 text' });
    await ok(`/api/pages/${page.id}`, { content: 'v2 text' }, 'PATCH');
    assert.ok(all(`SELECT id FROM page_versions WHERE page_id = ?`, page.id).length > 0, 'the edit kept a version');
    await ok(`/api/pages/${page.id}`, undefined, 'DELETE');
    emptyTrash(workspaceId, 'manual', Date.now());
    assert.equal(all(`SELECT id FROM page_versions WHERE page_id = ?`, page.id).length, 0);
  });
});

describe('the bytes behind it', () => {
  const upload = (bytes: string, name: string): Promise<any> => fetch(`${base}/api/workspaces/${workspaceId}/files`, {
    method: 'POST',
    headers: { 'content-type': 'image/png', 'x-filename': name, cookie },
    body: Buffer.from(bytes),
  }).then((response) => response.json());

  it('keeps a page cover, the workspace logo and an upload nothing names yet', async () => {
    const cover = await upload('cover-bytes', 'cover.png');
    const logo = await upload('logo-bytes', 'logo.png');
    const fresh = await upload('fresh-bytes', 'fresh.png');
    await ok(`/api/workspaces/${workspaceId}/pages`, { project_id: projectId, title: 'Covered', cover_url: cover.url });
    await ok(`/api/workspaces/${workspaceId}`, { logo_url: logo.url }, 'PATCH');
    // Both also hang on a task that is purged, so both are asked about.
    const task = await makeTask('Shows the cover and the logo');
    for (const file of [cover, logo]) {
      await ok(`/api/workspaces/${workspaceId}/attachments`, { task_id: task.id, name: file.name, mime: 'image/png', size: 11, url: file.url });
    }
    await ok(`/api/tasks/${task.id}`, undefined, 'DELETE');

    const done = emptyTrash(workspaceId, 'manual', Date.now());
    assert.equal(done.blobs, 0);
    for (const file of [cover, logo, fresh]) assert.ok(get(`SELECT hash FROM files WHERE hash = ?`, file.hash), `${file.name} is kept`);
  });

  it('keeps a picture the page still shows, and takes the one nothing points at', async () => {
    // Two uploads: one is only ever an attachment, the other is also pasted
    // into a page — which is what makes it content-addressed rather than owned.
    const lonely = await upload('lonely-bytes', 'lonely.png');
    const shared = await upload('shared-bytes', 'shared.png');
    const task = await makeTask('Has pictures');
    const attach = (file: any) => ok(`/api/workspaces/${workspaceId}/attachments`, {
      task_id: task.id, name: file.name, mime: 'image/png', size: 12, url: file.url,
    });
    const lonelyRow = await attach(lonely);
    const sharedRow = await attach(shared);
    await ok(`/api/workspaces/${workspaceId}/pages`, {
      project_id: projectId, title: 'Illustrated', content: `Look: ![](${shared.url})`,
    });

    await ok(`/api/attachments/${lonelyRow.id}`, undefined, 'DELETE');
    await ok(`/api/attachments/${sharedRow.id}`, undefined, 'DELETE');
    const done = emptyTrash(workspaceId, 'manual', Date.now());

    assert.equal(get(`SELECT hash FROM files WHERE hash = ?`, lonely.hash), undefined, 'nothing named it');
    assert.ok(get(`SELECT hash FROM files WHERE hash = ?`, shared.hash), 'the page still shows this one');
    assert.equal(done.blobs, 1);
  });
});

describe('a retention window', () => {
  it('is off unless somebody sets one, because a month is not this project’s decision', async () => {
    const { applyRetention } = await import('../src/modules/trash/trash.ts');
    const doomed = await makeTask('Would go under a policy');
    await ok(`/api/tasks/${doomed.id}`, undefined, 'DELETE');
    assert.equal(applyRetention(), 0, 'nothing, with no window set');
    assert.ok(get(`SELECT id FROM tasks WHERE id = ?`, doomed.id), 'and the row is still recoverable');
  });
});

describe('putting it back', () => {
  /**
   * The trail used to end on "deleted". `deleted_at` is not a tracked field,
   * so a restore wrote nothing at all, and a task brought back from the trash
   * — or by the board's Undo, one click after the delete — showed a history
   * whose last word was that it was gone.
   *
   * Through the sync push rather than a PATCH, because that is the way both
   * the trash screen and the Undo take: `restore()` is an outbox write.
   */
  const clock = new Clock('trash-test', () => Date.now() + 20);
  const push = (entityId: string, patch: Record<string, unknown>, op: 'upsert' | 'delete' = 'upsert') =>
    ok('/api/sync/push', {
      workspaceId, clientId: 'trash-test',
      mutations: [{ id: crypto.randomUUID(), entity: 'task', entityId, op, patch, hlc: clock.now() }],
    });
  const trail = (id: string) =>
    all<any>(`SELECT verb, actor_id FROM activities WHERE task_id = ? ORDER BY created_at, rowid`, id);

  it('records the restore, by whoever restored it, after the delete it undoes', async () => {
    const task = await makeTask('Deleted by mistake');
    await push(task.id, {}, 'delete');
    await push(task.id, { deleted_at: null });

    assert.equal(get<any>(`SELECT deleted_at FROM tasks WHERE id = ?`, task.id)!.deleted_at, null, 'it is back');
    const verbs = trail(task.id).map((row) => row.verb);
    assert.deepEqual(verbs, ['created', 'deleted', 'restored']);
    assert.ok(trail(task.id).every((row) => row.actor_id), 'each line says who');
  });

  it('writes nothing for a row that was never gone', async () => {
    const task = await makeTask('Never deleted');
    await push(task.id, { deleted_at: null, title: 'Never deleted, renamed' });
    assert.deepEqual(trail(task.id).map((row) => row.verb), ['created', 'updated']);
  });
});
