/**
 * Changing tasks from a screen: what a column will not have stays where it is,
 * and whoever did it reads why, or what is still missing, with a way back.
 *
 * One function for the board, the pickers and the selection, so a column asks
 * the same thing wherever a task comes into it.
 */
import type { Task } from '@kolibri/shared';
import { useToast } from '../../kernel/design-system/ui/toast';
import { useI18n } from '../../kernel/i18n/i18n';
import { updateTasks } from '../../kernel/sync/mutations';
import { gate, gateSentence } from '../planning/needs';

type Patch = Record<string, unknown> | ((task: Task) => Record<string, unknown>);

/** `said` is the sentence for what changed, where the caller has one, and `aside` one that is true either way; answers how many did. */
export function useChangeTasks(): (tasks: Task[], patch: Patch, said?: (count: number) => string, aside?: string) => number {
  const { t, locale } = useI18n();
  const toast = useToast();
  return (tasks, patch, said, aside) => {
    const asked = gate(tasks, typeof patch === 'function' ? patch : () => patch);
    const { count, undo } = updateTasks(asked.go, patch);
    const message = [said && count ? said(count) : '', aside, gateSentence(asked, t, locale)].filter(Boolean).join('. ');
    if (message) toast(message, count ? { label: t('action.undo'), run: undo } : undefined);
    return count;
  };
}
