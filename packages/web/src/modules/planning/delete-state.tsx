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
 * The rules that name the column are asked about rather than decided for. "When
 * a task enters Review, assign Anna" means nothing once Review has gone, and
 * pointing it at Done without a word would invent a rule nobody wrote. Leaving
 * it at that was wrong too: the rule stopped, and the person who could have
 * said "then use Abnahme" was at this dialog and was not told. So it names
 * them, and offers another column or switching them off. Which rules those are
 * comes through `kernel/design-system/uses.ts`.
 *
 * With a connection all of it is one request, and quiet: the cards have not
 * been moved by anybody, so no rule runs for them and nobody hears that their
 * work was sent back. Without one it still works, card by card, and the dialog
 * says what is different. See `state-removal.ts`.
 */
import { useState, type ReactNode } from 'react';
import { mayEnter, successorState, type State } from '@kolibri/shared';
import { byId, list } from '../../kernel/sync/store';
import { byOrder } from '../../kernel/sync/mutations';
import { useMe, useRunsWorkspace, useSession } from '../../kernel/identity/session';
import { resumeUses, usesHere, usesOf, type Use } from '../../kernel/design-system/uses';
import { isOffline } from '../../kernel/sync/api';
import { UsedBy, type UseChoice } from '../../kernel/design-system/ui/used-by';
import { useI18n } from '../../kernel/i18n/i18n';
import { Sheet, useConfirm } from '../../kernel/design-system/ui/sheet';
import { Button } from '../../kernel/design-system/ui/button';
import { Select, formField } from '../../kernel/design-system/ui/field';
import { failure, useAction, useToast } from '../../kernel/design-system/ui/toast';
import { gate } from './needs';
import { removeState, removeStateAtOnce } from './state-removal';

interface Asking {
  state: State;
  /** How many tasks the column holds — all of them, not the ones a filter left on the board. */
  count: number;
  /** The columns this person may move work into. */
  targets: State[];
  target: string;
  /** The rules and buttons that name it, every other column, and the one they are to use instead. */
  uses: Use[];
  /** The ones for every project that stay on and will find no such column here, said in a sentence. */
  wide: string;
  others: State[];
  choice: UseChoice;
  resolve: (ok: boolean) => void;
}

export function useDeleteState(): { ask: (state: State) => Promise<boolean>; dialog: ReactNode } {
  const { t, locale } = useI18n();
  const toast = useToast();
  const { role } = useSession();
  const me = useMe();
  const admin = useRunsWorkspace();
  const { run, busy } = useAction();
  const plain = useConfirm();
  const [asking, setAsking] = useState<Asking | null>(null);

  /** Said and done, with the way back. `apart` where the cards had to go one by one. */
  const done = (state: State, undo: () => void | Promise<void>, apart = false) => {
    toast([t('state.deleted', { name: state.name }), apart ? t('state.deleteApart') : ''].filter(Boolean).join('. '), {
      label: t('action.undo'),
      run: () => void Promise.resolve().then(undo).catch((error) => toast(failure(error, t))),
    });
  };

  const here = (state: State, target: State | undefined, paused: Use[], apart: boolean) => {
    const undo = removeState(state, target);
    done(state, () => {
      undo();
      // Not before the column is back: a rule may not name one that is gone.
      resumeUses(paused.filter((use) => use.mine).map((use) => use.id));
    }, apart);
  };

  const finish = async ({ state, target, count, uses, others, choice }: Asking) => {
    const to = count ? byId('state', target) : successorState(state, [...others, state]);
    if (!navigator.onLine && !choice) return here(state, to, uses, !!count);
    try {
      const undo = await removeStateAtOnce(state, to, choice);
      done(state, async () => {
        if (await undo()) return;
        // The column is back from here. What the rules say is written by the server alone.
        if (choice) throw new Error(t('state.rulesStay'));
        resumeUses(uses.filter((use) => use.mine).map((use) => use.id));
      });
    } catch (error) {
      // The rules would need the server, so nothing is deleted. Without any, it is a deletion like one in a tunnel.
      if (choice || !isOffline(error)) throw error;
      here(state, to, uses, !!count);
    }
  };

  const ask = async (state: State): Promise<boolean> => {
    const all = list('state', (row) => row.project_id === state.project_id).sort(byOrder);
    const others = all.filter((row) => row.id !== state.id);
    // A project keeps one column: a board with none has nowhere to put a card.
    if (!others.length) return false;
    const count = list('task', (task) => task.state_id === state.id).length;
    const uses = usesOf('state', state.id, { me, admin });
    const wide = usesHere(state.id);
    const wideSaid = wide.length ? t('state.deleteHere', { names: new Intl.ListFormat(locale, { type: 'conjunction' }).format(wide) }) : '';
    if (!count && !uses.length) {
      if (!(await plain.confirm([t('project.deleteStateConfirm', { name: state.name }), wideSaid].filter(Boolean).join(' ')))) return false;
      // Nothing to move, but the default may still need somewhere to point.
      here(state, successorState(state, all), [], false);
      return true;
    }
    // Nor one that would send some of them back for what they lack: this moves
    // every card or none, and is about the column rather than about them.
    const inside = list('task', (task) => task.state_id === state.id);
    const targets = others.filter((row) => mayEnter(row.allowed_roles, role) && !gate(inside, () => ({ state_id: row.id })).kept.length);
    const target = successorState(state, [...targets, state]);
    // The rules go where the cards go, unless somebody says otherwise. That is
    // a request to the server, so without a connection it is not the default.
    const choice = navigator.onLine && uses.some((use) => use.mine) ? target?.id ?? null : null;
    return new Promise<boolean>((resolve) => setAsking({ state, count, targets, target: target?.id ?? '', uses, wide: wideSaid, others, choice, resolve }));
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
                disabled={busy || (!!asking.count && !asking.target)}
                onClick={() => void run(async () => {
                  // Closed when it is done, so that nothing is deleted when it fails.
                  await finish(asking);
                  close(true);
                })}
              >
                {t(asking.count ? 'state.deleteAndMove' : 'action.delete')}
              </Button>
            </>
          }
        >
          {!asking.count ? (
            <p className="mt-0">{t('project.deleteStateConfirm', { name: asking.state.name })}</p>
          ) : asking.targets.length ? (
            <div className={formField}>
              <label htmlFor="state-successor">{t('state.deleteMove', { count: asking.count })}</label>
              <Select
                id="state-successor"
                value={asking.target}
                onChange={(event) => setAsking({
                  ...asking, target: event.target.value,
                  choice: asking.choice === asking.target ? event.target.value : asking.choice,
                })}
              >
                {asking.targets.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
              </Select>
              <p className="m-0 text-label text-muted">{t(navigator.onLine ? 'state.deleteQuiet' : 'state.deleteApart')}</p>
            </div>
          ) : (
            <p>{t('state.deleteNoTarget', { count: asking.count })}</p>
          )}
          {asking.uses.length > 0 && (
            <UsedBy
              kind="state" uses={asking.uses} targets={asking.others} choice={asking.choice}
              onChoice={(choice) => setAsking({ ...asking, choice })}
            />
          )}
          {asking.wide && <p className="mb-0 mt-2 text-label text-muted">{asking.wide}</p>}
        </Sheet>
      )}
    </>
  );

  return { ask, dialog };
}
