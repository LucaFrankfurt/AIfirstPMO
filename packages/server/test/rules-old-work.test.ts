/**
 * Old work that arrives is not work that has just become late.
 *
 * An import, a copy and a private project that opens its door bring tasks that
 * were overdue long before a rule could see them. Nobody is told about them an
 * hour later. And a file read in twice brings its rules once.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ada, all, api, DAY, input, lin, place, project, row, rule, runs, task, type Project } from './rules-kit.ts';

const { runClock } = await import('../src/modules/automation/clock.ts');
const at = (path: string) => `/api/workspaces/${place.ws}${path}`;
const day = (days: number) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);
const overdue = () => rule(null, { when: { on: 'due', days: 2 }, then: [{ do: 'tell', who: [{ kind: 'user', ref: ada.id }], text: 'Late: {identifier}' }] });
/** What it has done since, one hour later. */
const did = (id: string) => { runClock(); return runs(id).filter((one) => one.skipped === '').length; };
const late = async (p: Project) => { for (let i = 0; i < 3; i++) await task(p, { due_date: day(-100 - i) }); };
const letIn = (p: Project, made: any) => api(ada, `/api/projects/${p.id}/let-in`, { rule_id: made.id, allow: true, saved_at: made.saved_at });

describe('a rule about time says nothing of old work', () => {
  it('in a private project that lets it in, and goes on from there', async () => {
    const secret = await project({ visibility: 'private' });
    await late(secret);
    const made = await overdue();
    await letIn(secret, made);
    assert.equal(did(made.id), 0);
    await task(secret, { due_date: day(-2) });
    assert.equal(did(made.id), 1);
  });

  it('in a private project that is opened to everybody', async () => {
    const [secret, inside] = [await project({ visibility: 'private' }), await project({ visibility: 'private' })];
    const made = await overdue();
    await letIn(inside, made);
    for (const p of [secret, inside]) {
      await late(p);
      await api(ada, `/api/projects/${p.id}`, { visibility: 'public' }, 'PATCH');
    }
    assert.equal(did(made.id), 3, 'only what it was already waiting for');
  });

  it('in a copy, a file or a table', async () => {
    const p = await project();
    await late(p);
    const doc = await api(ada, at(`/projects/${p.id}/export`));
    const made = await overdue();
    await api(ada, at(`/projects/${p.id}/copy`), { name: 'Copy', include: { tasks: true } });
    await api(ada, at('/import/json'), { document: doc, name: 'Read back' });
    const { created } = await api(ada, at('/import'), { project_id: p.id, csv: `Title,Due date\nFrom a table,${day(-50)}`, dry_run: false });
    assert.equal(created, 1);
    assert.equal(did(made.id), 0);
  });

  it('read into a project, and still speaks of what was there', async () => {
    const [from, into] = [await project(), await project()];
    await late(from);
    const doc = await api(ada, at(`/projects/${from.id}/export`));
    const made = await overdue();
    await task(into, { due_date: day(-3) });
    await api(ada, at('/import/json'), { document: doc, project_id: into.id });
    assert.equal(did(made.id), 1);
  });
});

describe('a file read into its project again', () => {
  const look = (text: string) => ({ when: { on: 'commented' }, then: [{ do: 'tell', who: [{ kind: 'user', ref: lin.id }], text }] });
  const there = (p: Project) => all<any>(`SELECT id, name, definition FROM automations WHERE project_id = ? AND deleted_at IS NULL ORDER BY sort_order`, p.id)
    .map((one) => [one.id, one.name, JSON.parse(one.definition).then[0].text ?? null]);

  it('leaves a rule that somebody has changed since as it is', async () => {
    const p = await project();
    const made = await rule(p, look('Look at {identifier}'), { name: 'Look' });
    const doc = await api(ada, at(`/projects/${p.id}/export`));
    await api(ada, `/api/rules/${made.id}`, { ...input(p, look('Please look at {identifier}'), { name: 'Look' }), base: row(made.id).saved_at }, 'PUT');
    const before = there(p);
    await api(ada, at('/import/json'), { document: doc, project_id: p.id });
    assert.deepEqual(there(p), before);
  });

  it('knows two of one name apart, and brings the one that is missing', async () => {
    const p = await project();
    const [first, second] = [await rule(p, look('One'), { name: 'Look' }), await rule(p, look('Two'), { name: 'Look' })];
    const doc = await api(ada, at(`/projects/${p.id}/export`));
    await api(ada, at('/import/json'), { document: doc, project_id: p.id });
    assert.equal(there(p).filter(([, name]) => name === 'Look').length, 2);
    await api(ada, `/api/automations/${first.id}`, undefined, 'DELETE');
    await api(ada, at('/import/json'), { document: doc, project_id: p.id });
    const now = there(p).filter(([, name]) => name === 'Look');
    assert.deepEqual(now.map(([, , text]) => text).sort(), ['One', 'Two']);
    assert.ok(now.some(([id]) => id === second.id), 'the one that was left is still itself');
  });
});
