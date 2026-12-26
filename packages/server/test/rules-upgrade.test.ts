/**
 * The day a server is updated is an ordinary day.
 *
 * Rules written before this engine have a log it reads differently, dates they
 * dealt with that nobody wrote down, and tasks that never recorded when they
 * came to their column. Turning all that into the new shape must not itself
 * set a rule off: an update that greets a team with two hundred reminders
 * about last spring is one they will put off next time.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-rules-upgrade-${process.pid}`;

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';

const { server } = await import('../src/index.ts');
const { all, get, run } = await import('../src/kernel/platform/db/index.ts');
const { sweep } = await import('../src/modules/automation/scheduler.ts');
const { upgradeRules } = await import('../src/modules/automation/upgrade.ts');
const { backfillTaskStamps } = await import('../src/modules/work/stamps.ts');

const DAY = 86_400_000;
const day = (offset: number) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);
let base = '';
let cookie = '';
const api = async (path: string, body?: unknown, method?: string): Promise<any> => {
  const response = await fetch(`${base}${path}`, {
    method: method ?? (body ? 'POST' : 'GET'), headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined,
  });
  cookie ||= response.headers.get('set-cookie')?.split(';')[0] ?? '';
  const answer = await response.json();
  if (!response.ok) throw new Error(`${response.status} ${path} ${JSON.stringify(answer)}`);
  return answer;
};
const count = (table: string) => Number(get<any>(`SELECT count(*) AS n FROM ${table}`).n);

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});

describe('an update', () => {
  it('files nothing, tells nobody, and remembers what the old engine had done', async () => {
    const session = await api('/api/auth/register', { email: 'ada@example.com', name: 'Ada', password: 'correct horse battery' });
    const ws = session.workspaces[0].id;
    const project = await api(`/api/workspaces/${ws}/projects`, { name: 'Shop', key: 'SHOP' });
    const states = await api(`/api/workspaces/${ws}/states?project_id=${project.id}`);
    const review = states.find((state: any) => state.name === 'In Review');
    const template = await api(`/api/workspaces/${ws}/templates`, { project_id: project.id, name: 'Chase', title: 'Chase {identifier}', kind: 'task' });
    const due = await api(`/api/workspaces/${ws}/automations`, {
      project_id: project.id, name: 'Two days before', trigger_kind: 'due_in', trigger_days: 2, template_id: template.id, recipients: [{ kind: 'creator' }], exclude_actor: 0, enabled: 1,
    });
    const once = await api(`/api/workspaces/${ws}/automations`, {
      project_id: project.id, name: 'Once', trigger_kind: 'state_entered', trigger_state_id: review.id, action_kind: 'set_fields', action_patch: { priority: 'high' }, once: 1, enabled: 1,
    });
    const soon = await api(`/api/workspaces/${ws}/tasks`, { project_id: project.id, title: 'Soon', due_date: day(1) });
    const handled = await api(`/api/workspaces/${ws}/tasks`, { project_id: project.id, title: 'Handled' });
    await api(`/api/tasks/${handled.id}`, { state_id: review.id }, 'PATCH');

    // The database as an older version left it: no marks, no dates on tasks, nobody recorded
    // on a rule, and a rule that changed a task naming that task as one it had created.
    run(`DELETE FROM rule_marks`);
    run(`DELETE FROM rule_versions`);
    run(`UPDATE automations SET created_by = NULL, saved_by = NULL, saved_at = NULL, saved_role = NULL`);
    run(`UPDATE automation_runs SET created_task_id = task_id, detail = NULL, chain_id = NULL WHERE automation_id = ?`, once.id);
    run(`UPDATE tasks SET state_since = NULL, touched_at = NULL, rule_id = NULL, created_at = created_at - ?, updated_at = updated_at - ?`, 40 * DAY, 40 * DAY);
    run(`UPDATE activities SET created_at = created_at - ? WHERE task_id = ? AND field = 'state_id'`, 9 * DAY, handled.id);
    const [tasks, notices, runs] = [count('tasks'), count('notifications'), count('automation_runs')];

    backfillTaskStamps();
    upgradeRules();
    // Twice, because a server starts more than once.
    backfillTaskStamps();
    upgradeRules();
    for (let hour = 0; hour < 3; hour += 1) sweep(Date.now() + hour * 3_600_000);
    assert.deepEqual([count('tasks'), count('automation_runs')], [tasks, runs]);
    assert.equal(all(`SELECT * FROM notifications WHERE kind IN ('rule', 'rule_problem', 'assigned')`).length, 0);
    assert.ok(count('notifications') - notices <= 1, 'at most the ordinary reminder about a date');

    // The review a project was given keeps its checklist in one place; one somebody wrote is left as it is.
    const kept = all<any>(`SELECT name, as_subtasks FROM templates WHERE workspace_id = ? ORDER BY kind`, ws);
    assert.deepEqual(kept.map((row) => row.as_subtasks), kept.map((row) => (row.name === 'Chase' ? 1 : 0)));

    // How long it has been there comes out of the history, not from today.
    const row: any = get(`SELECT * FROM tasks WHERE id = ?`, handled.id);
    assert.equal(Math.round((Date.now() - row.state_since) / DAY), 9);
    assert.equal(row.rule_id, null, 'a rule changed it; it did not file it');

    // "At most once" was kept in the log, and still counts.
    await api(`/api/tasks/${handled.id}`, { state_id: states[0].id, priority: 'none' }, 'PATCH');
    await api(`/api/tasks/${handled.id}`, { state_id: review.id }, 'PATCH');
    assert.equal(get<any>(`SELECT priority FROM tasks WHERE id = ?`, handled.id).priority, 'none');

    // And a date that moves after the update is news again.
    await api(`/api/tasks/${soon.id}`, { due_date: day(2) }, 'PATCH');
    sweep();
    assert.equal(all(`SELECT * FROM automation_runs WHERE automation_id = ? AND skipped = ''`, due.id).length, 1);

    const old = await api(`/api/workspaces/${ws}/rules/unowned`);
    assert.ok(old.length >= 2);
    assert.equal((await api(`/api/workspaces/${ws}/rules/unowned`, {})).adopted, old.length);
    assert.deepEqual(await api(`/api/workspaces/${ws}/rules/unowned`), []);
  });
});
