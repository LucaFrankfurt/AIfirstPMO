/**
 * The writes behind deleting a column, apart from the dialog that asks.
 *
 * On their own so a test can drive them over the local mirror — the dialog is
 * JSX, which the test runner does not load. Why a column is emptied before it
 * goes at all is in `delete-state.tsx`.
 */
import type { State } from '@kolibri/shared';
import { byId, list } from '../../kernel/sync/store';
import { remove, restore, update } from '../../kernel/sync/mutations';

/**
 * Move every task in `state` to `target`, keep the project's default alive,
 * then delete the state. Returns the undo.
 *
 * Every task, not the ones a filter left on the board: a card hidden by
 * "assignee: me" is still in the column, and it would be the one to vanish.
 */
export function removeState(state: State, target: State | undefined): () => void {
  const moved = target ? list('task', (task) => task.state_id === state.id).map((task) => task.id) : [];
  for (const id of moved) update('task', id, { state_id: target!.id });
  const project = byId('project', state.project_id);
  const wasDefault = !!project && project.default_state_id === state.id;
  if (wasDefault) update('project', project.id, { default_state_id: target?.id ?? null });
  remove('state', state.id);

  return () => {
    restore('state', state.id);
    // Only the cards still where this put them: one somebody has moved on
    // since is a decision of theirs, not part of the delete.
    for (const id of moved) {
      if (byId('task', id)?.state_id === target!.id) update('task', id, { state_id: state.id });
    }
    if (wasDefault) update('project', project.id, { default_state_id: state.id });
  };
}
