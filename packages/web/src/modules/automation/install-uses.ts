/** Which rules and buttons name something, handed to the dialogs that delete it. See `kernel/design-system/uses.ts`. */
import { refsOf, sameName, type Automation } from '@kolibri/shared';
import { provideUses, type Uses, type Who } from '../../kernel/design-system/uses';
import { api } from '../../kernel/sync/api';
import { update } from '../../kernel/sync/mutations';
import { byId, list, tables } from '../../kernel/sync/store';
import { currentWorkspace, flush, pull } from '../../kernel/sync/sync';
import { readRule } from './mirror';

/** Mirrors `mayEditRule` on the server, like `useMayEdit`, for somebody who is not a component. */
const mayEdit = (rule: Automation, who: Who): boolean =>
  who.admin || !!rule.project_id || (!!rule.created_by && rule.created_by === who.me);

/**
 * The rules one deletion would switch off, the way the server decides it.
 *
 * One for the whole workspace goes by the name: as long as another project
 * has a column called the same, it is not about this one.
 */
export const rulesUsing: Uses['of'] = (kind, id, who) => {
  const row = tables[kind].get(id);
  if (!row) return [];
  const namesake = kind !== 'template' && list(kind, (other) => other.id !== id && sameName(other.name, row.name)).length > 0;
  return list('automation', (rule) => rule.workspace_id === row.workspace_id && !!rule.enabled && (!!rule.project_id || !namesake))
    .filter((rule) => {
      const definition = readRule(rule);
      return !!definition && refsOf(definition).some((ref) => ref.kind === kind && ref.id === id);
    })
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((rule) => ({ id: rule.id, name: rule.name, mine: mayEdit(rule, who) }));
};

async function replace(kind: string, from: string, to: string, only?: string[]): Promise<string[]> {
  // The server has to know the one they are pointed at, which may be a minute old.
  await flush();
  const { back } = await api.post<{ back: string[] }>(`/api/workspaces/${currentWorkspace()}/rules/replace`, { kind, from, to, only });
  await pull();
  return back;
}

export function installRuleUses(): void {
  provideUses({
    of: rulesUsing,
    replace: async (kind, from, to) => {
      const back = await replace(kind, from, to);
      return async () => { if (back.length) await replace(kind, to, from, back); };
    },
    resume: (ids) => { for (const id of ids) if (byId('automation', id)) update('automation', id, { enabled: 1 }); },
  });
}
