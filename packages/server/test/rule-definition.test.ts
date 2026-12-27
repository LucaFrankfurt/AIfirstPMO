/**
 * What a rule says, before anything runs it: the shared half.
 *
 * The browser, the server and the assistants' tools all read these functions,
 * so what is pinned here is that they read the same thing — and that a rule
 * written before definitions existed still says what it said.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  actionsFor, allows, ACTIONS, bare, definitionOf, readShape, fromLegacy, oneLine, pathsOf, planSteps, problemsOf, pushesBack, refsOf, remapFilters, remapRule,
  readEntry, RULE_ACTIONS, RULE_MOMENTS, RULE_TRIGGERS, sayFilters, sayRule, sayStep, titleLabels, TRIGGERS, valueAt, fillText, unknownPlaceholders,
  type Filters, type PlanContext, type Recipient, type RuleDefinition, type RuleStep, type RuleWhen, type Task,
} from '@kolibri/shared';
import { de } from '../../shared/src/modules/automation/phrases/de.ts';
import { en } from '../../shared/src/modules/automation/phrases/en.ts';
import { fr } from '../../shared/src/modules/automation/phrases/fr.ts';

const names = (_kind: string, id: string) => ({ s1: 'In Review', s2: 'Backlog', l1: 'bug', l2: 'legal', p1: 'Kolibri', u1: 'Ada', t1: 'Feedback', h1: 'Slack' } as Record<string, string>)[id];
const facts = { project: 'p1', admin: true };
const rule = (when: RuleWhen, then: RuleStep[], conditions: RuleDefinition['if'] = []): RuleDefinition => ({ v: 1, when, if: conditions, then });

describe('the vocabulary', () => {
  it('covers every trigger and action there is, once', () => {
    assert.deepEqual(TRIGGERS.map((spec) => spec.on).sort(), [...RULE_TRIGGERS].sort());
    assert.deepEqual(ACTIONS.map((spec) => spec.do).sort(), [...RULE_ACTIONS].sort());
  });

  it('never lets a stranger change a task that exists, or anything leave an administrator did not set up', () => {
    const strangers: RuleWhen[] = [
      { on: 'pull_request', hook: 'h1', what: 'opened' },
      ...RULE_MOMENTS.filter((moment) => ['report_arrived', 'support_opened', 'mail_arrived'].includes(moment)).map((moment) => ({ on: 'moment' as const, moment })),
    ];
    for (const when of strangers) {
      const may = actionsFor(when).map((spec) => spec.do);
      assert.ok(may.length, JSON.stringify(when));
      for (const never of ['move', 'assign', 'priority', 'due', 'label', 'archive', 'finish_subtasks', 'review']) assert.ok(!may.includes(never as never), `${JSON.stringify(when)} ${never}`);
    }
    // Merging proves somebody who may merge did; opening proves nothing.
    assert.ok(allows({ on: 'pull_request', hook: 'h1', what: 'merged' }, ACTIONS.find((spec) => spec.do === 'move')!));
    assert.ok(problemsOf(rule({ on: 'created' }, [{ do: 'send', hook: 'h1' }]), { ...facts, admin: false }).some((problem) => problem.code === 'admin'));
  });

  it('refuses a page trigger with a task’s action', () => {
    assert.deepEqual(problemsOf(rule({ on: 'page_edited' }, [{ do: 'priority', to: 'high' }]), facts), [{ code: 'pair', at: 0 }]);
  });
});

describe('a rule from before', () => {
  const row = {
    trigger_kind: 'state_entered', trigger_state_id: 's1', action_kind: 'file_template', template_id: 't1',
    recipients: '[{"kind":"lead"}]', fan_out: 'each', exclude_actor: 1, link_kind: 'relates_to', apply_to_generated: 0, once: 1,
  };
  it('says the same as a definition', () => {
    assert.deepEqual(fromLegacy(row), {
      v: 1, when: { on: 'entered', states: ['s1'] }, if: [],
      then: [{ do: 'file', template: 't1', who: [{ kind: 'lead' }], each: true, link: 'relates_to' }],
      options: { once: true, skip_actor: true, filed: false },
    });
  });

  it('is read whether its patch arrives as text or as an object, and adds people rather than replacing them', () => {
    const patch = { priority: 'urgent', add_labels: ['l1'], assignees: ['u1'], due_in_days: 3 };
    for (const action_patch of [patch, JSON.stringify(patch)]) {
      assert.deepEqual(fromLegacy({ ...row, trigger_kind: 'due_in', trigger_days: 2, action_kind: 'set_fields', action_patch })?.then, [
        { do: 'priority', to: 'urgent' }, { do: 'label', add: ['l1'] }, { do: 'assign', how: 'add', who: [{ kind: 'user', ref: 'u1' }] }, { do: 'due', in_days: 3 },
      ]);
    }
    assert.deepEqual(fromLegacy({ ...row, trigger_kind: 'due_in', trigger_days: 2 })?.when, { on: 'due', days: -2 });
  });

  it('takes everybody off with an empty list, and keeps an option it says is off when it is saved', () => {
    const cleared = fromLegacy({ ...row, action_kind: 'set_fields', action_patch: { assignees: [] } })!;
    assert.deepEqual(cleared.then, [{ do: 'set', patch: { assignees: [] } }]);
    assert.equal(bare(readShape(JSON.parse(JSON.stringify(cleared)), true).definition!).options!.filed, false);
    assert.deepEqual(bare(rule({ on: 'created' }, [])).options, {}, 'where nobody has said so, nothing is');
  });

  it('gives way to a definition, and an unknown one to nothing', () => {
    const definition = rule({ on: 'created' }, [{ do: 'archive' }]);
    assert.deepEqual(definitionOf({ ...row, definition: JSON.stringify(definition) }), definition);
    assert.equal(definitionOf({ ...row, definition: { v: 2, when: {}, then: [] } }), null);
    assert.equal(definitionOf({ trigger_kind: 'button' }), null);
  });
});

describe('the ids in a rule', () => {
  const everything = rule({ on: 'entered', states: ['s1'] }, [
    { do: 'move', project: 'p1', state: 's2' }, { do: 'label', add: ['l1'], remove: ['l2'] },
    { do: 'assign', how: 'add', who: [{ kind: 'user', ref: 'u1' }, { kind: 'lead' }] }, { do: 'file', template: 't1', who: [{ kind: 'team', ref: 'x1' }] },
    { do: 'send', hook: 'h1' },
  ], [{ label: ['l1', ''], not: { state: ['s2'], reviewer: ['u3'] }, assignee: ['u1'], reviewer: ['u2', ''], field: { f1: ['*'] } }]);

  it('are all found and all replaced', () => {
    assert.deepEqual(refsOf(everything).map((ref) => `${ref.kind}:${ref.id}`).sort(),
      ['field:f1', 'label:l1', 'label:l2', 'project:p1', 'state:s1', 'state:s2', 'team:x1', 'template:t1', 'user:u1', 'user:u2', 'user:u3', 'webhook:h1']);
    const { value, lost } = remapRule(everything, (kind, id) => (kind === 'template' ? null : `${id}'`));
    assert.deepEqual(lost, [{ kind: 'template', id: 't1' }]);
    const text = JSON.stringify(value);
    for (const id of ['s1', 's2', 'l1', 'l2', 'p1', 'u1', 'u2', 'u3', 'h1', 'x1', 'f1']) assert.ok(!text.includes(`"${id}"`), `${id} is left`);
    assert.ok(text.includes(`["l1'",""]`), 'and "no label" is not an id');
  });

  it('meet when two of them become one', () => {
    assert.deepEqual(remapFilters({ label: ['l1', 'l2'] }, () => 'l3').value, { label: ['l3'] });
  });
});

describe('planning', () => {
  const task = {
    id: 'x', project_id: 'p1', state_id: 's1', title: '[Calendoora][bug] Login', labels: ['l2'], assignees: ['u2'], priority: 'none', due_date: null,
    cycle_id: 'c1', module_id: null, archived: 0, reviewer_id: null,
  } as unknown as Task;
  const at: PlanContext = {
    today: '2026-12-30',
    people: (who) => who.flatMap((entry) => (entry.kind === 'user' ? [entry.ref as string] : entry.kind === 'lead' ? ['u1'] : [])),
    landing: (project) => (project === 'p2' ? { state_id: 's9', labels: [], cycle_id: null, module_id: null } : null),
    column: (project, state) => (project === 'p2' ? 's8' : state), first: () => null, label: (_project, label) => label,
    labelNamed: (_project, word) => (word.toLowerCase() === 'bug' ? 'l1' : null),
  };

  it('folds the steps into one change, in order', () => {
    const plan = planSteps([
      { do: 'label', add: ['l1'] }, { do: 'move', project: 'p2', state: 's2' }, { do: 'label_prefix' }, { do: 'assign', how: 'add', who: [{ kind: 'lead' }] },
      { do: 'due', in_days: 3 }, { do: 'tell', who: [{ kind: 'lead' }], text: 'x' },
    ], task, at);
    assert.equal(plan.project?.id, 'p2');
    assert.deepEqual(plan.patch, {
      title: '[Calendoora] Login', state_id: 's8', labels: ['l1'], assignees: ['u2', 'u1'], cycle_id: null, due_date: '2027-01-02',
    });
    assert.deepEqual(plan.rest.map((entry) => entry.step.do), ['tell']);
  });

  it('finds the first column of a kind in whichever project the task goes to', () => {
    const kinds = { ...at, first: (project: string, group: string) => (group === 'cancelled' ? null : `${project}-${group}`) };
    assert.equal(planSteps([{ do: 'move', group: 'completed' }], task, kinds).patch.state_id, 'p1-completed');
    assert.equal(planSteps([{ do: 'move', project: 'p2', group: 'backlog' }], task, kinds).patch.state_id, 'p2-backlog');
    assert.deepEqual(planSteps([{ do: 'move', group: 'cancelled' }], task, kinds).skipped, [{ index: 0, why: 'no_column' }]);
    const open = (step: RuleStep) => problemsOf(rule({ on: 'created' }, [step]), facts).map((problem) => problem.code);
    assert.deepEqual([open({ do: 'move', group: 'completed' }), open({ do: 'move' }), open({ do: 'move', project: '', group: 'backlog' })], [[], ['nothing'], ['project_needed']]);
  });

  it('says why a step came to nothing', () => {
    const plan = planSteps([
      { do: 'assign', how: 'if_nobody', who: [{ kind: 'lead' }] }, { do: 'priority', to: 'none' }, { do: 'move', project: 'p3' },
      { do: 'review', who: [{ kind: 'user', ref: 'u2' }] }, { do: 'move', state: 's2' },
    ], task, { ...at, mayMove: false });
    assert.deepEqual(plan.skipped.map((entry) => entry.why), ['somebody', 'already', 'no_access', 'nobody', 'moved']);
    assert.deepEqual(plan.patch, {});
  });

  it('asks somebody to review who did not do the work', () => {
    assert.equal(planSteps([{ do: 'review', who: [{ kind: 'user', ref: 'u2' }, { kind: 'lead' }] }], task, at).patch.reviewer_id, 'u1');
  });

  it('reads the words at the start of a title that are labels, and leaves the rest', () => {
    const named = (word: string) => ({ bug: 'l1', legal: 'l2' } as Record<string, string>)[word.toLowerCase()] ?? null;
    assert.deepEqual(titleLabels('[Bug] [Legal] Terms', named), { title: 'Terms', labels: ['l1', 'l2'] });
    assert.deepEqual(titleLabels('[Bug]', named), { title: '[Bug]', labels: ['l1'] });
    assert.deepEqual(titleLabels('Array[0] is empty', named), { title: 'Array[0] is empty', labels: [] });
  });
});

describe('a rule in words', () => {
  it('has every clause in every language', () => {
    for (const [language, phrases] of Object.entries({ de, fr })) {
      assert.deepEqual(Object.keys(phrases).sort(), Object.keys(en).sort(), language);
      for (const key of Object.keys(en) as (keyof typeof en)[]) {
        const holes = (text: string) => [...text.matchAll(/\{\w+\}/g)].map((match) => match[0]).sort();
        assert.deepEqual(holes(phrases[key]), holes(en[key]), `${language} ${key}`);
      }
    }
  });

  it('reads as somebody would say it', () => {
    const definition = rule({ on: 'waiting', states: ['s1'], days: 3 }, [
      { do: 'tell', who: [{ kind: 'reviewer' }], text: '{identifier} waits' }, { do: 'priority', to: 'high' },
    ], [{ priority: ['urgent', 'high'], label: ['l1'] }, { assignee: [''] }]);
    assert.equal(oneLine(sayRule(definition, 'x', names), 'en'),
      'When a task has been in In Review for 3 days, only if its priority is urgent or high and it has the label bug, or nobody is on it: tell the reviewer (otherwise the project lead): “{identifier} waits” and set the priority to high.');
    assert.equal(oneLine(sayRule(rule({ on: 'entered', states: ['s1'] }, [{ do: 'move', project: 'p1', state: 's2' }]), 'x', names, 'de'), 'de'),
      'Wenn eine Aufgabe nach In Review kommt: nach Backlog im Projekt Kolibri verschieben.');
    assert.deepEqual(sayRule(rule({ on: 'entered', states: ['nope'] }, [{ do: 'archive' }]), 'x', names).when, 'a task enters a deleted column');
    const only = (locale: string, filters: RuleDefinition['if'][number]) => sayRule(rule({ on: 'created' }, [{ do: 'archive' }], [filters]), 'x', names, locale).only[0];
    assert.deepEqual(only('en', { reviewer: ['', 'u1'] }), ['nobody is asked to review it or Ada is asked to review it']);
    assert.deepEqual(only('de', { reviewer: [''], not: { reviewer: ['u1'] } }), ['niemand sie prüfen soll', 'nicht Ada sie prüfen soll']);
    assert.deepEqual(only('fr', { not: { reviewer: [''] } }), ['quelqu’un doit la relire']);
    assert.deepEqual(only('en', { in_review: true }), ['it is in a review column']);
    assert.deepEqual(only('de', { in_review: false }), ['sie in keiner Spalte zur Prüfung steht']);
    assert.deepEqual(only('en', { priority: ['high'], by: ['person'] }), ['a person did it', 'its priority is high']);
    assert.deepEqual(only('de', { by: ['person', 'assistant'] }), ['ein Mensch oder ein Assistent es getan hat']);
    assert.deepEqual(only('fr', { by: ['rule', 'system'] }), ['une règle ou un autre système l’a fait']);
  });

  /** Every shape a rule can have while somebody is writing it, and with everything it names gone. */
  const unfinished: RuleWhen[] = [{ on: 'entered' }, { on: 'waiting', days: 3 }, { on: 'waiting', days: 1 }, { on: 'call', hook: '' }, { on: 'waiting', groups: ['started'], days: 1 }];
  const begun: RuleStep[] = [
    { do: 'move' }, { do: 'move', project: '' }, { do: 'move', project: '', group: 'backlog' }, { do: 'move', group: 'completed' }, { do: 'move', project: 'p1', group: 'backlog' },
    { do: 'assign', how: 'add', who: [] }, { do: 'tell', who: [], text: '' }, { do: 'file', template: '', who: [{ kind: 'lead' }] }, { do: 'send', hook: '' },
    { do: 'priority', to: 'none' }, { do: 'due', in_days: 1 }, { do: 'label', add: ['gone'] }, { do: 'tell', who: [{ kind: 'team', ref: 'gone' }], text: 'x' },
  ];

  it('is a whole sentence from the first click on', () => {
    assert.equal(sayRule(rule({ on: 'entered' }, []), '', names).when, 'a task enters a column (which one?)');
    assert.equal(sayRule(rule({ on: 'entered' }, []), '', names, 'de').when, 'eine Aufgabe in eine Spalte kommt (welche?)');
    assert.equal(sayRule(rule({ on: 'entered' }, []), '', names, 'fr').when, 'une tâche arrive dans une colonne (laquelle ?)');
    for (const locale of ['en', 'de', 'fr']) for (const text of [
      ...unfinished.map((when) => sayRule(rule(when, []), '', names, locale).when), ...begun.map((step) => sayStep(step, names, locale)),
      ...[{ quiet: 1 }, { waiting: 1 }, { priority: ['none'] as const }].map((filters) => sayFilters(filters as unknown as Filters, names, locale).join()),
    ]) {
      // Nothing left out of the middle, no "for 1 days", nothing standing beside a word it does not go with.
      assert.ok(text && !/ {2}|\s$|\{|,,|\b1 (days|Tagen|jours)|à le\b/.test(text), `${locale}: “${text}”`);
    }
  });

  it('names a kind of column as a place, in every language', () => {
    const said = (step: RuleStep, locale: string) => sayStep(step, names, locale);
    assert.deepEqual(['en', 'de', 'fr'].map((locale) => said({ do: 'move', group: 'completed' }, locale)), [
      'move it to the first column for finished work', 'in die erste Spalte für fertige Arbeit verschieben', 'la déplacer vers la première colonne pour le travail terminé',
    ]);
    assert.equal(said({ do: 'move', project: 'p1', group: 'backlog' }, 'de'), 'in die erste Backlog-Spalte im Projekt Kolibri verschieben');
  });

  it('puts whoever is meant into the case the verb asks for', () => {
    const tell = (...who: Recipient[]) => sayStep({ do: 'tell', who, text: 'x' }, names, 'de');
    assert.equal(tell({ kind: 'lead' }), 'die Projektleitung informieren: „x“');
    assert.equal(tell({ kind: 'responsible' }), 'die Zuständigen (sonst die Projektleitung) informieren: „x“');
    assert.equal(tell({ kind: 'creator' }, { kind: 'actor' }, { kind: 'lead' }), 'die Person, die sie angelegt hat, die Person, die es ausgelöst hat, und die Projektleitung informieren: „x“');
    assert.equal(sayStep({ do: 'review', who: [{ kind: 'lead' }] }, names, 'de'), 'die Projektleitung um eine Prüfung bitten');
    assert.equal(sayStep({ do: 'review', who: [{ kind: 'lead' }] }, names, 'fr'), 'charger le responsable du projet de la relire');
  });

  it('says what a call has to hold, and that the rule finishes what it filed', () => {
    const hooks = (kind: string, id: string) => (kind === 'webhook' && id === 'h1' ? 'Grafana' : undefined);
    const alerts = rule({ on: 'call', hook: 'h1', match: [{ path: 'severity', is: ['critical', 'high'] }], key: 'id', done: { path: 'status', is: ['resolved'] } }, [{ do: 'task', title: '{body.name}' }]);
    assert.equal(oneLine(sayRule(alerts, 'x', hooks), 'en'),
      'When Grafana sends a call with severity = critical/high: create the task “{body.name}” and finish it once status = resolved.');
    assert.equal(oneLine(sayRule(rule({ on: 'call', hook: 'h1', match: [{ path: 'env', is: [] }], tasks_in: ['note'] }, [{ do: 'archive' }]), 'x', hooks, 'de'), 'de'),
      'Wenn Grafana einen Aufruf mit env (egal was) schickt, der eine Aufgabe nennt: archivieren.');
  });

  it('has words for every trigger, moment and action', () => {
    const whens: RuleWhen[] = [
      ...RULE_TRIGGERS.filter((on) => !['moment', 'pull_request', 'call', 'changed', 'due', 'waiting', 'quiet', 'entered', 'button'].includes(on)).map((on) => ({ on }) as RuleWhen),
      ...RULE_MOMENTS.map((moment) => ({ on: 'moment' as const, moment })),
      ...(['opened', 'merged', 'closed'] as const).map((what) => ({ on: 'pull_request' as const, hook: 'h1', what })),
      { on: 'call', hook: 'h1' }, { on: 'call', hook: 'h1', tasks_in: ['a'] }, { on: 'call', hook: 'h1', match: [{ path: 'a.b', is: ['c'] }] }, { on: 'due', days: -2 }, { on: 'due', days: 0 }, { on: 'due', days: 1 }, { on: 'quiet', days: 1 },
      { on: 'entered', groups: ['started'] }, { on: 'waiting', groups: ['started'], days: 2 }, { on: 'button' },
      ...(['priority', 'labels', 'due_date', 'cycle_id', 'module_id', 'estimate'] as const).map((field) => ({ on: 'changed' as const, field })),
    ];
    for (const when of whens) for (const locale of ['en', 'de', 'fr']) {
      const said = sayRule(rule(when, [{ do: 'archive' }]), 'Accept', names, locale);
      assert.ok(said.when && !/undefined|\{/.test(said.when), `${locale} ${JSON.stringify(when)}: ${said.when}`);
    }
  });
});

describe('one entry of a call', () => {
  const when = { key: 'id', match: [{ path: 'status', is: ['firing'] }, { path: 'env', is: ['prod'] }], done: { path: 'status', is: ['resolved'] } };

  it('is asked for its key first, whatever else it says', () => {
    assert.deepEqual(readEntry({ status: 'firing', env: 'prod' }, when), { over: false, missed: { path: 'id', is: [], was: null } });
    assert.deepEqual(readEntry({ id: ' ', status: 'resolved', env: 'prod' }, when).missed?.path, 'id');
  });
  it('is over by the very field that had to say something else, and still has to fit the others', () => {
    assert.deepEqual(readEntry({ id: 'a', status: 'resolved', env: 'prod' }, when), { key: 'a', over: true, missed: null });
    assert.deepEqual(readEntry({ id: 'a', status: 'resolved', env: 'test' }, when).missed, { path: 'env', is: ['prod'], was: 'test' });
    assert.deepEqual(readEntry({ id: 'a', status: 'firing', env: 'prod' }, when), { key: 'a', over: false, missed: null });
  });
});

describe('somebody else’s JSON', () => {
  const body = { alerts: [{ labels: { severity: 'critical' }, n: 0 }], ok: false, nothing: null };
  it('is read by path, downwards only', () => {
    assert.equal(valueAt(body, 'alerts.0.labels.severity'), 'critical');
    assert.equal(valueAt(body, 'alerts.0.n'), '0');
    assert.equal(valueAt(body, 'ok'), 'false');
    for (const path of ['constructor', '__proto__.x', 'alerts.length', 'alerts.9.x', 'nothing.x']) assert.equal(valueAt(body, path), undefined, path);
    assert.deepEqual(pathsOf(body).map((entry) => entry.path), ['alerts.0.labels.severity', 'alerts.0.n', 'ok', 'nothing']);
  });

  it('fills a text once, and what it contains is not filled again', () => {
    assert.equal(fillText('{title}: {body.a} {nope}', { title: '{body.a}' }, { a: '{title}' }), '{body.a}: {title} {nope}');
    assert.deepEqual(unknownPlaceholders('{title} {body.a} {who}', { on: 'button', ask: [{ id: 'who', kind: 'person', label: 'Who' }] }), ['body.a']);
  });
});

describe('two rules at once', () => {
  it('are noticed when each moves a task to where the other waits', () => {
    const there = rule({ on: 'entered', states: ['s1'] }, [{ do: 'move', state: 's2' }]);
    const back = rule({ on: 'entered', states: ['s2'] }, [{ do: 'move', state: 's1' }]);
    assert.ok(pushesBack(there, back));
    assert.ok(!pushesBack(there, there));
    const started = rule({ on: 'entered', groups: ['backlog'] }, [{ do: 'move', group: 'started' }]);
    assert.ok(pushesBack(started, rule({ on: 'entered', groups: ['started'] }, [{ do: 'move', group: 'backlog' }])), 'by kind as well');
  });
});

describe('what arrives as a rule', () => {
  const whens: RuleWhen[] = [
    { on: 'created' }, { on: 'entered', states: ['s1'], groups: ['started'] }, { on: 'sent_back' }, { on: 'arrived' }, { on: 'assigned' }, { on: 'unassigned' },
    { on: 'changed', field: 'priority', to: ['high'] }, { on: 'commented' }, { on: 'unblocked' }, { on: 'subtasks_done' }, { on: 'due', days: -2 },
    { on: 'waiting', groups: ['started'], days: 3 }, { on: 'quiet', days: 14 }, { on: 'page_edited' }, { on: 'button', icon: '✅', ask: [{ id: 'who', kind: 'person', label: 'Who?', required: true }] },
    { on: 'pull_request', hook: 'h1', what: 'merged' }, { on: 'moment', moment: 'incident_opened' },
    { on: 'call', hook: 'h1', match: [{ path: 'a.b', is: ['c'] }], tasks_in: ['d'], key: 'e', done: { path: 'f', is: ['g'] } },
  ];
  const steps: RuleStep[] = [
    { do: 'move', project: 'p1', state: 's1' }, { do: 'assign', how: 'if_nobody', who: [{ kind: 'actor' }] }, { do: 'review', who: [{ kind: 'role', ref: 'admin' }] },
    { do: 'priority', to: 'high' }, { do: 'due', in_days: null }, { do: 'label', add: ['l1'], remove: ['l2'] }, { do: 'label_prefix' }, { do: 'archive' }, { do: 'finish_subtasks' },
    { do: 'comment', text: 'x' }, { do: 'tell', who: [{ kind: 'user', ref: 'u1' }], text: 'x' }, { do: 'file', template: 't1', who: [], each: true, link: '', target: null },
    { do: 'task', project: 'p1', title: 'x', body: 'y', who: [] }, { do: 'send', hook: 'h1', text: 'x' }, { do: 'set', patch: { estimate: 3 } },
  ];
  // Every question a view can ask, and the one only a rule can. One that is
  // added to `Filters` and not to the door below would be refused, which is the
  // better of the two mistakes.
  const filters: Required<Omit<RuleDefinition['if'][number], never>> = {
    state: ['s1'], group: ['started'], priority: ['low'], assignee: [''], label: ['l1'], cycle: ['c'], module: ['m'], project: ['p1'], created_by: ['u1'], reviewer: ['u1'],
    field: { f1: ['*'] }, text: 'till', due: 'overdue', blocked: false, in_review: false, quiet: 14, waiting: 3, subtasks: 'none', by: ['person', 'system'],
    not: { state: ['s1'], group: ['started'], priority: ['low'], assignee: ['u1'], label: ['l1'], cycle: ['c'], module: ['m'], project: ['p1'], reviewer: ['u1'] },
  };

  it('comes through whole: every trigger, every question, every step', () => {
    assert.deepEqual([...new Set(whens.map((when) => when.on))].sort(), [...RULE_TRIGGERS].sort());
    assert.deepEqual([...new Set(steps.map((step) => step.do))].sort(), [...RULE_ACTIONS].sort());
    for (const when of whens) {
      const written = { v: 1 as const, when, if: [filters], then: steps, options: { once: true }, names: { s1: 'In Review' } };
      for (const strict of [true, false]) assert.deepEqual(readShape(JSON.parse(JSON.stringify(written)), strict).definition, written, when.on);
    }
  });

  it('moves to a column or to a kind of column: the one that is named is meant', () => {
    const read = (step: unknown) => readShape({ v: 1, when: { on: 'created' }, if: [], then: [step] }, true).definition?.then[0];
    assert.deepEqual(read({ do: 'move', project: 'p1', group: 'backlog' }), { do: 'move', project: 'p1', group: 'backlog' });
    assert.deepEqual(read({ do: 'move', state: 's1', group: 'backlog' }), { do: 'move', state: 's1' });
    assert.equal(readShape({ v: 1, when: { on: 'created' }, then: [{ do: 'move', group: 'later' }] }, true).wrong, 'then.0.group');
  });

  it('is refused where a type is wrong, and says where', () => {
    const base = { v: 1, when: { on: 'created' }, if: [], then: [{ do: 'archive' }] };
    const cases: [unknown, string][] = [
      [null, 'definition'], ['x', 'definition'], [[], 'definition'], [{ ...base, v: 2 }, 'v'], [{ ...base, when: { on: 'nothing' } }, 'when.on'],
      [{ ...base, when: { on: 'changed', field: 'priority', to: 'urgent' } }, 'when.to'], [{ ...base, when: { on: 'entered', groups: { length: 1 } } }, 'when.groups'],
      [{ ...base, when: { on: 'entered', states: [1] } }, 'when.states.0'], [{ ...base, when: { on: 'due', days: '3' } }, 'when.days'],
      [{ ...base, if: {} }, 'if'], [{ ...base, if: [{ label: 'x' }] }, 'if.0.label'], [{ ...base, if: [{ colour: ['blue'] }] }, 'if.0.colour'],
      [{ ...base, if: [{ not: { due: ['today'] } }] }, 'if.0.not.due'], [{ ...base, if: [{ blocked: 'yes' }] }, 'if.0.blocked'], [{ ...base, if: [{ in_review: 'yes' }] }, 'if.0.in_review'], [{ ...base, if: [{ by: 'person' }] }, 'if.0.by'],
      [{ ...base, then: 'archive' }, 'then'], [{ ...base, then: [{ do: 'fly' }] }, 'then.0.do'], [{ ...base, then: [{ do: 'tell', who: 'me', text: 'x' }] }, 'then.0.who'],
      [{ ...base, then: [{ do: 'set', patch: [] }] }, 'then.0.patch'], [{ ...base, then: [{ do: 'move', group: ['backlog'] }] }, 'then.0.group'],
    ];
    for (const [given, wrong] of cases) for (const strict of [true, false]) assert.equal(readShape(given, strict).wrong, wrong, JSON.stringify(given));
    // A word that is not one: refused on the way in, and read as it is once it is stored.
    const word = { ...base, then: [{ do: 'priority', to: 'banana' }] };
    assert.equal(readShape(word, true).wrong, 'then.0.to');
    assert.ok(readShape(word, false).definition);
    assert.equal(readShape({ ...base, if: [{ by: ['robot'] }] }, true).wrong, 'if.0.by.0');
  });
});

