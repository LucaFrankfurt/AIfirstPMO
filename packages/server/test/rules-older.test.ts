/**
 * Rules and tasks an older version wrote, in the hands of this one.
 *
 * Every rule here is stored the way the settings screen of that version stored
 * it, in flat columns, and `start` is the next start of the server after the
 * file is swapped: on the day of the update, and once more when a team has been
 * back on the older version for a week.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { definitionOf } from '@kolibri/shared';
import {
  ada, api, count, DAY, get, guest, lin, max, patch, place, project, read, row, run, runs, task, template, told, type Project,
} from './rules-kit.ts';

const { sweep } = await import('../src/modules/automation/scheduler.ts');
const { upgradeRules } = await import('../src/modules/automation/upgrade.ts');
const { backfillTaskStamps } = await import('../src/modules/work/stamps.ts');
const { restampTasks } = await import('../src/modules/work/restamp.ts');

const day = (offset: number) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);
const older = (p: Project | null, body: Record<string, unknown>) => api(ada, `/api/workspaces/${place.ws}/automations`, {
  project_id: p?.id ?? null, name: 'Old rule', enabled: 1, exclude_actor: 0, fan_out: 'single', link_kind: '', recipients: [{ kind: 'user', ref: max.id }], ...body,
});
const start = () => { backfillTaskStamps(); restampTasks(); upgradeRules(); };
/** What that version never wrote, taken away again: the file as it left it, having last been round on that day. */
const leave = (sweptOn: string | null) => {
  run(`DELETE FROM rule_marks`);
  run(`DELETE FROM reminders WHERE marker = 'rules-ask'`);
  run(`UPDATE automations SET created_by = NULL, saved_by = NULL, saved_at = NULL, saved_role = NULL, last_run_day = ?`, sweptOn);
  run(`UPDATE tasks SET state_since = NULL, touched_at = NULL`);
};
/** A line in the log as that version wrote one, for a task it filed. */
const did = (rule: string, about: string, filed: string | null, at = Date.now()) => run(
  `INSERT INTO automation_runs (id, workspace_id, automation_id, task_id, created_task_id, actor_id, skipped, created_at) VALUES (?, ?, ?, ?, ?, '', '', ?)`,
  crypto.randomUUID(), place.ws, rule, about, filed, at,
);
const filedBy = (id: string) => runs(id).filter((entry) => entry.skipped === '').length;

describe('a rule from before does what it did', () => {
  it('files a checklist and tells the person it is for once', async () => {
    const p = await project();
    const list = await template({ project_id: p.id, name: 'Check', title: 'Check {identifier}', subtasks: ['One', 'Two', 'Three'] });
    await older(p, { trigger_kind: 'state_entered', trigger_state_id: p.states['In Review'], action_kind: 'file_template', template_id: list.id });
    const t = await task(p, { title: 'Release' });
    const before = told(max, 'assigned').length;
    await patch(t.id, { state_id: p.states['In Review'] });
    assert.deepEqual(told(max, 'assigned').slice(before).map((notice) => notice.title.replace(/P\d+X-\d+/g, '…')), ['Assigned: … Check …']);
    const parts = `SELECT count(*) AS n FROM tasks WHERE project_id = ? AND parent_id IS NOT NULL AND assignees = ?`;
    assert.equal(count(parts, p.id, JSON.stringify([max.id])), 3, 'and they are on every part of it');

    // The same list, handed over by somebody who picked the template.
    await api(ada, `/api/templates/${list.id}/apply`, { project_id: p.id, assignees: [max.id] });
    assert.equal(told(max, 'assigned').length - before, 2);
  });

  it('changes a task, and leaves those another rule filed', async () => {
    const p = await project();
    const chase = await template({ project_id: p.id, name: 'Chase', title: 'Chase {identifier}' });
    const files = await older(p, { trigger_kind: 'state_entered', trigger_state_id: p.states['In Review'], action_kind: 'file_template', template_id: chase.id });
    const urgent = { trigger_kind: 'state_entered', trigger_state_id: p.states.Done, action_kind: 'set_fields', action_patch: { priority: 'urgent' } };
    const keepsOff = await older(p, urgent);
    const filed = async () => {
      const t = await task(p, { title: 'Release' });
      await patch(t.id, { state_id: p.states['In Review'] });
      const id = runs(files.id).at(-1).created_task_id;
      await patch(id, { state_id: p.states.Done });
      return read(id).priority;
    };
    assert.equal(await filed(), 'none');
    assert.equal(runs(keepsOff.id).at(-1).skipped, 'generated-task');

    // Opened in the new editor and saved without a change, it is still the same rule.
    const stored = row(keepsOff.id);
    await api(ada, `/api/rules/${keepsOff.id}`, { name: stored.name, project_id: p.id, definition: definitionOf(stored), base: stored.saved_at }, 'PUT');
    assert.ok(row(keepsOff.id).definition);
    assert.equal(await filed(), 'none');

    // And one that was told to take them as well does.
    await older(p, { ...urgent, apply_to_generated: 1 });
    assert.equal(await filed(), 'urgent');
  });

  it('takes everybody off a finished task', async () => {
    const p = await project();
    await older(p, { trigger_kind: 'state_group_entered', trigger_group: 'completed', action_kind: 'set_fields', action_patch: { assignees: [] } });
    const t = await task(p, { title: 'Done soon', assignees: [lin.id] });
    await patch(t.id, { state_id: p.states.Done });
    assert.deepEqual(JSON.parse(read(t.id).assignees), []);
  });
});

describe('the day of the update', () => {
  const soon = async (sweptOn: string | null) => {
    const p = await project();
    const chase = await template({ project_id: p.id, name: 'Soon', title: 'Soon {identifier}' });
    const rule = await older(p, { trigger_kind: 'due_in', trigger_days: 2, action_kind: 'file_template', template_id: chase.id });
    await task(p, { title: 'Offer', due_date: day(2) });
    await task(p, { title: 'Said yesterday', due_date: day(1) });
    leave(sweptOn);
    start();
    sweep();
    return rule.id;
  };

  it('is in time for what reaches its day today, where the older version had not been round', async () => {
    const id = await soon(day(-1));
    assert.equal(filedBy(id), 1);
    assert.equal(row(id).last_run_day, day(0), 'and leaves that version, should it come back today, nothing to say again');
    sweep();
    start();
    sweep();
    assert.equal(filedBy(id), 1);
  });

  it('says nothing about it twice where that version had', async () => {
    assert.equal(filedBy(await soon(day(0))), 0);
  });

  it('tells the people of a private project once that the rules for every project wait for them', async () => {
    const [worked, quiet, asked, open] = [await project({ visibility: 'private' }), await project({ visibility: 'private' }), await project({ visibility: 'private' }), await project()];
    for (const p of [worked, quiet, asked, open]) {
      for (const who of [lin, guest]) await api(ada, `/api/workspaces/${place.ws}/project-members`, { project_id: p.id, user_id: who.id });
    }
    const chase = await template({ project_id: null, name: 'Chase', title: 'Chase {identifier}' });
    const wide = await older(null, { name: 'Chase it', trigger_kind: 'state_group_entered', trigger_group: 'completed', action_kind: 'file_template', template_id: chase.id });
    for (const p of [worked, asked, open]) did(wide.id, (await task(p)).id, null);
    leave(day(0));
    await api(ada, `/api/projects/${asked.id}/let-in`, { rule_id: wide.id, allow: true, saved_at: null });
    const notices = (who = ada) => told(who, 'rule_problem').map((notice) => [notice.project_id, notice.body]);
    start();
    assert.deepEqual([notices(), notices(lin)], [[[worked.id, 'Chase it']], [[worked.id, 'Chase it']]]);
    assert.deepEqual([notices(max), notices(guest)], [[], []], 'nobody outside it, and nobody who could not let one in');
    assert.equal(told(ada, 'rule_problem')[0].link, `/projects/${worked.id}?tab=settings`);
    // Closed by somebody after it, which is no news of an update.
    await api(ada, `/api/projects/${open.id}`, { visibility: 'private' }, 'PATCH');
    start();
    assert.equal(notices().length, 1);
  });
});

describe('back to the older version for a week, and forward again', () => {
  it('has nothing it dealt with come round twice', async () => {
    const p = await project();
    const late = await template({ project_id: p.id, name: 'Late', title: 'Late {identifier}' });
    const rule = await older(p, { trigger_kind: 'due_in', trigger_days: 0, action_kind: 'file_template', template_id: late.id });
    const once = await older(p, { trigger_kind: 'state_entered', trigger_state_id: p.states['In Review'], action_kind: 'file_template', template_id: late.id, once: 1 });
    leave(day(-7));
    start();
    run(`UPDATE automations SET last_run_day = ? WHERE id = ?`, day(-1), rule.id);
    for (let ago = 1; ago <= 5; ago++) {
      const t = await task(p, { title: `Week ${ago}`, due_date: day(-ago) });
      did(rule.id, t.id, (await task(p, { title: `Late ${t.identifier}` })).id, Date.now() - ago * DAY);
    }
    const reviewed = await task(p, { title: 'Reviewed that week' });
    did(once.id, reviewed.id, null);
    start();
    sweep();
    assert.equal(count(`SELECT count(*) AS n FROM tasks WHERE project_id = ? AND title LIKE 'Late %'`, p.id), 5);
    await patch(reviewed.id, { state_id: p.states['In Review'] });
    assert.equal(runs(once.id).at(-1).skipped, 'already-run');

    // A deadline that comes after it is news as always.
    await task(p, { title: 'Today', due_date: day(0) });
    sweep();
    assert.equal(count(`SELECT count(*) AS n FROM tasks WHERE project_id = ? AND title LIKE 'Late %'`, p.id), 6);
  });

  it('has a task that was moved then count its days from there', async () => {
    const p = await project();
    const [moved, edited, still] = [await task(p), await task(p), await task(p)];
    const line = (id: string, field: string, at: number, via: string | null = null, was: number | null = null) => run(
      `INSERT INTO activities (id, workspace_id, project_id, task_id, actor_id, verb, field, via, was_since, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'updated', ?, ?, ?, ?, ?)`,
      crypto.randomUUID(), place.ws, p.id, id, lin.id, field, via, was, at, at,
    );
    run(`UPDATE activities SET created_at = created_at - ? WHERE project_id = ?`, 20 * DAY, p.id);
    run(`UPDATE tasks SET state_since = state_since - ?1, touched_at = touched_at - ?1 WHERE project_id = ?2`, 20 * DAY, p.id);
    line(moved.id, 'state_id', Date.now() - 3 * DAY);
    line(edited.id, 'priority', Date.now() - 4 * DAY);
    line(still.id, 'priority', Date.now() - DAY, 'rule');
    // Written by this version, which knows what it wrote over and may have put an earlier date back.
    line(still.id, 'state_id', Date.now() - DAY, null, Date.now() - 2 * DAY);
    const seq = read(still.id).seq;
    start();
    const days = (id: string) => [read(id).state_since, read(id).touched_at].map((at) => Math.round((Date.now() - at) / DAY));
    assert.deepEqual([days(moved.id), days(edited.id), days(still.id)], [[3, 3], [20, 4], [20, 20]]);
    assert.equal(read(still.id).seq, seq, 'a rule is not somebody, and this version keeps its own dates');
    assert.ok(read(moved.id).seq > seq && read(edited.id).seq > seq && read(moved.id).seq !== read(edited.id).seq, 'and every device hears of it');
    const now = read(moved.id).seq;
    start();
    assert.equal(read(moved.id).seq, now, 'once');
  });
});

describe('a private project that is opened to the workspace', () => {
  it('sets no rule about time off for what was late in it already', async () => {
    const late = await template({ project_id: null, name: 'Late', title: 'Opened late {identifier}' });
    const due = { trigger_kind: 'due_in', trigger_days: 0, action_kind: 'file_template', template_id: late.id };
    const [rule, known] = [await older(null, due), await older(null, due)];
    const p = await project({ visibility: 'private' });
    await api(ada, `/api/projects/${p.id}/let-in`, { rule_id: known.id, allow: true, saved_at: get(`SELECT saved_at FROM automations WHERE id = ?`, known.id)?.saved_at });
    for (let i = 0; i < 5; i++) await task(p, { title: `Hidden ${i}`, due_date: day(-300 + i) });
    await api(ada, `/api/projects/${p.id}`, { visibility: 'public' }, 'PATCH');
    sweep();
    assert.equal(filedBy(rule.id), 0);
    assert.equal(filedBy(known.id), 5, 'one that had been let in goes on where it was');
    await task(p, { title: 'From now on', due_date: day(0) });
    sweep();
    assert.equal(filedBy(rule.id), 1);
  });
});
