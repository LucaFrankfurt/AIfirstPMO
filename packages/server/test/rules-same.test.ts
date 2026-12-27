/**
 * A project's own rule that rests because one for every project does the same.
 *
 * `tidy.test.ts` has the day the project is opened. This is what comes after
 * it: the project is closed again, or the other rule goes, and then the task is
 * nobody's. Its own goes on by itself, without doing again what has been done.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ada, all, api, input, lin, patch, place, project, row, rule, task, template, told, type Project } from './rules-kit.ts';

const { lookAfterRules } = await import('../src/modules/automation/engine.ts');
const { runClock } = await import('../src/modules/automation/clock.ts');

const TELL = { when: { on: 'changed', field: 'priority' }, then: [{ do: 'tell', who: [{ kind: 'user', ref: '' }], text: 'Priority of {title}' }] };
const says = (text = 'Priority of {title}') => ({ ...TELL, then: [{ do: 'tell', who: [{ kind: 'user', ref: lin.id }], text }] });
const state = (id: string) => [row(id).enabled, row(id).paused_reason];
const visible = (p: Project, visibility: string) => api(ada, `/api/projects/${p.id}`, { visibility }, 'PATCH');
const turn = (id: string, enabled: 0 | 1) => api(ada, `/api/automations/${id}`, { enabled }, 'PATCH');
const save = (id: string, definition: Record<string, unknown>) => api(ada, `/api/rules/${id}`, { ...input(null, definition), name: 'For all', base: row(id).saved_at }, 'PUT');
const [ON, RESTS] = [[1, null], [0, 'same:For all']];

/** A project that was private and has been opened, with its own rule beside the one for all. */
async function opened(definition: Record<string, unknown> = says()) {
  const p = await project({ visibility: 'private' });
  await api(ada, `/api/workspaces/${place.ws}/project-members`, { project_id: p.id, user_id: lin.id, role: 'member' });
  const own = await rule(p, definition, { name: 'Ours' });
  const wide = await rule(null, definition, { name: 'For all' });
  await visible(p, 'public');
  assert.deepEqual(state(own.id), RESTS);
  return { p, own, wide };
}
let titles = 0;
/** How often Lin hears of one change there. */
async function heard(p: Project): Promise<number> {
  const about = await task(p, { title: `Number ${++titles}` });
  await patch(about.id, { priority: 'high' });
  return told(lin).filter((notice) => notice.title === `Priority of ${about.title}`).length;
}

describe('a rule that rests because one for every project does the same', () => {
  it('goes on once the project is closed, and rests again when it is opened', async () => {
    const { p, own } = await opened();
    assert.equal(await heard(p), 1);
    await visible(p, 'private');
    assert.deepEqual([state(own.id), await heard(p)], [ON, 1]);
    await visible(p, 'public');
    assert.deepEqual([state(own.id), await heard(p)], [RESTS, 1]);
  });

  it('goes on once the other is switched off, says something else or is deleted, and rests when it is back', async () => {
    const { p, own, wide } = await opened();
    await turn(wide.id, 0);
    assert.deepEqual([state(own.id), await heard(p)], [ON, 1]);
    await turn(wide.id, 1);
    assert.deepEqual([state(own.id), await heard(p)], [RESTS, 1]);
    await save(wide.id, says('Look at {title}'));
    assert.deepEqual([state(own.id), await heard(p)], [ON, 1]);
    await save(wide.id, says());
    assert.deepEqual([state(own.id), await heard(p)], [RESTS, 1]);
    await api(ada, `/api/automations/${wide.id}`, undefined, 'DELETE');
    assert.deepEqual([state(own.id), await heard(p)], [ON, 1]);
  });

  it('is asked again when its project comes out of the trash: whether the other still does it, or does it again', async () => {
    const { p, own, wide } = await opened();
    const away = async (meanwhile: () => Promise<unknown>) => {
      await api(ada, `/api/projects/${p.id}`, undefined, 'DELETE');
      await meanwhile();
      await api(ada, `/api/projects/${p.id}`, { deleted_at: null }, 'PATCH');
      return [state(own.id), await heard(p)];
    };
    assert.deepEqual(await away(async () => {}), [RESTS, 1], 'nothing has changed');
    assert.deepEqual(await away(() => turn(wide.id, 0)), [ON, 1]);
    assert.deepEqual(await away(() => turn(wide.id, 1)), [RESTS, 1]);
    assert.deepEqual(await away(() => api(ada, `/api/automations/${wide.id}`, undefined, 'DELETE')), [ON, 1]);
  });

  it('goes on resting for another that does the same, and names that one', async () => {
    const { own, wide } = await opened();
    const second = await rule(null, says(), { name: 'Second' });
    await turn(wide.id, 0);
    assert.deepEqual(state(own.id), [0, 'same:Second']);
    await turn(second.id, 0);
    assert.deepEqual(state(own.id), ON);
  });

  it('is left alone from the day somebody has said what they want of it', async () => {
    const { p, own, wide } = await opened();
    await turn(own.id, 1);
    await turn(wide.id, 0);
    await turn(wide.id, 1);
    assert.deepEqual([state(own.id), await heard(p)], [ON, 2], 'both, as somebody wanted');
    await turn(own.id, 0);
    await turn(wide.id, 0);
    assert.deepEqual(state(own.id), [0, null], 'and off is off');
  });

  it('does not do again what the other has done', async () => {
    const { p, own, wide } = await opened({ when: { on: 'due', days: 2 }, then: [{ do: 'comment', text: 'Late' }] });
    const late = await task(p, { due_date: '2026-01-05' });
    const said = () => all(`SELECT 1 FROM comments WHERE task_id = ?`, late.id).length;
    runClock();
    assert.equal(said(), 1);
    await api(ada, `/api/automations/${wide.id}`, undefined, 'DELETE');
    assert.deepEqual(state(own.id), ON);
    runClock();
    assert.equal(said(), 1);
  });

  it('stays off, and says what it misses, where something it needs has gone meanwhile', async () => {
    const theirs = await template({ name: 'More', title: 'One more' });
    const { p, own } = await opened({ when: { on: 'commented' }, then: [{ do: 'file', template: theirs.id, who: [{ kind: 'user', ref: lin.id }] }] });
    await api(ada, `/api/templates/${theirs.id}`, undefined, 'DELETE');
    await visible(p, 'private');
    lookAfterRules();
    assert.deepEqual(state(own.id), [0, 'gone:template:More']);
  });
});
