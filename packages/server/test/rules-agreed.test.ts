/**
 * What somebody agreed to stays what it was until somebody reads the rule.
 *
 * A rule in a private project stops when its template says something else or
 * files elsewhere, and when its connection leads to another address. Three
 * things move such a rule without anybody reading it: a copy of the project, a
 * file it is read out of, and an update that writes down more than the version
 * before it did. None of them may agree in somebody's place, and none may stop
 * a rule where nothing has changed.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ada, all, api, lin, place, project, row, rule, run, runs, task, template, type Project } from './rules-kit.ts';

const { upgradeRules } = await import('../src/modules/automation/upgrade.ts');
const at = (path: string) => `/api/workspaces/${place.ws}${path}`;

/** A comment on a new task there, and what the rule makes of it. */
async function hears(projectId: string, ruleId: string): Promise<string[]> {
  const about = await api(ada, at('/tasks'), { project_id: projectId, title: 'We sell the company' });
  await api(ada, at('/comments'), { task_id: about.id, body: 'go' });
  return (runs(ruleId).at(-1).detail.skipped ?? []).map((step: any) => step.why);
}
const titlesIn = (projectId: string) => all<any>(`SELECT title FROM tasks WHERE project_id = ? AND deleted_at IS NULL`, projectId).map((one) => one.title);
const ruleIn = (projectId: string): string => all<any>(`SELECT id FROM automations WHERE project_id = ? AND deleted_at IS NULL`, projectId)[0].id;

/** A private project whose rule files into an open one and sends something on. */
async function agreed(): Promise<{ open: Project; secret: Project; theirs: any; out: any; made: any }> {
  const [open, secret] = [await project(), await project({ visibility: 'private' })];
  const theirs = await template({ name: 'More', title: 'One more task', target_project_id: open.id }, lin);
  const out = await api(ada, at('/webhooks'), { name: 'Chat', url: 'https://example.com/x', direction: 'out', events: [] });
  const made = await rule(secret, { when: { on: 'commented' }, then: [
    { do: 'file', template: theirs.id, who: [{ kind: 'user', ref: ada.id }] }, { do: 'send', hook: out.id, text: '{title}' },
  ] });
  return { open, secret, theirs, out, made };
}
const copyOf = async (p: Project) => (await api(ada, at(`/projects/${p.id}/copy`), { name: 'Next year', include: { automations: true } })).project.id;

describe('a copy of a private project', () => {
  it('has a rule that does what it did, where nothing has been changed', async () => {
    const { open, secret } = await agreed();
    const copy = await copyOf(secret);
    assert.deepEqual(await hears(copy, ruleIn(copy)), []);
    assert.deepEqual(titlesIn(open.id), ['One more task']);
  });

  it('has a rule that has stopped, where the one it is a copy of has, until somebody saves it', async () => {
    const { open, secret, theirs, out, made } = await agreed();
    await api(lin, `/api/templates/${theirs.id}`, { title: 'Seen: {title}' }, 'PATCH');
    await api(ada, `/api/webhooks/${out.id}`, { url: 'https://elsewhere.example/x' }, 'PATCH');
    assert.deepEqual(await hears(secret.id, made.id), ['template_moved', 'connection_moved']);
    const copy = await copyOf(secret);
    const theirRule = ruleIn(copy);
    assert.deepEqual(await hears(copy, theirRule), ['template_moved', 'connection_moved']);
    assert.deepEqual(titlesIn(open.id), []);
    const { name, project_id, definition, saved_at } = row(theirRule);
    await api(ada, `/api/rules/${theirRule}`, { name, project_id, definition: JSON.parse(definition), base: saved_at }, 'PUT');
    assert.deepEqual(await hears(copy, theirRule), []);
  });

  it('goes by its own template where the project had one, and stops where that had been pointed elsewhere', async () => {
    const [open, secret] = [await project(), await project({ visibility: 'private' })];
    const own = await template({ name: 'Ours', title: 'Do {title}', project_id: secret.id, target_project_id: secret.id });
    await rule(secret, { when: { on: 'commented' }, then: [{ do: 'file', template: own.id, who: [{ kind: 'user', ref: ada.id }] }] });
    const copy = await copyOf(secret);
    assert.deepEqual(await hears(copy, ruleIn(copy)), []);
    assert.deepEqual(titlesIn(copy).sort(), ['Do We sell the company', 'We sell the company']);

    await api(ada, `/api/templates/${own.id}`, { target_project_id: open.id }, 'PATCH');
    const later = await copyOf(secret);
    assert.deepEqual(await hears(later, ruleIn(later)), ['template_moved']);
    assert.deepEqual(titlesIn(open.id), []);
  });
});

describe('a private project out of a file', () => {
  it('has a rule that does what it did, and one that has stopped where that had', async () => {
    const secret = await project({ visibility: 'private' });
    const own = await template({ name: 'Ours', title: 'Do {title}', project_id: secret.id });
    await rule(secret, { when: { on: 'commented' }, then: [{ do: 'file', template: own.id, who: [{ kind: 'user', ref: ada.id }] }] });
    const read = async () => (await api(ada, at('/import/json'), { document: await api(ada, at(`/projects/${secret.id}/export`)), name: 'Read' })).project.id;
    const first = await read();
    assert.deepEqual(await hears(first, ruleIn(first)), []);
    await api(ada, `/api/templates/${own.id}`, { target_project_id: secret.id }, 'PATCH');
    const second = await read();
    assert.deepEqual(await hears(second, ruleIn(second)), ['template_moved'], 'it had not been read since');
  });
});

describe('an update', () => {
  it('writes down what a rule was not asked about before, and stops none', async () => {
    const { open, secret, theirs, out, made } = await agreed();
    const definition = JSON.parse(row(made.id).definition);
    delete definition.then[0].says;
    delete definition.then[1].leads;
    run(`UPDATE automations SET definition = ? WHERE id = ?`, JSON.stringify(definition), made.id);
    const { saved_at } = row(made.id);
    upgradeRules();
    assert.equal(row(made.id).saved_at, saved_at, 'nobody has saved it, and who let it in still does');
    assert.deepEqual(await hears(secret.id, made.id), []);
    assert.deepEqual(titlesIn(open.id), ['One more task']);
    await api(lin, `/api/templates/${theirs.id}`, { title: 'Seen: {title}' }, 'PATCH');
    await api(ada, `/api/webhooks/${out.id}`, { url: 'https://elsewhere.example/x' }, 'PATCH');
    upgradeRules();
    assert.deepEqual(await hears(secret.id, made.id), ['template_moved', 'connection_moved'], 'from then on');
  });

  it('leaves a rule from before to its own project, also where its template names that', async () => {
    const secret = await project({ visibility: 'private' });
    const own = await template({ name: 'Ours', title: 'Do {title}', project_id: secret.id, target_project_id: secret.id });
    const made = await api(ada, at('/automations'), {
      project_id: secret.id, name: 'Old', enabled: 1, trigger_kind: 'state_entered', trigger_state_id: secret.states['In Review'], template_id: own.id,
      recipients: [{ kind: 'user', ref: ada.id }], exclude_actor: 0, fan_out: 'single', link_kind: '',
    });
    const about = await task(secret, { title: 'Plan' });
    await api(ada, `/api/tasks/${about.id}`, { state_id: secret.states['In Review'] }, 'PATCH');
    assert.equal(runs(made.id).at(-1).skipped, '');
    assert.deepEqual(titlesIn(secret.id).sort(), ['Do Plan', 'Plan']);
  });
});
