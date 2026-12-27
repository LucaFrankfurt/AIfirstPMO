/**
 * Labels once, rules once, and copies that keep them.
 *
 * Every project brought its own four labels and its own review rule, and a
 * copy of a project brought half of what its rules said. This is the merging,
 * the one rule in place of ten, what a copy and a file carry, and what happens
 * to a rule whose column is about to go.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-tidy-${process.pid}`;

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import { Clock, RULE_ACTIONS, type RuleDefinition, type RuleStep } from '@kolibri/shared';

const { server } = await import('../src/index.ts');
const { all, get, run } = await import('../src/kernel/platform/db/index.ts');
const { sweep } = await import('../src/modules/automation/scheduler.ts');

let base = '';
type Who = { cookie: string; id: string };
const ada: Who = { cookie: '', id: '' };
const lin: Who = { cookie: '', id: '' };

async function raw(who: Who, path: string, body?: unknown, method?: string): Promise<{ status: number; body: any }> {
  const response = await fetch(`${base}${path}`, {
    method: method ?? (body !== undefined ? 'POST' : 'GET'),
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(who.cookie ? { cookie: who.cookie } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const cookie = response.headers.get('set-cookie');
  if (cookie && !who.cookie) who.cookie = cookie.split(';')[0];
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}
async function api(who: Who, path: string, body?: unknown, method?: string): Promise<any> {
  const answer = await raw(who, path, body, method);
  if (answer.status >= 400) throw new Error(`${answer.status} ${path}: ${JSON.stringify(answer.body)}`);
  return answer.body;
}

interface Project { id: string; name: string; states: Record<string, string>; labels: Record<string, string> }
/** A workspace of Ada's with Lin in it. Each `describe` has its own, so one's merges are not another's. */
async function workspace(name: string) {
  const ws: string = (await api(ada, '/api/workspaces', { name })).workspace.id;
  const invite = await api(ada, `/api/workspaces/${ws}/invites`, { role: 'member' });
  await api(lin, `/api/invites/${invite.code}/accept`, {});
  const named = (rows: any[]) => Object.fromEntries(rows.map((row) => [row.name, row.id]));
  const load = async (id: string, who = ada): Promise<Project> => ({
    id, name: String(get<any>(`SELECT name FROM projects WHERE id = ?`, id).name),
    states: named(await api(who, `/api/workspaces/${ws}/states?project_id=${id}`)),
    labels: named(await api(who, `/api/workspaces/${ws}/labels?project_id=${id}`)),
  });
  return {
    ws, load,
    project: async (called: string, extra: Record<string, unknown> = {}, who = ada) => load((await api(who, `/api/workspaces/${ws}/projects`, { name: called, ...extra })).id, who),
    task: (p: Project, body: Record<string, unknown> = {}, who = ada) => api(who, `/api/workspaces/${ws}/tasks`, { project_id: p.id, title: 'Work', ...body }),
    rule: (p: Project | null, definition: Partial<RuleDefinition>, extra: Record<string, unknown> = {}, who = ada) => api(who, `/api/workspaces/${ws}/rules`, {
      name: 'Rule', project_id: p?.id ?? null, definition: { v: 1, if: [], options: {}, ...definition }, ...extra,
    }),
    make: (what: string, body: Record<string, unknown>, who = ada) => api(who, `/api/workspaces/${ws}/${what}`, body),
    at: (path: string) => `/api/workspaces/${ws}${path}`,
  };
}
const row = (table: string, id: string): any => get(`SELECT * FROM ${table} WHERE id = ?`, id);
const labelsOf = (table: string, id: string): string[] => JSON.parse(row(table, id).labels);
const definitionIn = (id: string): RuleDefinition => JSON.parse(row('automations', id).definition);
const move = (id: string, state: string, who = ada) => api(who, `/api/tasks/${id}`, { state_id: state }, 'PATCH');

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  ada.id = (await api(ada, '/api/auth/register', { email: 'ada@example.com', name: 'Ada', password: 'correct horse battery' })).user.id;
  lin.id = (await api(lin, '/api/auth/register', { email: 'lin@example.com', name: 'Lin', password: 'another good pass' })).user.id;
});
after(() => {
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});

describe('what a new project brings', () => {
  it('is no second review rule, except where the one for everybody does not reach', async () => {
    const at = await workspace('Seeds');
    await at.project('One');
    const rules = () => all<any>(`SELECT * FROM automations WHERE workspace_id = ? AND deleted_at IS NULL`, at.ws);
    assert.equal(rules().length, 1, 'the workspace’s, and two projects');
    const secret = await at.project('Secret', { visibility: 'private' });
    assert.deepEqual(rules().map((rule) => rule.project_id).filter(Boolean), [secret.id]);
    await api(ada, `/api/automations/${rules().find((rule) => !rule.project_id).id}`, undefined, 'DELETE');
    await at.project('Two');
    await at.project('Quiet', { visibility: 'private' });
    assert.equal(rules().length, 1, 'whoever deleted it has said so for the ones to come');
  });

  it('rests once a private project is opened and the one for everybody comes in', async () => {
    const at = await workspace('Opened');
    const secret = await at.project('Secret', { visibility: 'private' });
    const [own] = await api(ada, at.at(`/automations?project_id=${secret.id}`));
    const kept = await at.rule(secret, { when: { on: 'entered', states: [secret.states['In Review']] }, then: [{ do: 'comment', text: 'Look at it' }] });
    await api(ada, `/api/projects/${secret.id}`, { lead_id: lin.id }, 'PATCH');
    await api(ada, at.at('/project-members'), { project_id: secret.id, user_id: lin.id, role: 'member' });
    const asked = async () => {
      const mine = await at.task(secret);
      await move(mine.id, secret.states['In Review']);
      return all(`SELECT 1 FROM task_relations WHERE related_task_id = ?`, mine.id).length;
    };
    assert.equal(await asked(), 1);
    await api(ada, `/api/projects/${secret.id}`, { visibility: 'public' }, 'PATCH');
    const wide = all<any>(`SELECT * FROM automations WHERE workspace_id = ? AND project_id IS NULL`, at.ws)[0];
    assert.deepEqual([row('automations', own.id).enabled, row('automations', own.id).paused_reason], [0, `same:${wide.name}`]);
    assert.equal(row('automations', kept.id).enabled, 1, 'only what says the same');
    assert.equal(await asked(), 1);
    await api(ada, `/api/automations/${own.id}`, { enabled: 1 }, 'PATCH');
    assert.equal(await asked(), 2, 'unless somebody wants both');
  });

  it('is one of its own where the others have theirs', async () => {
    const at = await workspace('From before');
    const [starter] = await api(ada, at.at('/projects'));
    run(`UPDATE automations SET project_id = ? WHERE workspace_id = ?`, starter.id, at.ws);
    const next = await at.project('Next');
    assert.equal((await api(ada, at.at(`/automations?project_id=${next.id}`))).length, 1);
  });

  it('is no review rule again where each project had its own and they were deleted', async () => {
    const at = await workspace('Said no');
    const rules = () => all<any>(`SELECT id, project_id FROM automations WHERE workspace_id = ? AND deleted_at IS NULL`, at.ws);
    const [starter] = await api(ada, at.at('/projects'));
    run(`UPDATE automations SET project_id = ? WHERE workspace_id = ?`, starter.id, at.ws);
    await api(ada, `/api/projects/${starter.id}`, undefined, 'DELETE');
    const one = await at.project('One');
    assert.equal(rules().length, 1, 'one that went with its project was not deleted by anybody');

    run(`UPDATE automations SET project_id = ? WHERE id = ?`, one.id, rules()[0].id);
    const two = await at.project('Two');
    assert.deepEqual(rules().map((rule) => rule.project_id).sort(), [one.id, two.id].sort());
    for (const rule of rules()) await api(ada, `/api/automations/${rule.id}`, undefined, 'DELETE');
    const templates = () => get<any>(`SELECT count(*) AS n FROM templates WHERE workspace_id = ?`, at.ws).n;
    const had = templates();
    await at.project('Three');
    await at.project('Quiet', { visibility: 'private' });
    assert.deepEqual([rules().length, templates()], [0, had]);

    // As a version before rules had a definition wrote them, waiting in a column that is called something else by now.
    for (const p of [one, two]) {
      const { id, definition } = get<any>(`SELECT id, definition FROM automations WHERE project_id = ?`, p.id);
      const { when, then } = JSON.parse(definition);
      run(`UPDATE automations SET definition = NULL, trigger_kind = 'state_entered', trigger_state_id = ?, template_id = ?, recipients = '[{"kind":"lead"}]' WHERE id = ?`,
        when.states[0], then[0].template, id);
      run(`UPDATE states SET name = 'To Be Reviewed' WHERE id = ?`, when.states[0]);
    }
    await at.project('Four');
    assert.deepEqual([rules().length, templates()], [0, had]);
  });

  it('is no copy of a label the workspace has', async () => {
    const at = await workspace('Words');
    await at.make('labels', { project_id: null, name: 'BUG', applies_to: 'all' });
    await at.make('labels', { project_id: null, name: 'Feature', applies_to: 'pages' });
    const one = await at.project('One');
    assert.deepEqual(Object.keys(one.labels).sort(), ['documentation', 'feature', 'improvement'].map((name) => Object.keys(one.labels).find((key) => key.toLowerCase() === name)!).sort());
    assert.equal(Object.keys(one.labels).length, 3, 'one for pages only is not one for tasks');
  });
});

describe('merging labels', () => {
  const bug = (p: Project) => p.labels.Bug ?? p.labels.bug;

  it('makes one of ten, everywhere they are named, without anybody having touched a task — and back', async () => {
    const at = await workspace('Labels');
    const [one, two] = [await at.project('One'), await at.project('Two')];
    const secret = await at.project('Secret', { visibility: 'private' }, lin);
    await api(ada, `/api/labels/${bug(two)}`, { color: '#123456' }, 'PATCH');
    const tasks = [await at.task(one, { labels: [bug(one), one.labels.feature ?? one.labels.Feature] }), await at.task(two, { labels: [bug(two)] }), await at.task(two, { labels: [bug(two)] }), await at.task(two, { labels: [bug(two)] })];
    const binned = await at.task(two, { labels: [bug(two)] });
    await api(ada, `/api/tasks/${binned.id}`, undefined, 'DELETE');
    const hidden = await at.task(secret, { labels: [bug(secret)] }, lin);
    const page = await at.make('pages', { project_id: one.id, title: 'Known bugs', labels: [bug(one)] });
    const template = await at.make('templates', { project_id: two.id, name: 'Report', title: 'Report', kind: 'bug', labels: [bug(two)] });
    const view = await at.make('views', { project_id: one.id, name: 'Bugs', filters: { label: [bug(one)], not: { label: [bug(two)] } } });
    const inOne = await at.rule(one, { when: { on: 'changed', field: 'labels', to: [bug(one)] }, if: [{ label: [bug(one)] }], then: [{ do: 'label', add: [bug(one)] }, { do: 'priority', to: 'high' }] });
    const wide = await at.rule(null, { when: { on: 'created' }, then: [{ do: 'label', add: [bug(two)] }] }, { enabled: false });
    await at.make('views', { project_id: null, name: 'Mine', shared: 0, filters: { label: [bug(one)] } }, lin);
    await at.rule(secret, { when: { on: 'created' }, then: [{ do: 'label', add: [bug(secret)] }] }, {}, lin);
    await api(lin, `/api/projects/${secret.id}/let-in`, { rule_id: wide.id, allow: true, saved_at: wide.saved_at });
    run(`UPDATE tasks SET updated_at = 5, touched_at = 6 WHERE id = ?`, tasks[0].id);
    const news = () => get<any>(`SELECT (SELECT count(*) FROM activities) + (SELECT count(*) FROM notifications) + (SELECT count(*) FROM automation_runs) AS n`).n;
    const before = news();

    const { groups, last } = await api(ada, at.at('/labels/merge'), {});
    assert.equal(last, null);
    const group = groups.find((entry: any) => entry.key === 'bug');
    assert.deepEqual([group.labels.length, group.tasks, group.pages, group.color, group.shared], [3, 4, 1, '#123456', false], 'the starter project’s, One’s and Two’s');
    assert.deepEqual([group.rules, group.views, group.templates], [2, 1, 1], 'and what names it: not the view somebody keeps to themselves, and nothing of a project the asker cannot open');
    assert.ok(!JSON.stringify(groups).includes('Secret'), 'a project the asker cannot open is not named');
    assert.equal(row('labels', bug(one)).deleted_at, null, 'and nothing was changed by looking');
    assert.equal((await raw(ada, at.at('/labels/merge'), { dry_run: false })).status, 400, 'nor by saying nothing');

    const done = await api(ada, at.at('/labels/merge'), { names: ['bug'], dry_run: false });
    assert.deepEqual([done.labels, done.into, done.tasks, done.pages], [3, 1, 4, 1], 'the numbers of the preview, the one in the trash uncounted');
    const [kept] = all<any>(`SELECT * FROM labels WHERE workspace_id = ? AND project_id IS NULL AND deleted_at IS NULL`, at.ws);
    assert.deepEqual([kept.color, kept.applies_to], ['#123456', 'all']);
    assert.deepEqual(labelsOf('tasks', tasks[0].id), [kept.id, one.labels.feature ?? one.labels.Feature]);
    assert.deepEqual([labelsOf('tasks', tasks[1].id), labelsOf('pages', page.id), labelsOf('templates', template.id)], [[kept.id], [kept.id], [kept.id]]);
    assert.deepEqual(labelsOf('tasks', hidden.id), [bug(secret)], 'the private project keeps its own');
    assert.ok(row('tasks', binned.id).deleted_at, 'a task in the trash stays there');
    assert.deepEqual(labelsOf('tasks', binned.id), [kept.id], 'and comes back with the label there is');
    assert.deepEqual(JSON.parse(row('views', view.id).filters), { label: [kept.id], not: { label: [kept.id] } });
    const says = definitionIn(inOne.id);
    assert.deepEqual([says.when, says.if, says.then[0]], [{ on: 'changed', field: 'labels', to: [kept.id] }, [{ label: [kept.id] }], { do: 'label', add: [kept.id] }]);
    assert.equal(row('automations', inOne.id).paused_reason, null);
    assert.ok(row('labels', bug(one)).deleted_at, 'the old ones are in the trash');
    assert.deepEqual([row('tasks', tasks[0].id).updated_at, row('tasks', tasks[0].id).touched_at], [5, 6]);
    assert.equal(news(), before, 'nobody was told, nothing ran, no history was written');
    const letIn = await api(lin, `/api/projects/${secret.id}/let-in`);
    assert.equal(letIn.find((entry: any) => entry.rule.id === wide.id).let_in, true, 'it says what it said');

    // Work goes on, and then somebody wants the ten back.
    const since = await at.task(two, { labels: [kept.id] });
    assert.equal((await raw(lin, at.at(`/labels/merge/${done.id}/undo`), {})).status, 403, 'not anybody’s to take back');
    assert.equal((await api(ada, at.at('/labels/merge'), {})).last.id, done.id);
    const undone = await api(ada, at.at(`/labels/merge/${done.id}/undo`), {});
    assert.deepEqual([undone.labels, undone.left], [3, []]);
    assert.deepEqual(labelsOf('tasks', tasks[0].id), [bug(one), one.labels.feature ?? one.labels.Feature]);
    assert.deepEqual([labelsOf('tasks', since.id), labelsOf('templates', template.id), labelsOf('pages', page.id)], [[bug(two)], [bug(two)], [bug(one)]]);
    assert.deepEqual(definitionIn(inOne.id).then[0], { do: 'label', add: [bug(one)] });
    assert.deepEqual(JSON.parse(row('views', view.id).filters), { label: [bug(one)], not: { label: [bug(two)] } });
    assert.ok(row('labels', kept.id).deleted_at, 'nothing wears the one any more');
    assert.equal((await raw(ada, at.at(`/labels/merge/${done.id}/undo`), {})).status, 404, 'once');
  });

  it('uses the one the workspace has, and is asked for by somebody inside a private project', async () => {
    const at = await workspace('Inside');
    const secret = await at.project('Secret', { visibility: 'private' }, lin);
    const topic = await at.make('labels', { project_id: null, name: 'bug', applies_to: 'pages', color: '#111111' });
    const mine = await at.task(secret, { labels: [bug(secret)] }, lin);
    const { groups } = await api(lin, at.at('/labels/merge'), {});
    const group = groups.find((entry: any) => entry.key === 'bug');
    assert.deepEqual([group.shared, group.projects.map((project: any) => project.name).includes('Secret')], [true, true]);
    await api(lin, at.at('/labels/merge'), { ids: [bug(secret)], dry_run: false });
    assert.deepEqual(labelsOf('tasks', mine.id), [topic.id]);
    assert.equal(row('labels', topic.id).applies_to, 'all', 'it is on tasks now, so it may be');
  });

  it('gives a device that was away the label there is now', async () => {
    const at = await workspace('Away');
    const one = await at.project('One');
    const mine = await at.task(one);
    const { id } = await api(ada, at.at('/labels/merge'), { ids: [bug(one)], dry_run: false });
    const [kept] = all<any>(`SELECT id FROM labels WHERE workspace_id = ? AND project_id IS NULL AND deleted_at IS NULL`, at.ws);
    const answer = await api(lin, '/api/sync/push', {
      workspaceId: at.ws, clientId: 'phone',
      mutations: [{ id: 'm1', entity: 'task', entityId: mine.id, op: 'upsert', patch: { labels: [bug(one)] }, hlc: new Clock('phone').now() }],
    });
    assert.deepEqual(answer.rejected, []);
    assert.deepEqual(labelsOf('tasks', mine.id), [kept.id]);
    await api(ada, at.at(`/labels/merge/${id}/undo`), {});
    assert.deepEqual(labelsOf('tasks', mine.id), [bug(one)]);
  });
});

describe('one rule in place of several', () => {
  /** Three projects from before, each with its own copy of the rule and its template. */
  async function older(name: string) {
    const at = await workspace(name);
    run(`UPDATE automations SET deleted_at = 1 WHERE workspace_id = ?`, at.ws);
    const own = async (p: Project, extra: Record<string, unknown> = {}, text = 'Look at it', who = ada) => {
      const template = await at.make('templates', { project_id: p.id, name: 'Feedback', title: 'Feedback: {title}', description: text, kind: 'feedback', subtasks: ['a', 'b'], as_subtasks: 0 }, who);
      return at.make('automations', {
        project_id: p.id, name: 'Ask', trigger_kind: 'state_entered', trigger_state_id: p.states['In Review'], template_id: template.id,
        recipients: [{ kind: 'lead' }], ...extra,
      }, who);
    };
    const projects = [await at.project('One'), await at.project('Two'), await at.project('Three')];
    return { ...at, own, projects };
  }

  it('is offered to administrators, says which projects it leaves out, and switches nothing on', async () => {
    const at = await older('Same');
    const [one, two, three] = at.projects;
    const rules = [await at.own(one, { once: 1 }), await at.own(two, { once: 1 })];
    const off = await at.own(three, { once: 1, enabled: 0 });
    const other = await at.project('Other');
    const different = await at.own(other, { once: 1 }, 'Look at it twice');
    const secret = await at.project('Secret', { visibility: 'private' }, lin);
    await at.own(secret, { once: 1 }, undefined, lin);
    const seen = await at.task(two);
    await api(ada, `/api/projects/${two.id}`, { lead_id: lin.id }, 'PATCH');
    await move(seen.id, two.states['In Review']);

    assert.deepEqual(await api(lin, at.at('/rules/same')), [], 'not everybody’s to decide');
    const [group, ...more] = await api(ada, at.at('/rules/same'));
    assert.equal(more.length, 0);
    assert.deepEqual(group.rules.map((entry: any) => entry.id), rules.map((entry) => entry.id));
    const [starter] = await api(ada, at.at('/projects'));
    assert.deepEqual(group.except.map((project: any) => project.name).sort(), [starter.name, 'Other', 'Three'].sort());
    assert.ok(!JSON.stringify(group).includes('Secret'));

    await api(ada, `/api/automations/${rules[0].id}`, { name: 'Ask nicely' }, 'PATCH');
    const answer = await api(ada, at.at('/rules/same'), { rules: rules.map((entry) => entry.id) });
    assert.deepEqual([answer.replaced.length, answer.templates], [2, 2]);
    assert.equal((await raw(ada, at.at('/rules/same'), { rules: rules.map((entry) => entry.id) })).status, 409);
    assert.equal(answer.rule.project_id, null);
    assert.equal(row('automations', off.id).enabled, 0);
    assert.equal(row('automations', different.id).enabled, 1);

    const filed = (id: string) => all<any>(`SELECT t.* FROM tasks t JOIN task_relations r ON r.task_id = t.id WHERE r.related_task_id = ?`, id);
    const lead = (p: Project) => api(ada, `/api/projects/${p.id}`, { lead_id: lin.id }, 'PATCH');
    for (const p of [one, three]) await lead(p);
    const [fresh, there] = [await at.task(one), await at.task(three)];
    await move(fresh.id, one.states['In Review']);
    await move(there.id, three.states['In Review']);
    assert.equal(filed(fresh.id).length, 1);
    assert.equal(filed(there.id).length, 0, 'it was off here');
    await move(seen.id, two.states['In Progress']);
    await move(seen.id, two.states['In Review']);
    assert.equal(filed(seen.id).length, 1, '“once” counts what the old rule did');

    // One press each from the list of deleted ones, or all of it at once.
    const deleted = await api(ada, at.at('/rules/deleted'));
    const back = deleted.find((entry: any) => entry.id === rules[1].id);
    assert.ok(back.version);
    assert.equal((await api(ada, at.at('/rules/same/undo'), { rule: answer.rule.id, replaced: answer.replaced })).back, 2);
    assert.ok(row('automations', answer.rule.id).deleted_at);
    const again = rules.map((entry) => row('automations', entry.id));
    assert.deepEqual(again.map((entry) => [entry.deleted_at, entry.enabled, entry.project_id]), [[null, 1, one.id], [null, 1, two.id]]);
    const next = await at.task(one);
    await move(next.id, one.states['In Review']);
    assert.equal(filed(next.id).length, 1);
  });

  it('takes a rule that differs in one word for a different rule', async () => {
    const at = await older('Differs');
    const [one, two] = at.projects;
    await at.own(one);
    await at.own(two, { recipients: [{ kind: 'assignees' }] });
    assert.deepEqual(await api(ada, at.at('/rules/same')), []);
  });

  it('takes one that asks for a “no” for a different rule, and one that says what goes without saying for the same', async () => {
    const at = await older('A no');
    const [one, two, three] = at.projects;
    const lower = (p: Project, only: RuleDefinition['if'][number]) => at.rule(p, { when: { on: 'commented' }, if: [{ priority: ['high'], ...only }], then: [{ do: 'priority', to: 'low' }] });
    const [plain, , same] = [await lower(one, {}), await lower(two, { in_review: false }), await lower(three, {})];
    const groups = await api(ada, at.at('/rules/same'));
    assert.deepEqual(groups.map((group: any) => group.rules.map((entry: any) => entry.id)), [[plain.id, same.id]]);
  });
});

/** One rule for every kind of step there is, and what each names. */
async function everyStep(at: Awaited<ReturnType<typeof workspace>>, p: Project, elsewhere: Project) {
  const template = await at.make('templates', { project_id: p.id, name: 'Own', title: 'Own', kind: 'task', labels: [Object.values(p.labels)[0]] });
  const shared = await at.make('templates', { project_id: null, name: 'Shared', title: 'Shared', kind: 'task' });
  const hook = await at.make('webhooks', { project_id: null, name: 'Chat', url: 'https://example.com/hook', direction: 'out' });
  const [label] = Object.values(p.labels);
  const who = [{ kind: 'user' as const, ref: lin.id }, { kind: 'lead' as const }];
  const steps: Record<RuleStep['do'], RuleStep> = {
    move: { do: 'move', project: null, state: p.states.Done },
    assign: { do: 'assign', how: 'if_nobody', who },
    review: { do: 'review', who },
    priority: { do: 'priority', to: 'high' },
    due: { do: 'due', in_days: 3 },
    label: { do: 'label', add: [label], remove: [Object.values(p.labels)[1]] },
    label_prefix: { do: 'label_prefix' },
    archive: { do: 'archive' },
    finish_subtasks: { do: 'finish_subtasks' },
    comment: { do: 'comment', text: 'Seen {title}' },
    tell: { do: 'tell', who, text: 'Look at {title}' },
    file: { do: 'file', template: template.id, who, each: true, link: 'relates_to' },
    task: { do: 'task', project: p.id, title: 'Next', who },
    send: { do: 'send', hook: hook.id, text: 'Hello' },
    set: { do: 'set', patch: { labels: [label] } },
  };
  assert.deepEqual(Object.keys(steps).sort(), [...RULE_ACTIONS].sort(), 'a new kind of step is carried too, or this says so');
  const rules: Record<string, any> = {};
  for (const [name, step] of Object.entries(steps)) {
    rules[name] = await at.rule(p, { when: { on: 'entered', states: [p.states['In Review']] }, if: [{ label: [label], state: [p.states['In Review']] }], then: [step] }, { name });
  }
  rules.shared = await at.rule(p, { when: { on: 'created' }, then: [{ do: 'file', template: shared.id, who }] }, { name: 'shared' });
  rules.away = await at.rule(p, { when: { on: 'created' }, then: [{ do: 'move', project: elsewhere.id, state: elsewhere.states.Todo }] }, { name: 'away' });
  rules.button = await at.rule(p, { when: { on: 'button', icon: '✅', ask: [{ id: 'who', kind: 'person', label: 'Who?' }] }, then: [{ do: 'move', state: p.states.Todo }, { do: 'assign', how: 'add', who: [{ kind: 'answer', ref: 'who' }] }] }, { name: 'button' });
  rules.flat = await at.make('automations', { project_id: p.id, name: 'flat', trigger_kind: 'state_entered', trigger_state_id: p.states.Done, action_kind: 'set_fields', action_patch: { add_labels: [label], assignees: [lin.id] } });
  rules.overdue = await at.rule(p, { when: { on: 'due', days: 1 }, then: [{ do: 'priority', to: 'urgent' }] }, { name: 'overdue' });
  const view = await at.make('views', { project_id: p.id, name: 'Mine', filters: { state: [p.states.Todo], label: [label] } });
  return { rules, template, shared, hook, view, label, steps };
}

describe('a copy of a project', () => {
  it('keeps every kind of step, each pointing at what is the copy’s own', async () => {
    const at = await workspace('Copies');
    const [source, elsewhere] = [await at.project('Source'), await at.project('Elsewhere')];
    const wide = await at.make('labels', { project_id: null, name: 'Customer', applies_to: 'all' });
    await at.task(source, { title: 'Late', due_date: '2020-01-01', labels: [Object.values(source.labels)[0], wide.id] });
    const { rules, label, shared, template } = await everyStep(at, source, elsewhere);
    const lost = await at.make('cycles', { project_id: source.id, name: 'Sprint 1', start_date: '2030-01-01', end_date: '2030-01-14' });
    await at.rule(source, { when: { on: 'created' }, if: [{ cycle: [lost.id] }], then: [{ do: 'archive' }] }, { name: 'cycled' });
    const off = await at.rule(source, { when: { on: 'created' }, then: [{ do: 'archive' }] }, { name: 'off', enabled: false });

    const made = await api(ada, at.at(`/projects/${source.id}/copy`), { name: 'Copy', include: { automations: true, tasks: true, views: true, pages: true } });
    assert.deepEqual(made.off, [{ rule: 'cycled', kind: 'cycle', name: 'Sprint 1' }], 'a cycle belongs to the project that ran it');
    const copy = await at.load(made.project.id);
    const theirs = Object.fromEntries((await api(ada, at.at(`/automations?project_id=${copy.id}`))).map((rule: any) => [rule.name, rule]));
    assert.deepEqual(Object.keys(theirs).sort(), [...Object.keys(rules), 'cycled', 'off'].sort());
    const itself = JSON.stringify(Object.values(theirs).map((rule: any) => ({ ...rule, definition: rule.name === 'cycled' ? null : { ...rule.definition, names: null } })));
    for (const [name, id] of [...Object.entries(source.states), ...Object.entries(source.labels), ['project', source.id], ['template', template.id]]) {
      assert.ok(!itself.includes(id), `nothing of the copy names the source’s ${name}`);
    }
    const mine = copy.labels[Object.entries(source.labels).find(([, id]) => id === label)![0]];
    const step = (name: string) => theirs[name].definition.then[0];
    assert.equal(step('move').state, copy.states.Done);
    assert.deepEqual(step('label').add, [mine]);
    assert.deepEqual(step('set').patch, { labels: [mine] });
    assert.equal(step('task').project, copy.id);
    assert.equal(row('templates', step('file').template).project_id, copy.id);
    assert.deepEqual(labelsOf('templates', step('file').template), [mine]);
    assert.equal(step('shared').template, shared.id, 'the workspace’s template stays the one it is');
    assert.deepEqual([step('away').project, step('away').state], [elsewhere.id, elsewhere.states.Todo], 'and so does another project');
    assert.deepEqual(theirs.flat.definition.then, [{ do: 'label', add: [mine] }, { do: 'assign', how: 'add', who: [{ kind: 'user', ref: lin.id }] }]);
    assert.deepEqual(theirs.button.definition.when.ask, [{ id: 'who', kind: 'person', label: 'Who?' }]);
    assert.deepEqual(theirs.move.definition.if, [{ label: [mine], state: [copy.states['In Review']] }]);
    assert.deepEqual([theirs.off.enabled, theirs.off.paused_reason, row('automations', off.id).enabled], [0, null, 0]);
    assert.deepEqual([theirs.cycled.enabled, theirs.cycled.paused_reason], [0, 'gone:cycle:Sprint 1']);

    const [view] = await api(ada, at.at(`/views?project_id=${copy.id}`));
    assert.deepEqual(view.filters, { state: [copy.states.Todo], label: [mine] });
    const [task] = await api(ada, at.at(`/tasks?project_id=${copy.id}`));
    assert.deepEqual(task.labels, [mine, wide.id], 'the workspace’s label is not lost on the way');

    // Old work that came along is not work that has just become late.
    sweep();
    assert.equal(row('tasks', task.id).priority, 'none');
  });

  it('gives whoever copies no more than they may', async () => {
    const at = await workspace('Rights');
    const source = await at.project('Source');
    const hook = await at.make('webhooks', { project_id: null, name: 'Chat', url: 'https://example.com/hook', direction: 'out' });
    await at.rule(source, { when: { on: 'created' }, then: [{ do: 'send', hook: hook.id, text: 'x' }] }, { name: 'Sends' });
    const secret = await at.project('Hush hush', { visibility: 'private' });
    await at.rule(source, { when: { on: 'created' }, then: [{ do: 'move', project: secret.id }] }, { name: 'Moves' });
    const made = await api(lin, at.at(`/projects/${source.id}/copy`), { name: 'Copy', include: { automations: true } });
    assert.deepEqual(made.off.sort((a: any, b: any) => (a.rule < b.rule ? -1 : 1)), [{ rule: 'Moves', kind: 'project', name: '' }, { rule: 'Sends', kind: 'rights', name: '' }]);
    const sends = (await api(lin, at.at(`/automations?project_id=${made.project.id}`))).find((rule: any) => rule.name === 'Sends');
    assert.deepEqual([sends.enabled, sends.paused_reason, sends.created_by, sends.saved_by], [0, 'rights', lin.id, lin.id]);
    assert.equal((await raw(lin, `/api/automations/${sends.id}`, { enabled: 1 }, 'PATCH')).status, 400, 'nor by switching it on');
    await api(ada, `/api/automations/${sends.id}`, { enabled: 1 }, 'PATCH');
    const now = row('automations', sends.id);
    assert.deepEqual([now.enabled, now.paused_reason, now.saved_by, now.saved_role], [1, null, ada.id, 'owner'], 'whoever may has said so, and it is theirs');
  });

  it('wears the workspace’s label where the source had its own by that name', async () => {
    const at = await workspace('One word');
    const source = await at.project('Source');
    const [name, own] = Object.entries(source.labels)[0];
    const wide = await at.make('labels', { project_id: null, name: name.toUpperCase(), applies_to: 'tasks' });
    await at.task(source, { labels: [own] });
    const made = await api(ada, at.at(`/projects/${source.id}/copy`), { name: 'Copy', include: { tasks: true } });
    const copy = await at.load(made.project.id);
    assert.equal(copy.labels[name], undefined);
    assert.deepEqual((await api(ada, at.at(`/tasks?project_id=${copy.id}`)))[0].labels, [wide.id]);
  });
});

describe('a file of a project, and of a workspace', () => {
  it('brings a project’s rules back, and says which cannot work here', async () => {
    const at = await workspace('Files');
    const [source, elsewhere] = [await at.project('Source'), await at.project('Elsewhere')];
    const wide = await at.make('labels', { project_id: null, name: 'Customer', applies_to: 'all' });
    await at.task(source, { labels: [Object.values(source.labels)[0], wide.id] });
    const { rules } = await everyStep(at, source, elsewhere);
    const document = await api(ada, at.at(`/projects/${source.id}/export`));
    assert.ok(!JSON.stringify(document.automations).includes('saved_by'));

    const other = await workspace('Elsewhere entirely');
    const made = await api(ada, other.at('/import/json'), { document });
    assert.deepEqual(made.off.sort((a: any, b: any) => (a.rule < b.rule ? -1 : 1)), [
      { rule: 'away', kind: 'project', name: 'Elsewhere' }, { rule: 'send', kind: 'webhook', name: 'Chat' },
    ]);
    const here = await other.load(made.project.id);
    const theirs = Object.fromEntries((await api(ada, other.at(`/automations?project_id=${here.id}`))).map((rule: any) => [rule.name, rule]));
    assert.deepEqual(Object.keys(theirs).sort(), Object.keys(rules).sort());
    for (const [name, rule] of Object.entries<any>(theirs)) {
      const whole = name !== 'away' && name !== 'send';
      assert.equal(rule.enabled, whole ? 1 : 0, name);
      if (!whole) continue;
      for (const id of [...Object.values(source.states), ...Object.values(source.labels), source.id]) assert.ok(!JSON.stringify(rule.definition).includes(id), name);
    }
    assert.equal(theirs.send.paused_reason, 'gone:webhook:Chat');
    assert.equal(row('templates', theirs.shared.definition.then[0].template).project_id, here.id, 'the workspace’s template lands as the project’s own');
    assert.equal((await api(ada, other.at(`/tasks?project_id=${here.id}`)))[0].labels.length, 2, 'with the label of the workspace it came from');
    assert.equal((await api(ada, other.at(`/views?project_id=${here.id}`))).length, 1);

    // Read into the project it made, the same file is an update and not a second set of rules.
    const count = () => get<any>(`SELECT count(*) AS n FROM automations WHERE project_id = ? AND deleted_at IS NULL`, here.id).n;
    const before = count();
    await api(ada, other.at('/import/json'), { document, project_id: here.id });
    assert.equal(count(), before);
  });

  it('reads one from before rules were definitions, and leaves nobody’s rule half read', async () => {
    const at = await workspace('Old files');
    const source = await at.project('Source');
    const document = await api(ada, at.at(`/projects/${source.id}/export`));
    document.automations = [
      { id: 'r1', name: 'Priority', enabled: 1, trigger_kind: 'task_created', action_kind: 'set_fields', action_patch: '{"priority":"high"}', template_id: '' },
      { id: 'r2', name: 'Lin', enabled: 1, trigger_kind: 'task_created', action_kind: 'set_fields', action_patch: '{"assignees":["stranger"]}', template_id: '' },
      { id: 'r3', name: 'No template', enabled: 1, trigger_kind: 'task_created', template_id: '', recipients: '[{"kind":"lead"}]' },
      { id: 'r4', name: 'From the future', definition: { v: 99, when: { on: 'dreamt' }, then: [] } },
    ];
    document.people.push({ id: 'stranger', name: 'Stranger', email: 'who@example.com' });
    const made = await api(ada, at.at('/import/json'), { document });
    assert.deepEqual(made.off, [
      { rule: 'Lin', kind: 'user', name: 'Stranger' }, { rule: 'No template', kind: 'incomplete', name: '' }, { rule: 'From the future', kind: 'unreadable', name: '' },
    ]);
  });

  it('carries the rules, buttons and templates of the whole workspace', async () => {
    const at = await workspace('Whole');
    const [first, last] = [await at.project('First'), await at.project('Last')];
    const secret = await at.project('Secret', { visibility: 'private' });
    await at.rule(first, { when: { on: 'created' }, then: [{ do: 'move', project: last.id, state: last.states.Done }] }, { name: 'Into the next one' });
    const wide = await at.rule(null, { when: { on: 'waiting', states: [last.states['In Review']], days: 3 }, then: [{ do: 'tell', who: [{ kind: 'lead' }], text: 'Still here' }] }, { name: 'Waits' });
    await api(ada, `/api/projects/${secret.id}/let-in`, { rule_id: wide.id, allow: true, saved_at: wide.saved_at });
    const document = await api(ada, at.at('/export'));
    const made = await api(ada, '/api/import/workspace', { document });
    assert.deepEqual(made.off, []);
    const there = made.workspace.id;
    const rules = all<any>(`SELECT * FROM automations WHERE workspace_id = ? AND deleted_at IS NULL`, there);
    const named = (table: string, name: string) => get<any>(`SELECT * FROM ${table} WHERE workspace_id = ? AND name = ? AND deleted_at IS NULL`, there, name);
    const into = named('projects', 'Last');
    const moves = JSON.parse(rules.find((rule) => rule.name === 'Into the next one').definition).then[0];
    assert.equal(moves.project, into.id, 'a project that comes later in the file');
    assert.equal(row('states', moves.state).project_id, into.id);
    const waits = rules.find((rule) => rule.name === 'Waits');
    assert.equal(waits.project_id, null);
    assert.equal(row('states', JSON.parse(waits.definition).when.states[0]).project_id, into.id);
    const review = rules.find((rule) => !rule.project_id && rule.name !== 'Waits');
    assert.equal(row('templates', JSON.parse(review.definition).then[0].template).workspace_id, there);
    const let_in = JSON.parse(named('projects', 'Secret').rules_let_in);
    assert.deepEqual(let_in.map((entry: any) => [entry.rule, entry.saved_at]), [[waits.id, waits.saved_at]]);
  });
});

describe('a column, a label or a template that is about to go', () => {
  it('hands its rules to another one, and takes them back', async () => {
    const at = await workspace('Going');
    const p = await at.project('Project');
    const { 'In Review': review, Done: done, Todo: todo } = p.states;
    const watches = await at.rule(p, { when: { on: 'entered', states: [review] }, if: [{ state: [review] }], then: [{ do: 'priority', to: 'high' }] }, { name: 'Watches' });
    const both = await at.rule(p, { when: { on: 'entered', states: [review, done] }, then: [{ do: 'priority', to: 'low' }] }, { name: 'Both' });
    const byName = all<any>(`SELECT * FROM automations WHERE workspace_id = ? AND project_id IS NULL`, at.ws)[0];
    const view = await at.make('views', { project_id: p.id, name: 'In review', filters: { state: [review] } });
    const answer = await api(lin, at.at('/rules/replace'), { kind: 'state', from: review, to: done });
    assert.equal(answer.changed, 2);
    assert.deepEqual([...answer.back].sort(), [watches.id, view.id].sort(), 'what named both cannot be told apart afterwards');
    assert.deepEqual([definitionIn(watches.id).when, definitionIn(watches.id).if], [{ on: 'entered', states: [done] }, [{ state: [done] }]]);
    assert.deepEqual(definitionIn(both.id).when, { on: 'entered', states: [done] });
    assert.equal(row('automations', watches.id).saved_by, lin.id, 'whoever changes a rule takes it over, and is asked what they may');
    assert.deepEqual(JSON.parse(row('automations', byName.id).definition), JSON.parse(byName.definition), 'the one that goes by the name is not about this column');
    await api(ada, `/api/states/${review}`, undefined, 'DELETE');
    assert.deepEqual([row('automations', watches.id).enabled, row('automations', watches.id).paused_reason], [1, null]);

    await api(ada, `/api/states/${review}`, { name: 'In Review' }, 'PATCH');
    await api(lin, at.at('/rules/replace'), { kind: 'state', from: done, to: review, only: answer.back });
    assert.deepEqual(definitionIn(watches.id).when, { on: 'entered', states: [review] });
    assert.deepEqual(definitionIn(both.id).when, { on: 'entered', states: [done] });
    assert.equal((await raw(ada, at.at('/rules/replace'), { kind: 'state', from: todo, to: Object.values((await at.project('Other')).states)[0] })).status, 400, 'never a column of another project');
  });

  it('leaves somebody else’s rule for the whole workspace alone, and says so', async () => {
    const at = await workspace('Not yours');
    const p = await at.project('Project');
    const own = await at.make('states', { project_id: p.id, name: 'Lab', group_key: 'started' });
    const wide = await at.rule(null, { when: { on: 'entered', states: [own.id] }, then: [{ do: 'priority', to: 'high' }] }, { name: 'Ada’s' });
    const answer = await api(lin, at.at('/rules/replace'), { kind: 'state', from: own.id, to: p.states.Done });
    assert.deepEqual([answer.changed, answer.left], [0, ['Ada’s']]);
    await api(lin, `/api/states/${own.id}`, undefined, 'DELETE');
    assert.equal(row('automations', wide.id).paused_reason, 'gone:state:Lab');
    assert.equal((await raw(ada, `/api/automations/${wide.id}`, { enabled: 1 }, 'PATCH')).status, 400, 'and it is not switched on again as it is');
  });
});
