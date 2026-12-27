/**
 * The writes behind deleting a column, apart from the dialog that asks.
 *
 * On their own so a test can drive them over the local mirror — the dialog is
 * JSX, which the test runner does not load. Why a column is emptied before it
 * goes at all is in `delete-state.tsx`.
 *
 * Two ways to the same board. With a connection the server does all of it in
 * one request, `removeStateAtOnce`: nobody moved those cards, so no rule runs
 * for them and nobody is told. Without one it is ordinary edits in the queue,
 * `removeState`, and each card arrives as a card somebody moved.
 */
import type { State } from '@kolibri/shared';
import { api, isOffline } from '../../kernel/sync/api';
import { byId, list, together } from '../../kernel/sync/store';
import { remove, restore, update } from '../../kernel/sync/mutations';
import { flush, pull } from '../../kernel/sync/sync';

/**
 * What the deletion takes along, as this device knows it, and the way back.
 *
 * Every task, not the ones a filter left on the board: a card hidden by
 * "assignee: me" is still in the column, and it would be the one to vanish.
 */
function contentsOf(state: State, target: State | undefined) {
  const cards = target ? list('task', (task) => task.state_id === state.id).map((task) => task.id) : [];
  const project = byId('project', state.project_id);
  const named = (['default_state_id', 'arrival_state_id'] as const).filter((field) => project?.[field] === state.id);
  const pointAt = (id: string | null) => {
    if (project && named.length) update('project', project.id, Object.fromEntries(named.map((field) => [field, id])));
  };
  const putBack = (): void => together(() => {
    restore('state', state.id);
    // Only the cards still where this put them: one somebody has moved on
    // since is a decision of theirs, not part of the delete.
    for (const id of cards) {
      if (byId('task', id)?.state_id === target!.id) update('task', id, { state_id: state.id });
    }
    pointAt(state.id);
  });
  return { cards, pointAt, putBack };
}

/**
 * Move every task in `state` to `target`, keep the columns the project names —
 * for new work and for arrivals — alive, then delete the state. Returns the
 * undo.
 */
export function removeState(state: State, target: State | undefined): () => void {
  const { cards, pointAt, putBack } = contentsOf(state, target);
  together(() => {
    for (const id of cards) update('task', id, { state_id: target!.id });
    pointAt(target?.id ?? null);
    remove('state', state.id);
  });
  return putBack;
}

/**
 * The same in one request, with what becomes of the rules: they use `rulesTo`
 * from then on, or are switched off. Returns the undo, which answers whether
 * the rules are back as well: without a connection the column and its cards
 * come back from here, and what a rule says is not this device's to write.
 */
export async function removeStateAtOnce(
  state: State, target: State | undefined, rulesTo: string | null,
): Promise<() => Promise<boolean>> {
  const { putBack } = contentsOf(state, target);
  // A card moved in here a moment ago has to be there, or it would arrive in a column that is gone.
  await flush();
  const { id } = await api.post<{ id: string }>(`/api/states/${state.id}/remove`, { tasks_to: target?.id ?? null, rules_to: rulesTo });
  await pull();
  return async () => {
    try {
      await flush();
      await api.post(`/api/states/${state.id}/remove/${id}/undo`);
    } catch (error) {
      if (!isOffline(error)) throw error;
      putBack();
      return false;
    }
    await pull();
    return true;
  };
}
