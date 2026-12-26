/**
 * What a column asks of a task, asked by the screen before it moves one.
 *
 * The server refuses a move that lacks what a column insists on, and finding
 * that out from a card that springs back a second later is finding it out the
 * hard way — or an hour later, on a train. So the board asks the same question
 * of the mirror first, does not let go of what would come back, and says what
 * is missing either way.
 *
 * Beside the columns, which are planning's, and not beside the board: the
 * settings that say what a column asks, and the question what becomes of a
 * column's cards when it is deleted, need it as well. The hook the board uses is
 * in `modules/work/use-gate.ts`, apart from this so a test can read it.
 */
import { missingFor, refuses, type ColumnNeed, type NeedLookup, type State, type Task } from '@kolibri/shared';
import type { Locale, Translate, TranslationKey } from '../../kernel/i18n/i18n';
import { defaultStateId } from '../../kernel/sync/mutations';
import { byId } from '../../kernel/sync/store';
import { blockedTasks, parentsOfOpen } from './open-work';

export interface Gate {
  /** The ones the change may be made to. */
  go: Task[];
  /** The ones that stay where they are. */
  kept: Task[];
  /** What kept them. */
  needs: ColumnNeed[];
  /** What the ones that went in are still missing, where the column only says so. */
  still: ColumnNeed[];
  /** The column that asked. */
  state?: State;
}

/** The two questions a task cannot answer about itself, worked out when first asked. `finishing`: what one change is finishing beside it. */
export function needLookup(finishing?: ReadonlySet<string>): NeedLookup {
  let blocked: Set<string> | null = null;
  let parents: Set<string> | null = null;
  return {
    blocked: (taskId) => (blocked ??= blockedTasks(finishing)).has(taskId),
    openSubtasks: (taskId) => (parents ??= parentsOfOpen(finishing)).has(taskId),
  };
}

/** Which of these tasks may take this change, and what is missing on the others. */
export function gate(tasks: Task[], patch: (task: Task) => Record<string, unknown>): Gate {
  const at = needLookup();
  const out: Gate = { go: [], kept: [], needs: [], still: [] };
  const [needs, still] = [new Set<ColumnNeed>(), new Set<ColumnNeed>()];
  for (const task of tasks) {
    const set = patch(task);
    const state = typeof set.state_id === 'string' && set.state_id !== task.state_id ? byId('state', set.state_id) : undefined;
    const missing = missingFor(state, { ...task, ...set } as Task, at);
    if (missing.length) out.state = state;
    if (missing.length && refuses(state)) {
      out.kept.push(task);
      missing.forEach((need) => needs.add(need));
    } else {
      out.go.push(task);
      missing.forEach((need) => still.add(need));
    }
  }
  return { ...out, needs: [...needs], still: [...still] };
}

/**
 * The same for a task that is about to be made in a column.
 *
 * Except in the one where new tasks start, which takes everything: what a task
 * lacks there is what it is there to be given. See `guardNeeds` on the server.
 */
export function gateNew(projectId: string, stateId: string | undefined, has: Partial<Task> = {}): Gate {
  const draft = { id: '', state_id: null, assignees: [], due_date: null, estimate: null, reviewer_id: null, ...has } as unknown as Task;
  return gate([draft], () => (stateId && stateId !== defaultStateId(projectId) ? { state_id: stateId } : {}));
}

/** "somebody on it, a due date and an estimate". */
export const sayNeeds = (needs: readonly string[], t: Translate, locale: Locale): string =>
  new Intl.ListFormat(locale, { type: 'conjunction' }).format(needs.map((need) => t(`need.say.${need}` as TranslationKey)));

/** What to say about it, or nothing. */
export function gateSentence({ kept, needs, still, state, go }: Gate, t: Translate, locale: Locale): string {
  const column = state?.name ?? '';
  return [
    kept.length === 1 && !go.length ? t('state.needsKept', { column, what: sayNeeds(needs, t, locale) }) : '',
    kept.length > 1 || (kept.length && go.length) ? t('state.needsKeptMany', { count: kept.length, column, what: sayNeeds(needs, t, locale) }) : '',
    still.length ? t('state.needsStill', { column, what: sayNeeds(still, t, locale) }) : '',
  ].filter(Boolean).join('. ');
}
