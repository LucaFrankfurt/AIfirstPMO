/**
 * What somebody reads about a rule that did not do what they expected, and
 * what the builder makes of what they type.
 */
import assert from 'node:assert/strict';
import { before, beforeEach, describe, it } from 'node:test';
import type { Automation, RuleDefinition, RuleStep, Task } from '@kolibri/shared';
import { installBrowser } from './browser.ts';

installBrowser();

const { applyChanges, reset } = await import('../src/kernel/sync/store');
const { loadLocale, translate } = await import('../src/kernel/i18n/i18n');
const { pressable } = await import('../src/modules/automation/built');
const { onRuleRequest } = await import('../src/modules/automation/host-events');
const { meant } = await import('../src/modules/automation/meant');
const { inScope } = await import('../src/modules/automation/mirror');
const { reasons } = await import('../src/modules/automation/outcome');
const { suggestName } = await import('../src/modules/automation/suggest-name');

const LOCALES = ['en', 'de', 'fr'] as const;
const speaking = (locale: (typeof LOCALES)[number]) => ((key: never, vars: never) => translate(locale, key, vars)) as never;
const row = (over: Record<string, unknown>) => ({ workspace_id: 'w', created_at: 1, updated_at: 1, seq: 1, sort_order: 'V', ...over });
const rule = (then: RuleStep[], over: Partial<RuleDefinition> = {}): RuleDefinition => ({ v: 1, when: { on: 'created' }, if: [], then, options: {}, ...over });

before(async () => { for (const locale of LOCALES) await loadLocale(locale); });
beforeEach(() => {
  reset();
  const state = (id: string, project_id: string, name: string) => row({ id, project_id, name, group_key: 'started' });
  applyChanges({
    project: ['web', 'app'].map((id) => row({ id, name: id, key: id.toUpperCase(), visibility: 'public', archived: 0, is_container: 0 })),
    state: [state('w-done', 'web', 'Done'), state('a-done', 'app', 'done'), state('w-live', 'web', 'Live')],
    label: [row({ id: 'w-bug', project_id: 'web', name: 'Bug' }), row({ id: 'a-bug', project_id: 'app', name: 'Bug' })],
    user: [row({ id: 'lin', name: 'Lin' })],
  } as never);
});

describe('why a rule left a task alone', () => {
  const said = (locale: (typeof LOCALES)[number], detail: object) => reasons('conditions', detail as never, (_kind, id) => (id === 'lin' ? 'Lin' : undefined), locale, speaking(locale))[0];

  it('says what was asked for as that, and what the task had', () => {
    const detail = { missed: [{ priority: ['urgent'] }, { assignee: [''] }], had: [{ priority: ['low'] }, { assignee: ['lin'] }] };
    assert.equal(said('en', detail), 'did not fit: only if its priority is urgent (here: low); nobody is on it (here: Lin)');
    assert.equal(said('de', detail), 'passte nicht: nur wenn ihre Priorität dringend ist (hier: niedrig); niemand zuständig ist (hier: Lin)');
    assert.equal(said('fr', detail), 'ne correspondait pas : seulement si sa priorité est urgente (ici : basse); elle n’est affectée à personne (ici : Lin)');
  });

  it('reads a line from before the second half was kept', () => {
    assert.equal(said('en', { missed: [{ priority: ['urgent'] }] }), 'did not fit: only if its priority is urgent');
  });
});

describe('a name typed into a button’s question', () => {
  it('is the person it leaves, and a question where it leaves several or none', () => {
    const typed = (text: string, ...ids: string[]) => ({ who: { text, ids } });
    assert.deepEqual(meant({}, typed('Marg', 'margaret')), { answers: { who: 'margaret' }, unclear: [] });
    assert.deepEqual(meant({}, typed('a', 'ada', 'alan')).unclear, ['who']);
    assert.deepEqual(meant({}, typed('xyz')).unclear, ['who']);
    assert.deepEqual(meant({ who: 'ada' }, typed('a', 'ada', 'alan')), { answers: { who: 'ada' }, unclear: [] }, 'chosen among them');
    assert.deepEqual(meant({ who: 'ada' }, typed('Lin', 'lin')).answers, { who: 'lin' }, 'typed over');
    assert.deepEqual(meant({}, typed('  ', 'ada', 'alan')), { answers: {}, unclear: [] }, 'nothing typed is no answer');
  });
});

describe('a rule moved to another project', () => {
  it('takes the columns and labels of the same name there, and keeps what has none to say so', () => {
    const moved = inScope(rule(
      [{ do: 'move', state: 'w-done' }, { do: 'move', state: 'w-live' }, { do: 'label', add: ['w-bug'] }, { do: 'move', project: 'web', state: 'w-done' }],
      { when: { on: 'entered', states: ['w-done'] }, if: [{ label: ['w-bug'] }] },
    ), 'app');
    assert.deepEqual(moved.when, { on: 'entered', states: ['a-done'] });
    assert.deepEqual(moved.if, [{ label: ['a-bug'] }]);
    assert.deepEqual(moved.then, [
      { do: 'move', state: 'a-done' }, { do: 'move', state: 'w-live' }, { do: 'label', add: ['a-bug'] },
      // The other project's column stays the other project's.
      { do: 'move', project: 'web', state: 'w-done' },
    ]);
  });
});

describe('a name for a rule without one', () => {
  it('is what its first step does, without the words it sends', () => {
    assert.equal(suggestName(rule([{ do: 'move', state: 'w-done' }]), 'en'), 'Move it to Done');
    assert.equal(suggestName(rule([{ do: 'move', state: 'w-done' }]), 'de'), 'Nach Done verschieben');
    assert.equal(suggestName(rule([{ do: 'tell', who: [{ kind: 'lead' }], text: 'Look: now' }]), 'fr'), 'Prévenir le responsable du projet');
    assert.ok(suggestName(rule([{ do: 'comment', text: 'long '.repeat(40) }]), 'en').length <= 60);
  });
});

describe('the buttons of the task that is open', () => {
  it('are there to be pressed on it, and only while it is', () => {
    const task = row({ id: '1', identifier: 'WEB-1', title: 'x', project_id: 'web', state_id: 'w-done', assignees: [], labels: [], archived: 0 }) as unknown as Task;
    applyChanges({ task: [task], automation: [row({ id: 'r', name: 'Reject', project_id: 'web', enabled: 1, trigger_kind: 'definition', definition: rule([{ do: 'archive' }], { when: { on: 'button', icon: '🚫' } }) })] } as never);
    const asked: unknown[] = [];
    const stop = onRuleRequest((request) => { asked.push([request.open, (request as { rule: Automation }).rule.id, (request as { tasks: Task[] }).tasks.map((one) => one.id)]); });
    const [button] = pressable(task);
    assert.deepEqual([button.name, button.icon], ['Reject', '🚫']);
    button.press();
    stop();
    assert.deepEqual(asked, [['press', 'r', ['1']]]);
    assert.deepEqual(pressable(undefined), []);
  });
});
