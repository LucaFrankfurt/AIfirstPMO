/**
 * What a task still lacks before it may come into a column.
 *
 * A project can say that nothing is started without somebody on it, or that
 * nothing is finished while a part of it is open. One function decides, over
 * the task as it would be, because every door asks it: the board before it
 * lets a card go, the server before it stores one, and a rule before it moves
 * one. See `guardNeeds` in the work rules and `planSteps` for the other two.
 */
import { COLUMN_NEEDS, type ColumnNeed, type ID, type State, type Task } from '../../kernel/registry/types.ts';

/** The two questions the task cannot answer about itself. */
export interface NeedLookup {
  /** Whether an unfinished task stands in its way. */
  blocked: (taskId: ID) => boolean;
  /** Whether a part of it is still open. */
  openSubtasks: (taskId: ID) => boolean;
}

/** What a column asks for, whatever the device or an older row holds. */
export function needsOf(state: Pick<State, 'needs'> | undefined): ColumnNeed[] {
  const raw: unknown = typeof state?.needs === 'string' ? parsed(state.needs) : state?.needs;
  return Array.isArray(raw) ? COLUMN_NEEDS.filter((need) => raw.includes(need)) : [];
}

function parsed(text: string): unknown {
  try { return JSON.parse(text); } catch { return []; }
}

/** Whether a task that lacks something is kept out. Anything but a plain 'refuse' only says so. */
export const refuses = (state: Pick<State, 'needs_mode'> | undefined): boolean => state?.needs_mode === 'refuse';

export function missingFor(
  state: Pick<State, 'needs'> | undefined,
  task: Pick<Task, 'id' | 'assignees' | 'due_date' | 'estimate' | 'reviewer_id'>,
  at: NeedLookup,
): ColumnNeed[] {
  return needsOf(state).filter((need) => {
    switch (need) {
      case 'assignee': return !task.assignees?.length;
      case 'due_date': return !task.due_date;
      // Nought is an estimate: somebody looked and said it is nothing.
      case 'estimate': return task.estimate === null || task.estimate === undefined;
      case 'reviewer': return !task.reviewer_id;
      case 'subtasks': return at.openSubtasks(task.id);
      case 'unblocked': return at.blocked(task.id);
    }
  });
}
