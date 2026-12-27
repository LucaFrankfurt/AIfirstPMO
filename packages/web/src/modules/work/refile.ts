/**
 * What is said about a move, and where the pane goes after one.
 *
 * Apart from `useRefile` and the pane, which are JSX the test runner does not
 * load.
 */
import type { LeftBehind } from '@kolibri/shared';
import type { Locale, Translate } from '../../kernel/i18n/i18n';
import type { Moved } from '../../kernel/sync/mutations';
import { byId } from '../../kernel/sync/store';

/** Names written out before the rest is a number: a selection of forty can leave a dozen labels behind. */
const NAMED = 3;

/** "Label legal and cycle Sprint 12 did not come along." — or nothing, when everything did. */
function leftSentence(t: Translate, locale: Locale, left: LeftBehind[]): string {
  const words = new Intl.ListFormat(locale, { type: 'conjunction' });
  const names = (kind: 'label' | 'cycle' | 'module', ids: (string | null)[]): string[] =>
    [...new Set(ids.map((id) => byId(kind, id)?.name).filter((name): name is string => !!name))];
  const kinds = [
    { key: 'task.leftLabel', names: names('label', left.flatMap((one) => one.labels)) },
    { key: 'task.leftCycle', names: names('cycle', left.map((one) => one.cycle_id)) },
    { key: 'task.leftModule', names: names('module', left.map((one) => one.module_id)) },
  ] as const;
  const lost = kinds.filter((kind) => kind.names.length);
  if (!lost.length) return '';

  const what = words.format(lost.map((kind) => {
    const more = kind.names.length - NAMED;
    const said = more > 0 ? [...kind.names.slice(0, NAMED), t('task.leftMore', { count: more })] : kind.names;
    return t(kind.key, { count: kind.names.length, names: words.format(said) });
  }));
  return t('task.leftBehind', {
    count: lost.reduce((sum, kind) => sum + kind.names.length, 0),
    what: what.charAt(0).toLocaleUpperCase(locale) + what.slice(1),
  });
}

/**
 * What a move did, in a sentence or two.
 *
 * It said "IDEA-1 moved to Website" and nothing else, whatever the move had
 * cost: a review that had become work in progress and a label that was gone
 * were for somebody to notice later, on another board. So it names the column
 * — of the tasks that were moved, not of the sub-tasks that followed them, and
 * only where they all landed in one — and everything that stayed behind.
 */
export function movedSentence(t: Translate, locale: Locale, asked: string[], projectId: string, moved: Moved): string {
  const roots = asked.filter((id) => moved.ids.includes(id)).map((id) => byId('task', id)!);
  const columns = new Set(roots.map((task) => task.state_id));
  const column = columns.size === 1 ? byId('state', [...columns][0])?.name : undefined;
  const name = byId('project', projectId)?.name ?? '';
  const project = column ? t('task.movedPlace', { project: name, state: column }) : name;

  const followed = moved.ids.length - roots.length;
  const said = roots.length > 1
    ? t('select.movedToProject', { count: moved.ids.length, project })
    // The sub-tasks came too, and saying so is the point: the card that left
    // the board is the one somebody dragged, and the other three rows that
    // left with it are not on screen to be noticed.
    : followed
      ? t('task.movedWithSubtasks', { task: roots[0].identifier, project, count: followed })
      : t('task.movedToProject', { task: roots[0].identifier, project });
  const left = leftSentence(t, locale, moved.left);
  return left ? `${said}. ${left}` : said;
}

/**
 * The task after this one that is still there once it has gone.
 *
 * `listed` is the screen behind as it was *before* the move, because by the
 * time the move is made the task is no longer on it and has no neighbours. A
 * sub-task listed under its parent went with it and is not the next thing to
 * look at.
 */
export function nextListed(listed: string[], taskId: string, moved: string[]): string | undefined {
  const at = listed.indexOf(taskId);
  return at < 0 ? undefined : listed.slice(at + 1).find((id) => !moved.includes(id));
}
