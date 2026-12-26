/** What stays with its people when work is copied, counted, listed or handed on. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ada, api, get, lin, patch, place, project, pull, raw, read, row, rule, task, template, told } from './rules-kit.ts';
import { tokenOf, tool, withToken } from './doors-kit.ts';

const label = (who: any, name: string, project_id: string | null = null) => api(who, `/api/workspaces/${place.ws}/labels`, { name, project_id, color: '#888888' });

describe('what somebody else keeps to themselves', () => {
  it('a project is copied without somebody else’s private pages (older than the rules)', async () => {
    const open = await project();
    await api(ada, `/api/workspaces/${place.ws}/pages`, { project_id: open.id, title: 'My notes', content: 'Lin is to be let go in March', access: 'private' });
    assert.equal(JSON.stringify((await pull(lin)).page ?? []).includes('let go'), false);
    const copy = await api(lin, `/api/workspaces/${place.ws}/projects/${open.id}/copy`, { name: 'Copy', include: { pages: true } });
    const pages = await api(lin, `/api/workspaces/${place.ws}/pages?project_id=${copy.project.id}`);
    assert.ok(!JSON.stringify(pages).includes('let go'), JSON.stringify(pages.map((p: any) => [p.title, p.content])));
  });
  it('nor exported with them', async () => {
    const open = await project();
    await api(ada, `/api/workspaces/${place.ws}/pages`, { project_id: open.id, title: 'My notes', content: 'Lin is to be let go in April', access: 'private' });
    const file = await api(lin, `/api/workspaces/${place.ws}/projects/${open.id}/export`);
    assert.ok(!JSON.stringify(file).includes('let go'), JSON.stringify(file.pages.map((p: any) => [p.title, p.content])));
  });
  it('counts no page the reader may not open when labels are offered for merging', async () => {
    const [a] = [await label(ada, 'Granite'), await label(ada, 'granite')];
    await api(ada, `/api/workspaces/${place.ws}/pages`, { title: 'My notes', access: 'private', labels: [a.id] });
    const seen = (await api(lin, `/api/workspaces/${place.ws}/labels/merge`, {})).groups.find((group: any) => group.key === 'granite');
    assert.deepEqual([seen.pages, seen.tasks], [0, 0], JSON.stringify(seen));
  });
  it('nor tasks once they are merged', async () => {
    const secret = await project({ visibility: 'private' });
    const [a, b] = [await label(ada, 'Basalt'), await label(ada, 'basalt')];
    await task(secret, { labels: [b.id] });
    const seen = (await api(lin, `/api/workspaces/${place.ws}/labels/merge`, {})).groups.find((group: any) => group.key === 'basalt');
    const done = await api(lin, `/api/workspaces/${place.ws}/labels/merge`, { ids: [a.id], dry_run: false });
    assert.equal(done.tasks, seen.tasks, `offered as ${seen.tasks} tasks, done to ${done.tasks}`);
  });
  it('merging two labels leaves a rule for every project watching the column it watched', async () => {
    const one = await project();
    const other = await project();
    await api(ada, `/api/workspaces/${place.ws}/states`, { project_id: one.id, name: 'Legal check', group_key: 'started', sort_order: 'z' });
    await api(ada, `/api/workspaces/${place.ws}/states`, { project_id: other.id, name: 'Legal check', group_key: 'started', sort_order: 'z' });
    const of = async (p: any) => (await api(ada, `/api/workspaces/${place.ws}/states?project_id=${p.id}`)).find((s: any) => /Legal|Renamed/.test(s.name)).id;
    const l1 = await label(ada, 'Marble');
    const made = await rule(null, { when: { on: 'entered', states: [await of(one)] }, if: [{ not: { label: [l1.id] } }], then: [{ do: 'priority', to: 'urgent' }] });
    await api(lin, `/api/states/${await of(one)}`, { name: 'Renamed by Lin' }, 'PATCH');
    const first = await task(other); await patch(first.id, { state_id: await of(other) });
    assert.equal(read(first.id).priority, 'urgent', 'renaming the one it was picked from changes nothing (E28)');
    const l2 = await label(lin, 'marble');
    await task(one, { labels: [l2.id] }, lin);
    await api(lin, `/api/workspaces/${place.ws}/labels/merge`, { ids: [l1.id], dry_run: false });
    const second = await task(other); await patch(second.id, { state_id: await of(other) });
    assert.equal(read(second.id).priority, 'urgent', `its names say now ${JSON.stringify(JSON.parse(row(made.id).definition).names)}`);
  });
  it('what an assistant files from a template or a mail says that an assistant did', async () => {
    const open = await project();
    const t = await template({ project_id: null, title: 'From a template', assignees: [ada.id] });
    const token = await tokenOf(ada);
    const via = (id: string) => get<any>(`SELECT via FROM activities WHERE task_id = ? AND verb = 'created'`, id)?.via ?? null;
    const plain = await tool(token, 'create_task', { project: open.id, title: 'plain', assignees: [ada.id] });
    const filed = await tool(token, 'apply_template', { template: t.id, project: open.id });
    const byRest = (await withToken(token, `/api/templates/${t.id}/apply`, { project_id: open.id })).body;
    assert.deepEqual({ plain: via(plain.id), filed: via(filed.id), byRest: via(byRest.id), told: told(ada, 'assigned').filter((n) => n.task_id === filed.id).length },
      { plain: 'assistant', filed: 'assistant', byRest: 'api', told: 1 });
  });
  it('a rule moved out of a private project by PATCH leaves the names of its columns there', async () => {
    const secret = await project({ visibility: 'private' });
    const open = await project();
    const column = await api(ada, `/api/workspaces/${place.ws}/states`, { project_id: secret.id, name: 'Dismissals signed', group_key: 'started', sort_order: 'z' });
    const made = await rule(secret, { when: { on: 'created' }, then: [{ do: 'move', project: secret.id, state: column.id }] });
    const answer = await raw(ada, `/api/automations/${made.id}`, { project_id: open.id }, 'PATCH');
    const [seen] = (await pull(lin)).automation.filter((entry: any) => entry.id === made.id);
    assert.ok(!JSON.stringify(seen ?? null).includes('Dismissals'), `${answer.status} ${JSON.stringify(seen?.definition)}`);
  });
  it('sub-tasks in a private project are not listed under their parent (older)', async () => {
    const secret = await project({ visibility: 'private' });
    const open = await project();
    const parent = await task(open);
    await task(secret, { parent_id: parent.id, title: 'Hidden part' });
    const listed = JSON.stringify(await api(lin, `/api/tasks/${parent.id}/children`));
    const over = JSON.stringify(await tool(await tokenOf(lin), 'get_task', { task: parent.id }));
    assert.deepEqual([listed.includes('Hidden part'), over.includes('Hidden part')], [false, false]);
  });
  it('a task is not said to be there by its number (older)', async () => {
    const secret = await project({ visibility: 'private', key: 'LAYOFFS' });
    const t = await task(secret);
    const [there, not] = [await raw(lin, `/api/workspaces/${place.ws}/by-identifier/${t.identifier}`), await raw(lin, `/api/workspaces/${place.ws}/by-identifier/LAYOFFS-99`)];
    assert.equal(there.status, not.status, JSON.stringify([there.body, not.body]));
  });
  it('a private project’s rule is not named in a trail outside it', async () => {
    const secret = await project({ visibility: 'private' });
    const open = await project();
    await rule(secret, { when: { on: 'created' }, then: [{ do: 'move', project: open.id }] }, { name: 'Leak-safe name: Project Falcon intake' });
    const t = await task(secret, { title: 'x' });
    assert.equal(read(t.id).project_id, open.id);
    const trail = JSON.stringify(await api(lin, `/api/tasks/${t.id}/activity`));
    assert.ok(!trail.includes('Falcon'), trail.slice(0, 600));
  });
  it('a template that files somewhere private is refused like one that files nowhere', async () => {
    const secret = await project({ visibility: 'private' });
    const a = await template({ project_id: null, name: 'plain' });
    const b = await template({ project_id: null, name: 'into', target_project_id: secret.id });
    const [plain, into] = [await raw(lin, `/api/templates/${a.id}/apply`, {}), await raw(lin, `/api/templates/${b.id}/apply`, {})];
    assert.deepEqual([into.status, into.body.message], [plain.status, plain.body.message]);
  });
});
