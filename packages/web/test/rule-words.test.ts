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
const { pausedText, reasonShown } = await import('../src/modules/automation/paused');
const { suggestName } = await import('../src/modules/automation/suggest-name');
const { sayTicked, tickedTasks } = await import('../src/modules/work/ticked');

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

describe('what a row of the list says under a rule', () => {
  const REASONS = ['nobody', 'lead', 'no_connection', 'no_area', 'no_access', 'template_moved', 'connection_moved'];

  it('is why it is off, and why one that is on cannot do all of it, in each language', () => {
    assert.equal(reasonShown({ enabled: 1, paused_reason: null }), null);
    assert.equal(reasonShown({ enabled: 0, paused_reason: 'drafted' }), 'drafted');
    // Written on its row while it was off, and somebody has switched it on since.
    assert.equal(reasonShown({ enabled: 1, paused_reason: 'drafted' }), null);
    assert.equal(reasonShown({ enabled: 1, paused_reason: 'idle:lead' }), 'idle:lead');
    for (const locale of LOCALES) {
      for (const reason of REASONS) {
        const { text, waits } = pausedText(`idle:${reason}`, speaking(locale));
        assert.ok(!waits && /\. \S.*\.$/.test(text) && !text.includes('rule.idle') && !text.includes('{'), `${locale} ${reason}: ${text}`);
      }
    }
    assert.equal(pausedText('idle:no_connection', speaking('en')).text, 'It no longer does everything it says. A connection it uses is switched off.');
  });
});

describe('why a rule could not work', () => {
  it('is said in the reader’s language where the reason is a known one', () => {
    const why = (locale: (typeof LOCALES)[number], skipped: string, detail: object) => reasons(skipped, detail as never, () => undefined, locale, speaking(locale));
    const closed = { error: 'Only admin may move work into “Done”', closed: { column: 'Done', roles: ['admin'] } };
    assert.deepEqual(why('de', 'failed', closed), ['gescheitert', 'In „Done“ dürfen nur diese Rollen Arbeit schieben: Admin']);
    assert.deepEqual(why('fr', 'failed', closed), ['échec', 'Seuls ces rôles peuvent déplacer du travail dans « Done » : admin']);
    // The limit has a reason of its own, and one nobody knows stays as the server wrote it.
    assert.equal(why('de', 'limit', { error: 'More than 500 changes in one go' }).length, 1);
    assert.deepEqual(why('de', 'failed', { error: 'disk full' }), ['gescheitert', 'disk full']);
  });
});

describe('every text with a number, a name or a list in it', () => {
  it('has the same gaps in the three languages, and says vous in French', async () => {
    const [{ en }, { de }, { fr }] = await Promise.all([import('../src/kernel/i18n/locales/en'), import('../src/kernel/i18n/locales/de'), import('../src/kernel/i18n/locales/fr')]);
    const holes = (text: string) => [...new Set([...text.matchAll(/\{\w+\}/g)].map(([hole]) => hole))].sort().join();
    for (const [key, text] of Object.entries(en)) {
      for (const [locale, other] of [['de', de], ['fr', fr]] as const) assert.equal(holes((other as Record<string, string>)[key]), holes(text), `${locale} ${key}`);
    }
    // Two people talking to each other in the guide's pictures may.
    const familiar = Object.entries(fr).filter(([key, text]) => !['guide.chat.said2', 'guide.collab.commentBody'].includes(key) && /(?<!\p{L})(tu|toi|ton|tes|te|Mets|Écris)(?!\p{L})/u.test(text)).map(([key]) => key);
    assert.deepEqual(familiar, [], 'the app says vous');
  });

  it('counts days in the case the words around them ask for', () => {
    const days = (key: string, count: number) => LOCALES.map((locale) => translate(locale, key as never, { count } as never));
    assert.deepEqual(days('rule.daysIn', 1), ['day', 'Tag', 'jour']);
    assert.deepEqual(days('rule.daysIn', 3), ['days', 'Tagen', 'jours']);
    assert.deepEqual(days('rule.daysOrMoreSince', 3), ['days or more', 'Tagen oder länger', 'jours ou plus']);
    assert.equal(translate('fr', 'rule.daysIn', { count: 0 }), 'jour', 'French counts none as one');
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

describe('the buttons the search palette offers', () => {
  it('are pressed on the task that is open, or on all that are ticked, and on nothing else', () => {
    const [task, second, elsewhere] = [['1', 'web'], ['2', 'web'], ['3', 'app']].map(([id, project_id]) =>
      row({ id, identifier: `T-${id}`, title: 'x', project_id, state_id: 'w-done', assignees: [], labels: [], archived: 0 }) as unknown as Task);
    applyChanges({ task: [task, second, elsewhere], automation: [row({ id: 'r', name: 'Reject', project_id: 'web', enabled: 1, trigger_kind: 'definition', definition: rule([{ do: 'archive' }], { when: { on: 'button', icon: '🚫' } }) })] } as never);
    const asked: unknown[] = [];
    const stop = onRuleRequest((request) => { asked.push([request.open, (request as { rule: Automation }).rule.id, (request as { tasks: Task[] }).tasks.map((one) => one.id)]); });
    const [button] = pressable([task]);
    assert.deepEqual([button.name, button.icon], ['Reject', '🚫']);
    button.press();
    pressable([task, second])[0].press();
    stop();
    assert.deepEqual(asked, [['press', 'r', ['1']], ['press', 'r', ['1', '2']]]);
    assert.deepEqual([pressable([]), pressable([task, elsewhere])], [[], []], 'a button of one project is not for a task of another');
  });

  it('hears what is ticked for as long as the bar over it stands', () => {
    const end = sayTicked(['1', '2']);
    assert.deepEqual(tickedTasks(), ['1', '2']);
    const next = sayTicked(['2']);
    end();
    assert.deepEqual(tickedTasks(), ['2'], 'the end of an older selection is not the end of this one');
    next();
    assert.deepEqual(tickedTasks(), []);
  });
});
