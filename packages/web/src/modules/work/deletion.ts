/**
 * What is said about deleting tasks, before and after.
 *
 * The sub-tasks are counted, at every depth, because they go as well: the
 * server takes a task's parts into the trash with it. The sentence here once
 * promised that they would stay, and over a selection it said nothing, so
 * "Delete 2 tasks?" removed three.
 *
 * Apart from `useDeleteTask`, which is JSX the test runner does not load.
 */
import type { Task } from '@kolibri/shared';
import type { Translate } from '../../kernel/i18n/i18n';
import { withSubtasks } from '../../kernel/sync/mutations';

/** How many go that nobody ticked. */
const under = (tasks: Task[]): number => withSubtasks(tasks.map((task) => task.id)).length - tasks.length;

export function deletionAsked(t: Translate, tasks: Task[]): string {
  const [{ identifier }] = tasks;
  const count = under(tasks);
  if (tasks.length === 1) return count ? t('task.deleteConfirmSubtasks', { identifier, count }) : t('task.deleteConfirm', { identifier });
  const asked = t('select.deleteConfirm', { count: tasks.length });
  return count ? `${asked} ${t('select.deleteUnder', { count })}` : asked;
}

export function deletionDone(t: Translate, tasks: Task[]): string {
  const [{ identifier }] = tasks;
  const count = under(tasks);
  if (tasks.length === 1) return count ? t('task.deletedSubtasks', { identifier, count }) : t('task.deleted', { identifier });
  const said = t('select.deleted', { count: tasks.length });
  return count ? t('select.deletedUnder', { said, count }) : said;
}
