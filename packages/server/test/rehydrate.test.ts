/**
 * Putting a snapshot back into an instance that is still running.
 *
 * The test that matters is not "does it copy rows" — it is: take a snapshot,
 * carry on working, restore, and find the instance exactly as it was at the
 * moment of the snapshot. Everything since must be **gone**, because a restore
 * that leaves some of it behind has not restored anything, it has merged two
 * instances and told nobody.
 *
 * The second thing tested here is the case this exists for: an instance
 * deployed somewhere new, with nothing in it, becoming the old one.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-rehydrate-${process.pid}`;
process.env.KOLIBRI_BACKUP_DIR = `/tmp/kolibri-rehydrate-${process.pid}/backups`;

import assert from 'node:assert/strict';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';

const { server } = await import('../src/index.ts');
const { resetRateLimits } = await import('../src/kernel/identity/ratelimit.ts');
const { unzip } = await import('../src/kernel/files/zip.ts');
const backups = await import('../src/modules/operations/backups.ts');
const rehydrate = await import('../src/modules/operations/rehydrate.ts');
const { all, get, pluck } = await import('../src/kernel/platform/db/index.ts');

let base = '';
let cookie = '';
let workspaceId = '';
let projectId = '';
let snapshot = '';
let pictureHash = '';

const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

async function call(path: string, body?: unknown, method?: string, as = cookie) {
  return fetch(`${base}${path}`, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(as ? { cookie: as } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function ok(path: string, body?: unknown, method?: string, as = cookie): Promise<any> {
  const response = await call(path, body, method, as);
  const text = await response.text();
  if (response.status >= 400) throw new Error(`${response.status} ${path}: ${text}`);
  return text ? JSON.parse(text) : null;
}

/** Sign in again, since a restore is a thing that signs everybody out. */
async function signIn(): Promise<void> {
  resetRateLimits();
  const response = await call('/api/auth/login', { email: 'ada@example.com', password: 'correct horse battery' }, 'POST', '');
  cookie = (response.headers.get('set-cookie') ?? '').split(';')[0];
  await response.text();
}

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const owner = await call('/api/auth/register', { email: 'ada@example.com', name: 'Ada', password: 'correct horse battery' });
  cookie = (owner.headers.get('set-cookie') ?? '').split(';')[0];
  workspaceId = ((await owner.json()) as any).workspaces[0].id;
  resetRateLimits();

  projectId = (await ok(`/api/workspaces/${workspaceId}/projects`, { name: 'Before', key: 'BEF' })).id;
  await ok(`/api/workspaces/${workspaceId}/tasks`, { project_id: projectId, title: 'A task from before the snapshot' });
  await ok(`/api/workspaces/${workspaceId}/pages`, { title: 'Handbook', content: 'How we worked before' });

  const upload = await fetch(`${base}/api/workspaces/${workspaceId}/files`, {
    method: 'POST',
    headers: { 'content-type': 'image/png', 'x-filename': 'pixel.png', cookie },
    body: PIXEL,
  });
  pictureHash = ((await upload.json()) as any).hash;
});

after(() => {
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});

describe('a snapshot put back into a running instance', () => {
  it('is taken, and holds what is here', () => {
    const taken = backups.take(undefined, { force: true });
    assert.ok(taken);
    snapshot = taken!.snapshot.name;
    const held = rehydrate.inspect(taken!.snapshot.path);
    assert.equal(held.counts.users, 1);
    assert.ok(held.counts.tasks >= 1);
    assert.equal(held.uploads, 1, 'the picture is in the snapshot');
  });

  it('undoes everything done since', async () => {
    // Work that must not survive the restore.
    const after_ = await ok(`/api/workspaces/${workspaceId}/projects`, { name: 'After', key: 'AFT' });
    await ok(`/api/workspaces/${workspaceId}/tasks`, { project_id: after_.id, title: 'A task from after the snapshot' });
    assert.equal(Number(pluck<number>(`SELECT count(*) FROM projects WHERE deleted_at IS NULL`)), 3);

    const report = await ok(`/api/admin/backups/${snapshot}/restore`, {});
    assert.ok(report.rows.tasks >= 1);
    assert.ok(report.indexed >= 1, 'and the search index was rebuilt from what landed');

    await signIn();
    const projects = await ok(`/api/workspaces/${workspaceId}/projects`);
    assert.ok(projects.some((one: any) => one.name === 'Before'));
    assert.ok(!projects.some((one: any) => one.name === 'After'), 'the project made after the snapshot is gone');
    const tasks = await ok(`/api/workspaces/${workspaceId}/tasks`);
    assert.ok(!tasks.some((one: any) => one.title.includes('after the snapshot')));
  });

  it('keeps a copy of what it replaced, so the wrong file is survivable', async () => {
    const report = await ok(`/api/admin/backups/${snapshot}/restore`, {});
    await signIn();
    assert.ok(report.replaced, 'the report names the copy it took of what was here');
    assert.notEqual(report.replaced, snapshot, 'and it is not the snapshot being restored');
    assert.ok(backups.pathOf(report.replaced), 'which is on disk and openable');
    assert.equal(backups.checked(report.replaced)?.intact, true);
  });

  it('leaves search able to find the restored rows', async () => {
    const found = await ok(`/api/workspaces/${workspaceId}/search?q=Handbook`);
    assert.ok(found.results.some((one: any) => one.title === 'Handbook'), JSON.stringify(found.results));
  });

  it('signs everybody out, which is what makes every device fetch again', async () => {
    await ok(`/api/admin/backups/${snapshot}/restore`, {});
    const stale = await call(`/api/workspaces/${workspaceId}/tasks`);
    assert.equal(stale.status, 401, 'the cookie from before the restore is not accepted');
    await signIn();
  });

  it('never writes to the snapshot it restored from', () => {
    const path = backups.pathOf(snapshot)!;
    for (const sibling of ['kolibri.sqlite-wal', 'kolibri.sqlite-shm', 'snapshot.sqlite']) {
      assert.ok(!existsSync(`${path}/${sibling}`), `${sibling} was left beside the backup`);
    }
  });

  it('refuses a database that is not a snapshot, without touching anything', async () => {
    const tasks = Number(pluck<number>(`SELECT count(*) FROM tasks WHERE deleted_at IS NULL`));
    assert.throws(() => rehydrate.rehydrate('/tmp'), /not a Kolibri snapshot/i);
    assert.equal(Number(pluck<number>(`SELECT count(*) FROM tasks WHERE deleted_at IS NULL`)), tasks);
  });
});

describe('a snapshot from an instance that no longer exists', () => {
  it('restores from an uploaded .zip, files and all', async () => {
    const download = await fetch(`${base}/api/admin/backups/${snapshot}/download`, { headers: { cookie } });
    const archive = Buffer.from(await download.arrayBuffer());
    assert.ok(unzip(archive).has('kolibri.sqlite'));

    // Wipe the blob from the store, so the restore has to put it back rather
    // than find it already there — which is the state a new machine is in.
    const storage = await import('../src/kernel/files/storage.ts');
    const row = get<any>(`SELECT hash, mime FROM files WHERE hash = ?`, pictureHash);
    await storage.remove(storage.keyFor(String(row.hash), String(row.mime)));
    assert.equal(await storage.exists(storage.keyFor(String(row.hash), String(row.mime))), false);

    const response = await fetch(`${base}/api/admin/restore`, {
      method: 'POST',
      headers: { 'content-type': 'application/zip', cookie },
      body: archive,
    });
    const report = (await response.json()) as any;
    assert.equal(response.status, 200, JSON.stringify(report));
    assert.equal(report.files.restored, 1, 'the picture came back out of the archive');

    await signIn();
    const served = await fetch(`${base}/files/${pictureHash}/pixel.png`, { headers: { cookie } });
    assert.equal(served.status, 200);
    assert.ok(Buffer.from(await served.arrayBuffer()).equals(PIXEL), 'and the bytes are the bytes');
  });

  it('is not something an ordinary member can do', async () => {
    const invite = await ok(`/api/workspaces/${workspaceId}/invites`, { role: 'member' });
    resetRateLimits();
    const joined = await call('/api/auth/register', {
      email: 'grace@example.com', name: 'Grace', password: 'correct horse battery', invite: invite.code,
    }, 'POST', '');
    const as = (joined.headers.get('set-cookie') ?? '').split(';')[0];
    await joined.text();
    resetRateLimits();

    const refused = await call(`/api/admin/backups/${snapshot}/restore`, {}, 'POST', as);
    assert.equal(refused.status, 403);
    const alsoRefused = await call('/api/admin/restore', {}, 'POST', as);
    assert.equal(alsoRefused.status, 403);
  });
});

describe('a snapshot older than the schema', () => {
  it('restores through the columns both sides have', async () => {
    const { db } = await import('../src/kernel/platform/db/index.ts');
    const path = backups.pathOf(snapshot)!;
    // Age the snapshot: drop a column this build has, the way a snapshot taken
    // before that column existed would not have had it.
    const aged = new (await import('node:sqlite')).DatabaseSync(`${path}/kolibri.sqlite`);
    aged.exec(`ALTER TABLE tasks DROP COLUMN recurrence`);
    aged.close();

    const report = rehydrate.rehydrate(path, { safetyBackup: false });
    assert.ok(report.rows.tasks >= 1, 'the tasks still landed');
    // The dropped column takes its default rather than making the file unreadable.
    const task = get<any>(`SELECT recurrence FROM tasks LIMIT 1`);
    assert.equal(task.recurrence ?? null, null);
    assert.ok(db);
    await signIn();
  });

  it('names a table it no longer knows rather than failing over it', async () => {
    const path = backups.pathOf(snapshot)!;
    const aged = new (await import('node:sqlite')).DatabaseSync(`${path}/kolibri.sqlite`);
    aged.exec(`CREATE TABLE gadgets (id TEXT PRIMARY KEY)`);
    aged.close();

    const report = rehydrate.rehydrate(path, { safetyBackup: false });
    assert.deepEqual(report.ignored, ['gadgets']);
    await signIn();
    assert.ok(all<any>(`SELECT id FROM tasks`).length >= 1);
  });

  /**
   * What a server gives an older database at its start, the rows of a restore
   * have to be given while it runs. Without it the first sweep after moving
   * house filed a task for every deadline since spring.
   */
  it('brings the rows to where a start would have brought them, and files nothing by itself', async () => {
    const { sweep } = await import('../src/modules/automation/scheduler.ts');
    const { todayIn } = await import('@kolibri/shared');
    const states = await ok(`/api/workspaces/${workspaceId}/states?project_id=${projectId}`);
    const template = await ok(`/api/workspaces/${workspaceId}/templates`, { project_id: projectId, kind: 'task', name: 'Late', title: 'Late {identifier}' });
    const owner = get<any>(`SELECT id FROM users LIMIT 1`).id;
    const rule = (body: Record<string, unknown>) => ok(`/api/workspaces/${workspaceId}/automations`, {
      project_id: projectId, name: 'Old rule', enabled: 1, exclude_actor: 0, fan_out: 'single', link_kind: '', action_kind: 'file_template',
      template_id: template.id, recipients: [{ kind: 'user', ref: owner }], ...body,
    });
    const due = await rule({ trigger_kind: 'due_in', trigger_days: 0 });
    const once = await rule({ trigger_kind: 'state_entered', trigger_state_id: states.find((state: any) => state.name === 'In Review').id, once: 1 });
    for (let day = 1; day <= 5; day++) await ok(`/api/workspaces/${workspaceId}/tasks`, { project_id: projectId, title: `Since March ${day}`, due_date: `2026-03-0${day}` });
    const reviewed = await ok(`/api/workspaces/${workspaceId}/tasks`, { project_id: projectId, title: 'Reviewed' });
    const picture = await ok(`/api/workspaces/${workspaceId}/attachments`, { project_id: projectId, name: 'pixel.png', url: `/files/${pictureHash}/pixel.png` });

    const path = backups.take(undefined, { force: true })!.snapshot.path;
    const file = new (await import('node:sqlite')).DatabaseSync(`${path}/kolibri.sqlite`);
    // The same instance as an older version kept it: none of what this one writes beside the rows.
    file.exec(`DELETE FROM rule_marks`);
    file.exec(`UPDATE automations SET created_by = NULL, saved_by = NULL, saved_at = NULL, saved_role = NULL, last_run_day = '${todayIn(null)}'`);
    file.exec(`UPDATE tasks SET state_since = NULL, touched_at = NULL`);
    file.exec(`UPDATE attachments SET checksum = NULL`);
    file.prepare(`INSERT INTO automation_runs (id, workspace_id, automation_id, task_id, actor_id, skipped, created_at) VALUES ('then', ?, ?, ?, '', '', 1)`)
      .run(workspaceId, once.id, reviewed.id);
    file.close();

    rehydrate.rehydrate(path, { safetyBackup: false });
    await signIn();
    const tasks = () => Number(pluck<number>(`SELECT count(*) FROM tasks`));
    const before = tasks();
    sweep();
    assert.equal(tasks(), before, 'no task for a deadline of last spring');
    assert.equal(all(`SELECT * FROM automation_runs WHERE automation_id = ?`, due.id).length, 0);
    assert.ok(get(`SELECT 1 FROM rule_marks WHERE rule_id = ? AND mark = ?`, once.id, `once:${reviewed.id}`), 'what was done once for a task is remembered');
    assert.equal(Number(pluck<number>(`SELECT count(*) FROM tasks WHERE state_since IS NULL`)), 0, 'and how long each has been in its column');
    assert.equal(get<any>(`SELECT checksum FROM attachments WHERE id = ?`, picture.id).checksum, pictureHash, 'and which file an attachment is');
  });
});

/**
 * Moving house: a fresh instance, the bucket typed in to restore *from*, and a
 * snapshot from an instance with a secret of its own.
 *
 * Measured against a real MinIO before any of this, in both of the ways it
 * happens: the rows just typed were replaced — by nothing, where the old
 * instance had kept its bucket in its environment, or by a key sealed under
 * the other secret — and from the next restart the instance took no backups
 * and said nothing about it, because a bucket with no readable key counted as
 * one that was never set up. Until that restart it was worse: the process
 * still held the settings it had read at boot, so "Send a test" answered for
 * the instance that had just been replaced. Every assertion below reads the
 * running state straight after the restore, without restarting anything.
 */
describe('moving house', () => {
  /** A secret sealed the way another instance seals one — the same format, a key of its own. */
  const sealedElsewhere = (plain: string): string => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', createHash('sha256').update('kolibri.settings:another instance').digest(), iv);
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), body.toString('base64')].join('.');
  };
  const bucket = {
    KOLIBRI_BACKUP_S3_BUCKET: 'moving-house',
    KOLIBRI_BACKUP_S3_ENDPOINT: 'https://s3.example.com',
    KOLIBRI_BACKUP_S3_ACCESS_KEY: 'AKOLD',
  };
  let settings: typeof import('../src/kernel/platform/settings.ts');
  let env: typeof import('../src/kernel/platform/env.ts')['env'];
  let admin = '';

  before(async () => {
    settings = await import('../src/kernel/platform/settings.ts');
    ({ env } = await import('../src/kernel/platform/env.ts'));
    admin = String(get<any>(`SELECT id FROM users LIMIT 1`).id);
  });

  /** A snapshot of this instance, with its settings rewritten to what another instance's would hold. */
  const snapshotHolding = async (rows?: Record<string, string | { sealed: string }>): Promise<string> => {
    const path = backups.take(undefined, { force: true })!.snapshot.path;
    if (!rows) return path;
    const file = new (await import('node:sqlite')).DatabaseSync(`${path}/kolibri.sqlite`);
    file.exec(`DELETE FROM instance_settings`);
    for (const [key, value] of Object.entries(rows)) {
      const secret = typeof value !== 'string';
      file.prepare(`INSERT INTO instance_settings (key, value, secret, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)`)
        .run(key, secret ? value.sealed : value, secret ? 1 : 0, Date.now(), 'another-instance');
    }
    file.close();
    return path;
  };
  const secretView = () => settings.describeSettings().find((one) => one.key === 'KOLIBRI_BACKUP_S3_SECRET_KEY')!;

  it('keeps the key typed in here when the snapshot holds one sealed elsewhere', async () => {
    settings.writeSettings({ ...bucket, KOLIBRI_BACKUP_S3_SECRET_KEY: 'typed-here' }, admin);
    const path = await snapshotHolding({ ...bucket, KOLIBRI_BACKUP_S3_SECRET_KEY: { sealed: sealedElsewhere('typed-there') } });

    const report = rehydrate.rehydrate(path, { safetyBackup: false });
    assert.deepEqual(report.settingsKept, ['KOLIBRI_BACKUP_S3_SECRET_KEY']);
    assert.equal(env.backup.s3.secretAccessKey, 'typed-here', 'in effect at once, not after a restart');
    assert.equal(env.backup.s3.unreadable, false);
    assert.equal(secretView().set, true);
    assert.equal(secretView().unreadable, undefined);
  });

  it('does not put that key beside another access key, and says what is wrong instead', async () => {
    settings.writeSettings({ ...bucket, KOLIBRI_BACKUP_S3_SECRET_KEY: 'typed-here' }, admin);
    const path = await snapshotHolding({
      ...bucket, KOLIBRI_BACKUP_S3_ACCESS_KEY: 'AKSOMEBODYELSE', KOLIBRI_BACKUP_S3_SECRET_KEY: { sealed: sealedElsewhere('theirs') },
    });

    const report = rehydrate.rehydrate(path, { safetyBackup: false });
    assert.deepEqual(report.settingsKept, [], 'a pair that never matched is worse than a field to type again');
    assert.equal(env.backup.s3.accessKeyId, 'AKSOMEBODYELSE', 'what the snapshot says and can be read, wins');
    assert.equal(env.backup.s3.secretAccessKey, '');
    assert.equal(env.backup.s3.unreadable, true);
    assert.equal(secretView().set, false);
    assert.equal(secretView().unreadable, true, 'and the screen says why the field is empty');
  });

  it('keeps trying the bucket, and fails out loud, where it used to stop quietly', async () => {
    // State from the case above: a bucket whose key cannot be read here.
    const place = backups.places().find((one) => one.kind === 's3')!;
    assert.equal(place.configured, true, 'still counted, so a night is attempted rather than skipped');
    assert.match(place.problem ?? '', /different instance secret/);

    const tried = (await backups.testDestinations()).find((one) => one.kind === 's3');
    assert.equal(tried?.ok, false);
    assert.match(tried?.detail ?? '', /type it in again/);

    const night = new Date();
    night.setHours(env.backup.hour, 10, 0, 0);
    const swept = await backups.sweepBackups(night);
    const sent = swept?.sent.find((one) => one.kind === 's3');
    assert.equal(sent?.ok, false, 'the night is recorded as failed, which is what gets somebody told');
    assert.match(sent?.detail ?? '', /different instance secret/);
  });

  it('keeps the bucket typed in here when the snapshot says nothing about one', async () => {
    settings.writeSettings({ ...bucket, KOLIBRI_BACKUP_S3_SECRET_KEY: 'typed-here' }, admin);
    // The old instance kept its bucket in its environment and typed only the hour.
    const path = await snapshotHolding({ KOLIBRI_BACKUP_HOUR: '4' });

    const report = rehydrate.rehydrate(path, { safetyBackup: false });
    assert.deepEqual(new Set(report.settingsKept), new Set([...Object.keys(bucket), 'KOLIBRI_BACKUP_S3_SECRET_KEY']));
    assert.equal(env.backup.s3.bucket, 'moving-house');
    assert.equal(env.backup.s3.secretAccessKey, 'typed-here');
    assert.equal(env.backup.hour, 4, 'and what the snapshot does say, it still says');
  });

  it('still lets the snapshot win wherever it says something this instance can read', async () => {
    settings.writeSettings({ ...bucket, KOLIBRI_BACKUP_S3_SECRET_KEY: 'from-the-snapshot' }, admin);
    const path = await snapshotHolding();
    settings.writeSettings({ KOLIBRI_BACKUP_S3_SECRET_KEY: 'typed-since' }, admin);

    const report = rehydrate.rehydrate(path, { safetyBackup: false });
    assert.deepEqual(report.settingsKept, []);
    assert.equal(env.backup.s3.secretAccessKey, 'from-the-snapshot', 'restoring still means restoring');
  });
});
