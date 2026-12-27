/** What is said before tasks are deleted and after, with the ones that go too, and where one of those stands that came back alone. */
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { installBrowser } from './browser.ts';

installBrowser();

const { applyChanges, byId } = await import('../src/kernel/sync/store');
const { loadLocale, translate } = await import('../src/kernel/i18n/i18n');
const { deletionAsked, deletionDone } = await import('../src/modules/work/deletion');
const { topTasks } = await import('../src/modules/work/visible');

const tasks = (...ids: string[]) => ids.map((id) => byId('task', id)!);
const t = (locale: 'en' | 'de' | 'fr') => (key: Parameters<typeof translate>[1], vars?: Parameters<typeof translate>[2]) => translate(locale, key, vars);

before(async () => {
  await Promise.all([loadLocale('de'), loadLocale('fr')]);
  applyChanges({
    task: ([['top'], ['part', 'top'], ['piece', 'part'], ['filed', 'part', 1], ['alone'], ['one'], ['under', 'one']] as const)
      .map(([id, parent, archived], at) => ({ id, identifier: `WEB-${at + 1}`, title: id, parent_id: parent ?? null, archived: archived ?? 0 })),
  } as never);
});

describe('deleting one task', () => {
  it('names it, and counts what is under it at every depth', () => {
    assert.match(deletionAsked(t('en'), tasks('alone')), /^Delete WEB-5\? It can be restored/);
    assert.match(deletionAsked(t('en'), tasks('one')), /^Delete WEB-6 and its sub-task\?/);
    assert.match(deletionAsked(t('en'), tasks('top')), /^Delete WEB-1 and its 3 sub-tasks\?/, 'the one that is put away as well');
    assert.equal(deletionDone(t('en'), tasks('top')), 'WEB-1 and its 3 sub-tasks deleted');
    assert.equal(deletionDone(t('de'), tasks('one')), 'WEB-6 mit Teilaufgabe gelöscht');
  });
});

describe('deleting a selection', () => {
  it('counts the ones that were ticked and the ones that go too', () => {
    assert.doesNotMatch(deletionAsked(t('en'), tasks('alone', 'under')), /sub-task/);
    assert.match(deletionAsked(t('en'), tasks('alone', 'one')), /^Delete 2 tasks\? .* 1 sub-task of theirs goes too\.$/);
    assert.equal(deletionDone(t('en'), tasks('alone', 'one')), 'Deleted 2 tasks and 1 sub-task');
    assert.equal(deletionDone(t('de'), tasks('alone', 'top')), '2 Aufgaben gelöscht, dazu 3 Teilaufgaben');
    assert.equal(deletionDone(t('fr'), tasks('alone', 'top')), '2 tâches supprimées, avec 3 sous-tâches');
  });

  it('counts a sub-task once where it was ticked beside its task', () => {
    assert.equal(deletionDone(t('en'), tasks('top', 'part', 'one')), 'Deleted 3 tasks and 3 sub-tasks');
    assert.equal(deletionDone(t('en'), tasks('one', 'under')), 'Deleted 2 tasks');
  });
});

describe('a project’s own list and board', () => {
  const put = (id: string, parent_id: string | null, deleted_at: number | null = null) =>
    applyChanges({ task: [{ id, identifier: id, title: id, project_id: 'fair', parent_id, deleted_at }] } as never);
  const shown = () => topTasks('fair').map((task) => task.id).sort();

  it('leave a sub-task to its task, and show it while that is in the trash', () => {
    put('stand', null);
    put('booth', 'stand');
    assert.deepEqual(shown(), ['stand']);
    put('stand', null, 1);
    put('booth', 'stand', 1);
    assert.deepEqual(shown(), []);
    put('booth', 'stand');
    assert.deepEqual(shown(), ['booth'], 'brought back on its own');
    put('stand', null);
    assert.deepEqual(shown(), ['stand'], 'and it is under its task again when that is back');
  });

  it('show one whose task is in a project this person cannot open', () => {
    put('poster', 'never-seen-here');
    assert.deepEqual(shown(), ['poster', 'stand']);
  });
});
