/**
 * Every sentence a rule can be read out as, in the three languages.
 *
 * The clauses are written apart and put together by a program, so a mistake
 * is never where somebody would see it while writing one: "in 1 Tagen", "à le
 * responsable", "das Label bug und legal" and "the project a deleted project"
 * were all made of clauses that are fine. Everything is therefore said here
 * with nobody, one and two names, with names that are gone, and with one day
 * and several, and each line is held against the mistakes that can be told
 * without knowing the language. Whether it reads well is still for somebody
 * to read: `node --test` with KOLIBRI_SHOW_SENTENCES=1 prints all of them.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ASSIGN_HOW, FIELD_ANSWERED, FIELD_EMPTY, oneLine, PRIORITIES, RECIPIENT_KINDS, RULE_ACTIONS, RULE_FIELDS, RULE_MAKERS, RULE_MOMENTS, RULE_TRIGGERS,
  sayClosed, sayDay, sayFilters, sayRule, sayStep, sayValues, STATE_GROUPS, meetsAny,
  type NameOf, type Recipient, type RuleCondition, type RuleDefinition, type RuleStep, type RuleWhen, type Task, type ViewLookup,
} from '@kolibri/shared';

const LOCALES = ['en', 'de', 'fr'] as const;
type Locale = (typeof LOCALES)[number];

const NAMES: Record<string, string> = {
  s1: 'In Review', s2: 'Backlog', l1: 'bug', l2: 'legal', c1: 'Sprint 7', c2: 'Sprint 8', m1: 'Launch', m2: 'Billing', p1: 'Kolibri', p2: 'Website',
  ada: 'Ada', lin: 'Lin', t1: 'Feedback request', h1: 'Slack', x1: 'Design', x2: 'Support', paid: 'Paid', contact: 'Contact', size: 'Size',
};
const KINDS = { paid: 'checkbox', contact: 'person', size: 'select' } as const;
/** `gone1` and `gone2` are ids nobody can name. */
const names: NameOf = Object.assign((_kind: string, id: string) => NAMES[id], { fieldKind: (id: string) => KINDS[id as 'paid'] });
/** None, one and two of a kind, one that is gone, two that are, and one beside a real one. */
const some = (one: string, two: string): string[][] => [[one], [one, two], ['gone1'], ['gone1', 'gone2'], [one, 'gone1']];
const DAYS = [1, 2, 14];

const whens: RuleWhen[] = [
  ...RULE_TRIGGERS.filter((on) => !['entered', 'changed', 'due', 'waiting', 'quiet', 'button', 'pull_request', 'call', 'moment'].includes(on)).map((on) => ({ on }) as RuleWhen),
  { on: 'entered' }, ...some('s1', 's2').map((states) => ({ on: 'entered' as const, states })),
  ...STATE_GROUPS.map((group) => ({ on: 'entered' as const, groups: [group] })), { on: 'entered', groups: ['started', 'completed'] },
  ...DAYS.flatMap((days): RuleWhen[] => [
    { on: 'waiting', days }, ...some('s1', 's2').map((states) => ({ on: 'waiting' as const, states, days })), { on: 'waiting', groups: ['unstarted'], days },
    { on: 'quiet', days }, { on: 'due', days }, { on: 'due', days: -days },
  ]),
  { on: 'due', days: 0 },
  ...RULE_FIELDS.map((field) => ({ on: 'changed' as const, field })),
  ...[...PRIORITIES.map((one) => [one]), ['high', 'none'], ['urgent', 'high']].map((to) => ({ on: 'changed' as const, field: 'priority' as const, to })),
  ...([['labels', 'l1', 'l2'], ['cycle_id', 'c1', 'c2'], ['module_id', 'm1', 'm2']] as const).flatMap(([field, one, two]) => some(one, two).map((to) => ({ on: 'changed' as const, field, to }))),
  { on: 'button' },
  ...(['opened', 'merged', 'closed'] as const).map((what) => ({ on: 'pull_request' as const, hook: 'h1', what })),
  ...['', 'h1', 'gone1'].flatMap((hook): RuleWhen[] => [
    { on: 'call', hook }, { on: 'call', hook, tasks_in: ['a'] }, { on: 'call', hook, match: [{ path: 'env', is: [] }] },
    { on: 'call', hook, match: [{ path: 'env', is: ['a', 'b'] }, { path: 'level', is: ['1'] }], tasks_in: ['a'] },
    { on: 'call', hook, key: 'id', done: { path: 'status', is: ['resolved'] } },
  ]),
  ...RULE_MOMENTS.map((moment) => ({ on: 'moment' as const, moment })),
];

const LISTS = { state: ['s1', 's2'], label: ['l1', 'l2'], cycle: ['c1', 'c2'], module: ['m1', 'm2'], project: ['p1', 'p2'], assignee: ['ada', 'lin'], reviewer: ['ada', 'lin'] } as const;
/** The ones that can also ask for none. */
const EMPTY = ['label', 'cycle', 'module', 'assignee', 'reviewer'];
const lists: RuleCondition[] = Object.entries(LISTS).flatMap(([key, [one, two]]) => [
  ...some(one, two), ...(EMPTY.includes(key) ? [[''], ['', one], ['', one, two]] : []),
].flatMap((ids) => [{ [key]: ids }, { not: { [key]: ids } }] as RuleCondition[]));
const conditions: RuleCondition[] = [
  ...lists, ...some('ada', 'lin').map((created_by) => ({ created_by })),
  ...[...PRIORITIES.map((one) => [one]), ['high', 'none'], ['urgent', 'high']].flatMap((priority) => [{ priority }, { not: { priority } }] as RuleCondition[]),
  ...[...STATE_GROUPS.map((one) => [one]), ['started', 'completed']].flatMap((group) => [{ group }, { not: { group } }] as RuleCondition[]),
  ...RULE_MAKERS.map((maker) => ({ by: [maker] })), { by: ['person', 'assistant'] },
  { text: 'till' }, ...(['overdue', 'today', 'week', 'none'] as const).map((due) => ({ due })), { blocked: true }, { blocked: false }, { in_review: true }, { in_review: false },
  ...DAYS.flatMap((days): RuleCondition[] => [{ quiet: days }, { waiting: days }]), { subtasks: 'open' }, { subtasks: 'none' },
  { field: { paid: ['true'] } }, { field: { paid: [FIELD_EMPTY] } }, { field: { contact: ['ada'] } }, { field: { contact: ['ada', 'gone1'] } },
  { field: { size: ['L', 'XL'] } }, { field: { size: [FIELD_EMPTY] } }, { field: { size: [FIELD_ANSWERED] } }, { field: { gone1: ['x'] } },
];

const people: Recipient[][] = [
  [], ...RECIPIENT_KINDS.filter((kind) => !['user', 'team', 'role'].includes(kind)).map((kind) => [{ kind }]),
  [{ kind: 'user', ref: 'ada' }], [{ kind: 'user', ref: 'ada' }, { kind: 'user', ref: 'lin' }], [{ kind: 'user', ref: 'gone1' }], [{ kind: 'user' }],
  [{ kind: 'team', ref: 'x1' }], [{ kind: 'team', ref: 'x1' }, { kind: 'team', ref: 'x2' }], [{ kind: 'team', ref: 'gone1' }],
  ...['owner', 'admin', 'member', 'guest'].map((ref) => [{ kind: 'role' as const, ref }]),
  [{ kind: 'creator' }, { kind: 'actor' }, { kind: 'lead' }], [{ kind: 'reviewer' }, { kind: 'user', ref: 'lin' }],
];
const steps: RuleStep[] = [
  { do: 'move' }, { do: 'move', project: '' }, { do: 'move', project: '', group: 'backlog' },
  ...['s1', 'gone1'].map((state) => ({ do: 'move' as const, state })), ...['p1', 'gone1'].map((project) => ({ do: 'move' as const, project })),
  { do: 'move', project: 'p1', state: 's2' }, { do: 'move', project: 'p1', state: 'gone1' }, { do: 'move', project: 'gone1', state: 'gone2' }, { do: 'move', project: 'gone1', state: 's2' },
  ...STATE_GROUPS.flatMap((group): RuleStep[] => [{ do: 'move', group }, { do: 'move', project: 'p1', group }, { do: 'move', project: 'gone1', group }]),
  ...people.flatMap((who): RuleStep[] => [
    ...ASSIGN_HOW.map((how) => ({ do: 'assign' as const, how, who })), { do: 'review', who }, { do: 'tell', who, text: '{identifier} waits' },
    { do: 'file', template: 't1', who }, { do: 'file', template: 't1', who, each: true }, { do: 'task', title: 'Follow up', who }, { do: 'task', title: 'Follow up', who, project: 'p1' },
  ]),
  { do: 'tell', who: [], text: '' }, { do: 'file', template: '', who: [{ kind: 'lead' }] }, { do: 'file', template: 'gone1', who: [{ kind: 'lead' }] }, { do: 'task', title: '', project: 'gone1' },
  ...PRIORITIES.map((to) => ({ do: 'priority' as const, to })), ...[null, 0, ...DAYS].map((in_days) => ({ do: 'due' as const, in_days })),
  ...[...some('l1', 'l2'), []].flatMap((ids): RuleStep[] => [{ do: 'label', add: ids }, { do: 'label', add: ['l1'], remove: ids }]).filter((step) => step.do === 'label' && step.add!.length),
  { do: 'label_prefix' }, { do: 'archive' }, { do: 'finish_subtasks' }, { do: 'comment', text: 'Moved on {title}' }, { do: 'comment', text: '' },
  ...['', 'h1', 'gone1'].flatMap((hook): RuleStep[] => [{ do: 'send', hook }, { do: 'send', hook, text: 'Done' }]),
  { do: 'set', patch: { assignees: [] } }, { do: 'set', patch: { labels: [], due_date: null, estimate: 1, archived: 1 } }, { do: 'set', patch: { colour: 'blue' } },
];

const rule = (when: RuleWhen, then: RuleStep[], only: RuleDefinition['if'] = []): RuleDefinition => ({ v: 1, when, if: only, then });
/** Whole sentences: each trigger, each condition and each step once, in the middle of one. */
const lines = (locale: Locale): string[] => [
  ...whens.map((when) => rule(when, [{ do: 'archive' }])),
  ...conditions.map((only) => rule({ on: 'created' }, [{ do: 'archive' }], [only])),
  rule({ on: 'created' }, [{ do: 'archive' }, { do: 'finish_subtasks' }, { do: 'label_prefix' }], [{ priority: ['high'], label: ['l1'] }, { assignee: [''] }]),
  rule({ on: 'created' }, [{ do: 'archive' }], [{ priority: ['high', 'none'], label: ['l1'], quiet: 3 }]),
  ...steps.map((step) => rule({ on: 'created' }, [step])),
].map((definition) => oneLine(sayRule(definition, 'Accept', names, locale), locale));

/** What is wrong in any sentence, and what is in one language. */
const NEVER: Record<'any' | Locale, [RegExp, string][]> = {
  any: [
    [/ {2}|^\s|\s$/, 'a hole where a word should be'], [/\{(?!identifier\}|title\})/, 'a placeholder nobody filled'], [/undefined|null|\[object/, 'a value that is not one'],
    [/,,|, ,|,\.|:\.|\(\s*\)|“”|„“|«\s*»/, 'punctuation around nothing'], [/\b1 (days|Tagen?|jours)\b/, 'one day said as several'], [/gone1|gone2/, 'an id'],
    [/\b(\S{4,}) \1\b/i, 'a word twice'], [/\s[,.;)]/, 'a space before a mark that takes none'],
  ],
  en: [[/\b(project|label|cycle|module|team|template) “?an? /, 'two articles'], [/\bthe label \S+ and \S+(\.|$)/, 'one label said of two']],
  de: [
    [/,\s(ist|hat|sind)\b.*nur wenn/, 'a clause that lost its beginning'], [/\b(Projekt|Label|Zyklus|Modul|Team|Vorlage) „?eine?\b/, 'two articles'], [/\bdas Label \S+ und \S+ (ergänzen|entfernen)/, 'one label said of two'],
    [/\ban wer\b|\bfür wer\b|\bBescheid geben\b/, 'a verb that asks for another case'], [/\bfalls\b.*\bfalls\b/, 'two ways to say if'],
  ],
  fr: [
    [/(^| )à les?\b/, '“au” or “aux”'], [/\bde les?\b(?! relire| la)/, '“du” or “des”'], [/\b(que|si|de) (il|elle|un|une|elles|ils)\b(?<!si elle|si elles|si un|si une)/, 'an apostrophe that is missing'],
    [/(projet|étiquette|cycle|module|équipe|modèle) (« )?une? /, 'two articles'], [/l’étiquette \S+ et \S+(\.|$)/, 'one label said of two'], [/\S[:?!»]|«\S/, 'the space French puts there'], [/\best due\b/, 'owed, not due'],
  ],
};
const mistakes = (text: string, locale: Locale): string[] => [...NEVER.any, ...NEVER[locale]].filter(([pattern]) => pattern.test(text)).map(([, what]) => what);

describe('everything a rule can say', () => {
  it('is all here', () => {
    assert.deepEqual([...new Set(whens.map((when) => when.on))].sort(), [...RULE_TRIGGERS].sort());
    assert.deepEqual([...new Set(steps.map((step) => step.do))].sort(), [...RULE_ACTIONS].sort());
  });

  for (const locale of LOCALES) {
    it(`is a sentence: ${locale}`, () => {
      const said = lines(locale);
      if (process.env.KOLIBRI_SHOW_SENTENCES) console.log(said.join('\n'));
      const wrong = said.flatMap((line) => mistakes(line, locale).map((what) => `${what}: ${line}`));
      assert.deepEqual(wrong, []);
      const [first, last] = { en: ['When ', '.'], de: ['Wenn ', '.'], fr: ['Quand ', '.'] }[locale];
      for (const line of said) assert.ok(line.startsWith(first) && line.endsWith(last), line);
    });

    it(`says a step, a condition and a value on their own: ${locale}`, () => {
      const said = [
        ...steps.map((step) => sayStep(step, names, locale)), ...conditions.map((only) => sayFilters(only, names, locale).join('; ')),
        ...lists.filter((only) => !only.not).map((only) => sayValues(only, names, locale)), sayValues({ field: { contact: ['gone1'] } }, names, locale), sayValues({ field: { size: [''] } }, names, locale),
        sayClosed({ column: 'Done', roles: ['admin'] }, locale), sayClosed({ column: 'Done', roles: ['owner', 'admin'] }, locale),
      ];
      assert.deepEqual(said.filter((line) => !line), []);
      assert.deepEqual(said.flatMap((line) => mistakes(line, locale).map((what) => `${what}: ${line}`)), []);
    });
  }

  it('knows the mistakes it looks for', () => {
    const caught: [Locale, string][] = [
      ['en', 'When a task is created: make it due in 1 days.'], ['en', 'When a task is created: move it to the project a deleted project.'], ['en', 'When a task is created: add the label bug and legal.'],
      ['de', 'Wenn eine Aufgabe angelegt wird: in 1 Tagen fällig machen.'], ['de', 'Wenn eine Aufgabe angelegt wird: an wer daran arbeitet übergeben.'], ['de', 'Wenn eine Aufgabe angelegt wird: das Label bug und legal ergänzen.'],
      ['fr', 'Quand une tâche est créée : la confier à le responsable du projet.'], ['fr', 'Quand une tâche est due demain : l’archiver.'], ['fr', 'Quand une tâche est créée: l’archiver.'],
    ];
    for (const [locale, line] of caught) assert.ok(mistakes(line, locale).length, line);
  });
});

describe('a condition asked the other way round', () => {
  const task = (over: Partial<Task>) => ({ id: 'x', project_id: 'p1', state_id: 's1', title: '', labels: [], assignees: [], priority: 'none', ...over }) as unknown as Task;
  const only = (condition: RuleCondition, locale: Locale) => sayFilters(condition, names, locale).join('; ');
  const asked = { groupOf: () => 'started' } as unknown as ViewLookup;

  it('says that every name in it is out, and somebody is in', () => {
    // What it says is what it does: on a task nobody is on, and on Ada's, it does not run.
    const not: RuleCondition = { not: { assignee: ['', 'ada'] } };
    assert.deepEqual([[], ['ada'], ['lin']].map((assignees) => meetsAny(task({ assignees }), [not], asked)), [false, false, true]);
    assert.deepEqual(LOCALES.map((locale) => only(not, locale)), [
      'somebody is on it and it is not assigned to Ada', 'jemand zuständig ist und nicht Ada zuständig ist', 'elle est affectée à quelqu’un et elle n’est pas affectée à Ada',
    ]);
    assert.deepEqual(LOCALES.map((locale) => only({ not: { reviewer: ['ada', 'lin'] } }, locale)), ['its reviewer is not Ada or Lin', 'nicht Ada oder Lin sie prüfen soll', 'ce n’est pas Ada ou Lin qui doit la relire']);
  });
});

describe('several conditions beside each other', () => {
  const line = (only: RuleDefinition['if'], locale: Locale) => oneLine(sayRule(rule({ on: 'created' }, [{ do: 'archive' }], only), '', names, locale), locale);
  it('can be read one way only', () => {
    assert.equal(line([{ priority: ['high', 'none'], assignee: [''] }], 'en'), 'When a task is created, only if it has no priority or its priority is high, and nobody is on it: archive it.');
    assert.equal(line([{ priority: ['high', 'none'], assignee: [''] }], 'de'), 'Wenn eine Aufgabe angelegt wird, nur wenn sie keine Priorität hat oder ihre Priorität hoch ist, und niemand zuständig ist: archivieren.');
    assert.equal(line([{ priority: ['high'], label: ['l1'] }, { assignee: [''] }], 'fr'), 'Quand une tâche est créée, seulement si sa priorité est haute et elle a l’étiquette bug, ou elle n’est affectée à personne : l’archiver.');
  });
});

describe('what a reader cannot be told', () => {
  const say = (step: RuleStep, locale: Locale) => sayStep(step, names, locale);

  it('is one thing and not two, and a private project is not said to be deleted', () => {
    assert.deepEqual(LOCALES.map((locale) => say({ do: 'move', project: 'gone1', state: 'gone2' }, locale)), [
      'move it to the project (deleted or private)', 'in das Projekt (gelöscht oder privat) verschieben', 'la déplacer vers le projet (supprimé ou privé)',
    ]);
    assert.equal(sayFilters({ state: ['gone1', 'gone2'] }, names)[0], 'it is in a deleted column');
  });

  it('is never an id: who a field names, a box that is not ticked', () => {
    const field = (value: Record<string, string[]>, locale: Locale) => sayFilters({ field: value }, names, locale)[0];
    assert.deepEqual(LOCALES.map((locale) => field({ paid: [''] }, locale)), ['Paid is not ticked', 'Paid nicht angehakt ist', 'Paid n’est pas coché']);
    assert.equal(field({ contact: ['gone1'] }, 'de'), 'bei Contact ein ehemaliges Mitglied steht');
  });
});

describe('a day in a text', () => {
  it('is written as its language writes one, wherever the machine stands', () => {
    assert.deepEqual(LOCALES.map((locale) => sayDay('2027-03-14', locale)), ['March 14, 2027', '14. März 2027', '14 mars 2027']);
    assert.equal(sayDay('soon', 'de'), 'soon');
  });
});
