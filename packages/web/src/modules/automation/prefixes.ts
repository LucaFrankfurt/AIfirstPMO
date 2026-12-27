/**
 * The `[words]` open titles begin with and nobody has a label for.
 *
 * The step that turns a prefix into a label leaves those alone, and rightly: a
 * label nobody asked for is one more in every menu. But a team that writes
 * "[Legal]" in its titles has usually never made that label, and the rule then
 * looks as if it did not work. So the builder names the words, and whoever may
 * create labels does it there with a click.
 */
import { isDoneGroup, nameKey, sameName, titleLabels } from '@kolibri/shared';
import { byId, list } from '../../kernel/sync/store';
import { labelsIn } from './mirror';

export interface Prefix { word: string; /** In how many open titles. */ count: number }

/** `projectId` is the rule's own, or null for every project; `to` the one an earlier step has moved the task to, whose labels count then. */
export function prefixesWithout(projectId: string | null, to: string | null = null): Prefix[] {
  const known = new Map<string, string[]>();
  const has = (where: string, word: string): boolean => {
    if (!known.has(where)) known.set(where, labelsIn(where).map((label) => label.name));
    return known.get(where)!.some((name) => sameName(name, word));
  };
  const found = new Map<string, Prefix>();
  for (const task of list('task', (row) => !row.archived && row.title.trimStart().startsWith('[') && (!projectId || row.project_id === projectId))) {
    if (isDoneGroup(byId('state', task.state_id)?.group_key)) continue;
    // A rule for every project does not come into a private one, and a label for everybody would tell everybody the word.
    if (!projectId && byId('project', task.project_id)?.visibility === 'private') continue;
    const words = new Map<string, string>();
    titleLabels(task.title, (word) => {
      // One letter is a box somebody has ticked, "[x]", and no name for anything.
      if ([...word].length > 1 && !has(to ?? task.project_id, word)) words.set(nameKey(word), word);
      return null;
    });
    for (const [key, word] of words) {
      const prefix = found.get(key);
      if (prefix) prefix.count += 1;
      else found.set(key, { word, count: 1 });
    }
  }
  return [...found.values()].sort((a, b) => b.count - a.count || a.word.localeCompare(b.word));
}
