/**
 * One entry of a task's trail, as a sentence.
 *
 * It read "Ada Lovelace changed state": not from what, not to what, and under
 * the name of whoever's authority the write had, so a rule and a commit were
 * Ada too. Both values have always been in the row; what was missing is
 * somebody turning ids into the words the rest of the screen uses, and — since
 * a write records the door it came through — saying who it really was.
 *
 * Apart from the component so a test can read it; the runner does not load JSX.
 */
import type { Activity, EntityName, User } from '@kolibri/shared';
import { shortDate } from '../../kernel/design-system/format';
import type { IconName } from '../../kernel/design-system/ui/icon';
import { priorityKey, type Translate, type TranslationKey } from '../../kernel/i18n/i18n';
import { listAll } from '../../kernel/sync/store';

export interface TrailLine {
  who: string;
  /** Whose face stands beside it. None for a rule, a hook or the schedule: nobody was there. */
  person: User | null;
  icon: IconName;
  said: string;
}

/** What each field is called inside the sentence, and what an empty one is. */
const FIELDS: Record<string, { name: TranslationKey; none?: TranslationKey }> = {
  title: { name: 'task.activityOf.title' },
  state_id: { name: 'task.activityOf.state', none: 'task.noState' },
  priority: { name: 'task.activityOf.priority' },
  assignees: { name: 'task.activityOf.assignees' },
  reviewer_id: { name: 'task.activityOf.reviewer', none: 'common.nobody' },
  labels: { name: 'task.activityOf.labels' },
  due_date: { name: 'task.activityOf.due', none: 'due.groupNone' },
  start_date: { name: 'task.activityOf.start', none: 'due.groupNone' },
  cycle_id: { name: 'task.activityOf.cycle', none: 'task.noCycle' },
  module_id: { name: 'task.activityOf.module', none: 'task.noModule' },
  parent_id: { name: 'task.activityOf.parent', none: 'task.noParent' },
  project_id: { name: 'task.activityOf.project' },
  estimate: { name: 'task.activityOf.estimate' },
};

const NAMED: Record<string, EntityName> = {
  state_id: 'state', cycle_id: 'cycle', module_id: 'module', project_id: 'project', parent_id: 'task', labels: 'label',
};

/** Deleted rows included: what a column was called is still true of the day it was left. */
function nameOf(entity: EntityName, id: string, t: Translate): string {
  const row = (listAll(entity) as { id: string; name?: string; identifier?: string }[]).find((one) => one.id === id);
  return row?.name ?? row?.identifier ?? t('task.activityGone');
}

const idsIn = (value: string | null): string[] => {
  try {
    const ids: unknown = JSON.parse(value ?? '[]');
    return Array.isArray(ids) ? ids.map(String) : [];
  } catch {
    return [];
  }
};

/** What changed, without who did it. */
function whatChanged(entry: Activity, people: Map<string, User>, t: Translate): string {
  if (entry.verb === 'created') return t('task.activityCreated');
  if (entry.verb === 'deleted') return t('task.activityDeleted');
  if (entry.verb === 'restored') return t('task.activityRestored');
  if (entry.field === 'reporter') return t('task.activityAnswered');
  if (entry.field === 'archived') return t(entry.new_value === '1' ? 'task.activityArchived' : 'task.activityUnarchived');

  const field = String(entry.field);
  const about = FIELDS[field];
  if (!about) return t('task.activityChanged', { field: t('task.activitySomething') });

  // A list says what came and what went. Before and after side by side is two
  // rows of names to compare by eye for the one that is different.
  if (field === 'assignees' || field === 'labels') {
    const [was, is] = [idsIn(entry.old_value), idsIn(entry.new_value)];
    const named = (ids: string[]) => ids.map((id) =>
      field === 'assignees' ? people.get(id)?.name ?? t('common.someone') : nameOf('label', id, t)).join(', ');
    const [came, went] = [is.filter((id) => !was.includes(id)), was.filter((id) => !is.includes(id))];
    const what = [
      came.length ? t('task.activityAdded', { names: named(came) }) : '',
      went.length ? t('task.activityRemoved', { names: named(went) }) : '',
    ].filter(Boolean).join(', ');
    return what ? t('task.activityList', { field: t(about.name), what }) : t('task.activityChanged', { field: t(about.name) });
  }

  const said = (value: string | null): string => {
    if (value === null || value === '') return about.none ? t(about.none) : '–';
    if (field === 'priority') return t(priorityKey(value));
    if (field === 'reviewer_id') return people.get(value)?.name ?? t('common.someone');
    if (field === 'due_date' || field === 'start_date') return shortDate(value) || value;
    return NAMED[field] ? nameOf(NAMED[field], value, t) : value;
  };
  return t('task.activityFromTo', { field: t(about.name), from: said(entry.old_value), to: said(entry.new_value) });
}

/** Who it was, or what: a rule and a commit write under somebody's authority, and were not them. */
export function whoDid(entry: Pick<Activity, 'via' | 'cause_name'>, name: string, person: User | null, t: Translate): Omit<TrailLine, 'said'> {
  // `via` is missing on every line written before writes said how they came
  // about, and on what this build has no word for: both read as the person.
  const cause = entry.cause_name;
  switch (entry.via) {
    case 'assistant': return { who: t('task.via.assistant', { name }), person, icon: 'sparkle' };
    case 'api': return { who: t('task.via.api', { name }), person, icon: 'server' };
    case 'import': return { who: t('task.via.import', { name }), person, icon: 'copy' };
    // And by whom it was set off, where somebody was: named in words and not
    // with a face, because the rule did this. Nobody for a clock's, and nobody
    // for somebody this device has never heard of.
    case 'rule': return {
      who: !cause ? t('task.via.someRule') : person ? t('task.via.ruleBy', { name: cause, person: person.name }) : t('task.via.rule', { name: cause }), person: null, icon: 'bolt',
    };
    case 'hook': return { who: cause ? t('task.via.hook', { name: cause }) : t('task.via.commit'), person: null, icon: 'link' };
    case 'form': return { who: cause ? t('task.via.form', { name: cause }) : t('task.via.someForm'), person: null, icon: 'globe' };
    case 'visitor': return { who: t('task.via.visitor'), person: null, icon: 'headset' };
    case 'recurrence': return { who: t('task.via.schedule'), person: null, icon: 'refresh' };
    case 'cascade': return { who: t('task.via.schedule'), person: null, icon: 'calendar' };
    default: return { who: name, person, icon: 'users' };
  }
}

export function trailLine(entry: Activity, people: Map<string, User>, t: Translate): TrailLine {
  const person = people.get(entry.actor_id) ?? null;
  const said = whatChanged(entry, people, t);
  const cause = entry.via === 'cascade' ? entry.cause_name : null;
  return {
    ...whoDid(entry, person?.name ?? t('common.someone'), person, t),
    // Filed elsewhere with the task it is part of, or later because of the one it waits for.
    said: !cause ? said : entry.field === 'project_id' ? t('task.activityAlong', { said, task: cause }) : t('task.activityBecause', { said, blocker: cause }),
  };
}
