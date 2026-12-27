/**
 * The changes no server took, as lines somebody can act on.
 *
 * A line has to say what it was about, in the reader's words. The queue knows
 * rows: a change to an "automation", or two of them that read the same because
 * one button had been pressed on two tasks and neither line said which.
 */
import { duration, type EntityName } from '@kolibri/shared';
import type { Translate, TranslationKey } from '../i18n/i18n';
import { byId } from '../sync/store';
import type { RejectedChange } from '../sync/sync';

/** What each kind of row is called where the app already has a word for one of it. A task is known by its number instead. */
const WORDS: Partial<Record<EntityName, TranslationKey>> = {
  page: 'trash.kindPage', project: 'trash.kindProject', product: 'trash.kindProduct', incident: 'trash.kindIncident', cycle: 'trash.kindCycle',
  module: 'trash.kindModule', comment: 'trash.kindComment', channel: 'trash.kindChannel', attachment: 'trash.kindFile', state: 'board.columnMenu',
  label: 'rule.if.label', template: 'tpl.one', meeting: 'meeting.untitled', budget: 'budget.budget', secret: 'security.secret', member: 'guide.node.member',
  message: 'guide.node.message', timeEntry: 'guide.node.time', component: 'estate.component', vendor: 'estate.vendor', application: 'incident.category.application',
};

export interface Refused {
  id: string;
  what: string;
  reason: string;
  /** It names tasks, and one that was cut off is one nobody can look after. */
  whole?: boolean;
}

/** Beyond this many tasks in one line, their numbers have to do. */
const BY_TITLE = 3;

const words = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * What a refused change was about: the words it carried, or — for a change
 * that carried none, such as taking a product off the roadmap — the name of
 * the row it was made to. Without that the line read "product" and nothing
 * else, which is a refusal nobody can act on.
 */
function about({ entity, entityId, patch, called }: RejectedChange, t: Translate): string {
  const row = (byId(entity, entityId) ?? called) as Record<string, unknown> | undefined;
  const text = words(patch.title ?? patch.name ?? patch.content ?? patch.body ?? patch.note ?? row?.title ?? row?.name);
  if (entity === 'task') return [words(row?.identifier), text].filter(Boolean).join(' ') || t('trash.kindTask');
  const word = WORDS[entity];
  const on = byId('task', words(patch.task_id ?? row?.task_id))?.identifier ?? called?.on;
  // Hours are what somebody has to book again, and nowhere else says how many they were.
  const hours = patch.minutes ? duration(Number(patch.minutes)) : '';
  return [word ? t(word) : on || text ? '' : entity, on, hours, text].filter(Boolean).join(' · ');
}

/** One line for each change, and one for a button however many tasks it was pressed on: it was pressed once. */
export function refusedLines(refused: readonly RejectedChange[], t: Translate): Refused[] {
  const lines = new Map<string, Refused & { tasks: string[] }>();
  for (const change of refused) {
    const { press, reason } = change;
    // One press is one name with the task behind it; see `pressHere`.
    const id = press ? `${change.id.replace(`:${press.task_id}`, '')} ${reason}` : change.id;
    const line = lines.get(id) ?? { id, reason, tasks: [], what: press ? words(byId('automation', change.entityId)?.name) : about(change, t) };
    if (press) line.tasks.push(press.task_id);
    lines.set(id, line);
  }
  return [...lines.values()].map(({ tasks, ...line }) => {
    const on = tasks.map((id) => byId('task', id)).filter((task) => !!task)
      .map((task) => (tasks.length > BY_TITLE ? task.identifier : `${task.identifier} ${task.title}`)).join(', ');
    return { ...line, what: [line.what, on].filter(Boolean).join(' · '), ...(tasks.length ? { whole: true } : {}) };
  });
}
