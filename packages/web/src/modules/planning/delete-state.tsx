/**
 * Deleting a column without losing what is in it.
 *
 * A state used to be deleted by tombstoning its row and nothing else, and the
 * confirmation said as much: "tasks keep their current state id". What that
 * meant on the board was that every card in the column vanished. The board
 * draws one column per live state, and a task whose state is a tombstone
 * belongs to none of them — still there, still counted as open work, still
 * found by a search, and on no board at all. A project whose default state was
 * the one deleted went on handing that id to new tasks, on the client and on
 * the server alike (`defaults` in the work rules reads `default_state_id`
 * without asking whether it is alive), so cards kept vanishing after the
 * column had gone.
 *
 * So a column with work in it is emptied first, into one the person chooses —
 * by default the one `successorState` names — and the project's default
 * follows it. Shared by the board's column menu and the settings page, because
 * two ways of deleting a state that disagreed about its tasks would be worse
 * than either.
 *
 * What it does not do: re-point an automation triggered by the state. "When a
 * task enters Review, assign Anna" means nothing once Review has gone, and
 * re-pointing it at Done would invent a rule nobody wrote.
 */
import { useState, type ReactNode } from 'react';
import { mayEnter, successorState, type State } from '@kolibri/shared';
import { byId, list } from '../../kernel/sync/store';
import { byOrder } from '../../kernel/sync/mutations';
import { useSession } from '../../kernel/identity/session';
import { useT } from '../../kernel/i18n/i18n';
import { Sheet, useConfirm } from '../../kernel/design-system/ui/sheet';
import { Button } from '../../kernel/design-system/ui/button';
import { Select, formField } from '../../kernel/design-system/ui/field';
import { useToast } from '../../kernel/design-system/ui/toast';
import { removeState } from './state-removal';

interface Asking {
  state: State;
  /** How many tasks the column holds — all of them, not the ones a filter left on the board. */
  count: number;
  /** The columns this person may move work into. */
  targets: State[];
  target: string;
  resolve: (ok: boolean) => void;
}

export function useDeleteState(): { ask: (state: State) => Promise<boolean>; dialog: ReactNode } {
  const t = useT();
  const toast = useToast();
  const { role } = useSession();
  const plain = useConfirm();
  const [asking, setAsking] = useState<Asking | null>(null);

  const finish = (state: State, target: State | undefined) => {
    const undo = removeState(state, target);
    toast(t('state.deleted', { name: state.name }), { label: t('action.undo'), run: undo });
  };

  const ask = async (state: State): Promise<boolean> => {
    const all = list('state', (row) => row.project_id === state.project_id).sort(byOrder);
    const others = all.filter((row) => row.id !== state.id);
    // A project keeps one column: a board with none has nowhere to put a card.
    if (!others.length) return false;
    const count = list('task', (task) => task.state_id === state.id).length;
    if (!count) {
      if (!(await plain.confirm(t('project.deleteStateConfirm', { name: state.name })))) return false;
      // Nothing to move, but the default may still need somewhere to point.
      finish(state, successorState(state, all));
      return true;
    }
    const targets = others.filter((row) => mayEnter(row.allowed_roles, role));
    const target = successorState(state, [...targets, state]);
    return new Promise<boolean>((resolve) => setAsking({ state, count, targets, target: target?.id ?? '', resolve }));
  };

  const close = (ok: boolean) => {
    asking?.resolve(ok);
    setAsking(null);
  };

  const dialog = (
    <>
      {plain.dialog}
      {asking && (
        <Sheet
          title={t('state.deleteTitle', { name: asking.state.name })}
          onClose={() => close(false)}
          footer={
            <>
              <Button onClick={() => close(false)}>{t('action.cancel')}</Button>
              <Button
                variant="danger"
                disabled={!asking.target}
                onClick={() => {
                  finish(asking.state, byId('state', asking.target));
                  close(true);
                }}
              >
                {t('state.deleteAndMove')}
              </Button>
            </>
          }
        >
          {asking.targets.length ? (
            <div className={formField}>
              <label htmlFor="state-successor">{t('state.deleteMove', { count: asking.count })}</label>
              <Select
                id="state-successor"
                value={asking.target}
                onChange={(event) => setAsking({ ...asking, target: event.target.value })}
              >
                {asking.targets.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
              </Select>
            </div>
          ) : (
            <p>{t('state.deleteNoTarget', { count: asking.count })}</p>
          )}
        </Sheet>
      )}
    </>
  );

  return { ask, dialog };
}
