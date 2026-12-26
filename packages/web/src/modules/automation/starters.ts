/**
 * Rules to start from, each for something that went wrong in a real workspace.
 *
 * Built against the columns that are actually there: a starter that says "In
 * Review" to a team that calls it "Abnahme" is a form with a hole in it. One
 * for every project names the kind of column instead, because the next project
 * calls its own something else. What cannot be guessed is left open, and the
 * builder asks for it.
 */
import { RULE_VERSION, sameName, type RuleDefinition, type RuleStep, type RuleWhen, type State } from '@kolibri/shared';
import type { Translate, TranslationKey } from '../../kernel/i18n/i18n';
import { list } from '../../kernel/sync/store';
import { columnsFor } from './mirror';

export interface Starter {
  id: string;
  name: TranslationKey;
  hint: TranslationKey;
  button?: boolean;
  /** Only where an address is there to listen on. */
  admin?: boolean;
  build: (at: { columns: State[]; projectId: string | null; t: Translate }) => RuleDefinition;
}

const REVIEW = /review|abnahme|prüf|freigab|relecture|revue|test/i;
const review = (columns: State[]): string[] => {
  const found = columns.find((state) => state.group_key === 'started' && REVIEW.test(state.name)) ?? columns.find((state) => REVIEW.test(state.name));
  return found ? [found.id] : [];
};
const first = (columns: State[], group: State['group_key']): string | undefined => columns.find((state) => state.group_key === group)?.id;
/** To the first column of a kind: the one there is, or in a rule for every project whichever each of them has. */
const to = (columns: State[], group: State['group_key'], projectId: string | null): RuleStep =>
  (projectId ? { do: 'move', state: first(columns, group) } : { do: 'move', group });
/** Where a project puts what is not for now: a column of that name, or the backlog. */
const aside = (columns: State[], projectId: string | null): RuleStep => {
  const own = projectId && columns.find((state) => /defer|zurück|later|später|report|pause/i.test(state.name));
  return own ? { do: 'move', state: own.id } : to(columns, 'backlog', projectId);
};
const rule = (when: RuleWhen, then: RuleStep[], more: Partial<RuleDefinition> = {}): RuleDefinition => ({ v: RULE_VERSION, when, if: [], then, options: {}, ...more });

/** An incoming address that has already heard from a service whose name says what it sends. */
const hook = (name: RegExp): string => list('webhook', (row) => row.direction === 'in' && name.test(`${row.name} ${row.format ?? ''}`))[0]?.id
  ?? list('webhook', (row) => row.direction === 'in')[0]?.id ?? '';

export const STARTERS: Starter[] = [
  {
    id: 'accept', name: 'rule.starter.accept', hint: 'rule.starter.acceptHint', button: true,
    // Which project is nobody's to guess. It used to be the one with the most
    // open work, and accepted ideas left for a project nobody had chosen.
    build: ({ t }) => rule(
      { on: 'button', icon: '✅', ask: [{ id: 'who', kind: 'person', label: t('rule.starter.whoTakesIt') }] },
      [{ do: 'move', project: '', group: 'backlog' }, { do: 'assign', how: 'add', who: [{ kind: 'answer', ref: 'who' }] }, { do: 'label_prefix' }],
    ),
  },
  {
    id: 'defer', name: 'rule.starter.defer', hint: 'rule.starter.deferHint', button: true,
    build: ({ columns, projectId, t }) => rule(
      { on: 'button', icon: '⏸️', ask: [{ id: 'reason', kind: 'text', label: t('rule.starter.reason') }, { id: 'until', kind: 'date', label: t('rule.starter.until') }] },
      [aside(columns, projectId), { do: 'comment', text: t('rule.starter.deferText') }],
    ),
  },
  {
    id: 'reject', name: 'rule.starter.reject', hint: 'rule.starter.rejectHint', button: true,
    build: ({ columns, projectId, t }) => rule(
      { on: 'button', icon: '🚫', ask: [{ id: 'reason', kind: 'text', label: t('rule.starter.reason'), required: true }] },
      [to(columns, 'cancelled', projectId), { do: 'comment', text: t('rule.starter.rejectText') }],
    ),
  },
  {
    id: 'started', name: 'rule.starter.started', hint: 'rule.starter.startedHint',
    build: () => rule({ on: 'entered', groups: ['started'] }, [{ do: 'assign', how: 'if_nobody', who: [{ kind: 'actor' }] }], { if: [{ assignee: [''] }] }),
  },
  {
    id: 'review', name: 'rule.starter.review', hint: 'rule.starter.reviewHint',
    build: ({ columns, t }) => rule({ on: 'waiting', states: review(columns), days: 3 }, [{ do: 'tell', who: [{ kind: 'reviewer' }], text: t('rule.starter.reviewText') }]),
  },
  {
    id: 'pick', name: 'rule.starter.pick', hint: 'rule.starter.pickHint',
    build: ({ columns, projectId }) => rule({ on: 'assigned' }, [to(columns, 'unstarted', projectId)], { if: [{ group: ['backlog'] }] }),
  },
  {
    id: 'prefix', name: 'rule.starter.prefix', hint: 'rule.starter.prefixHint',
    build: () => rule({ on: 'created' }, [{ do: 'label_prefix' }]),
  },
  {
    id: 'overdue', name: 'rule.starter.overdue', hint: 'rule.starter.overdueHint',
    build: ({ t }) => rule({ on: 'due', days: 2 }, [{ do: 'tell', who: [{ kind: 'assignees' }, { kind: 'lead' }], text: t('rule.starter.overdueText') }]),
  },
  {
    id: 'merged', name: 'rule.starter.merged', hint: 'rule.starter.mergedHint', admin: true,
    build: ({ columns, projectId, t }) => rule({ on: 'pull_request', hook: hook(/git/i), what: 'merged' }, [to(columns, 'completed', projectId), { do: 'comment', text: t('rule.starter.mergedText') }]),
  },
  {
    id: 'alert', name: 'rule.starter.alert', hint: 'rule.starter.alertHint', admin: true,
    // Grafana took over Alertmanager's shape, so one description reads both.
    build: () => rule(
      {
        on: 'call', hook: hook(/grafana|alert|prometheus|monitor/i),
        key: 'alerts.0.fingerprint', done: { path: 'alerts.0.status', is: ['resolved'] },
      },
      [{ do: 'task', title: '{body.alerts.0.labels.alertname}', body: '{body.alerts.0.annotations.summary}\n\n{body.alerts.0.generatorURL}' }],
    ),
  },
];

export function startFrom(starter: Starter, projectId: string | null, t: Translate): { name: string; project_id: string | null; definition: RuleDefinition } {
  return { name: t(starter.name), project_id: projectId, definition: starter.build({ columns: columnsFor(projectId), projectId, t }) };
}

/** Whether a rule by this starter's name is there already, so it is not offered twice. */
export const alreadyThere = (starter: Starter, names: string[], t: Translate): boolean => names.some((name) => sameName(name, t(starter.name)));
