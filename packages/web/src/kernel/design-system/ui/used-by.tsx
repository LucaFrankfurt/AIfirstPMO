/** What to do with the rules and buttons that name something about to be deleted: the question on its own, and the dialog that asks it. */
import { useId, useRef, useState, type ReactNode } from 'react';
import { useI18n, useT } from '../../i18n/i18n';
import { replaceUses, usesOf, type Use, type UsedKind, type Who } from '../uses';
import { Button } from './button';
import { Select, checkRow } from './field';
import { Sheet, useConfirm } from './sheet';
import { useAction } from './toast';

export interface Target { id: string; name: string }
/** The one they use from now on, or null for "switch them off". */
export type UseChoice = string | null;

export function UsedBy({ kind, uses, targets, choice, onChoice }: {
  kind: UsedKind; uses: Use[]; targets: Target[]; choice: UseChoice; onChoice: (next: UseChoice) => void;
}) {
  const { t, locale } = useI18n();
  const group = useId();
  const online = navigator.onLine;
  const words = (list: Use[]) => new Intl.ListFormat(locale, { type: 'conjunction' }).format(list.map((use) => use.name));
  const mine = uses.filter((use) => use.mine);
  const others = uses.filter((use) => !use.mine);
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0">
      <legend className="p-0 text-body font-medium">{t(`uses.${kind}`)}</legend>
      <ul className="mb-2 mt-1 ps-5 text-body">
        {uses.map((use) => <li key={use.id} className="break-words">{use.name}</li>)}
      </ul>
      {mine.length > 0 && (
        <>
          {targets.length > 0 && (
            <>
              <label className={checkRow}>
                <input type="radio" name={group} disabled={!online} checked={choice !== null} onChange={() => onChoice(targets[0].id)} />
                <span>
                  <span>{t(`uses.instead.${kind}`)}</span>
                  {!online && <span className="text-label text-muted">{t('uses.offline')}</span>}
                </span>
              </label>
              {choice !== null && (
                <Select className="mb-1 ms-6 w-[calc(100%-24px)]" value={choice} aria-label={t('uses.which')} onChange={(event) => onChoice(event.target.value)}>
                  {targets.map((target) => <option key={target.id} value={target.id}>{target.name}</option>)}
                </Select>
              )}
            </>
          )}
          <label className={checkRow}>
            <input type="radio" name={group} checked={choice === null} onChange={() => onChoice(null)} />
            <span>
              <span>{t('uses.off')}</span>
              <span className="text-label text-muted">{t('uses.offHint')}</span>
            </span>
          </label>
        </>
      )}
      {others.length > 0 && <p className="mb-0 mt-1 text-label text-muted">{t('uses.notYours', { names: words(others) })}</p>}
    </fieldset>
  );
}

interface Asking {
  kind: UsedKind;
  id: string;
  message: string;
  uses: Use[];
  targets: Target[];
  choice: UseChoice;
  resolve: (ok: boolean) => void;
}

/**
 * Before something is deleted: the plain question where no rule names it, and
 * otherwise what becomes of the ones that do. Resolves once they have been
 * pointed elsewhere, so whoever asked can go on and delete.
 */
export function useConfirmUsed(who: Who): {
  ask: (kind: UsedKind, id: string, message: string, targets: Target[]) => Promise<boolean>; dialog: ReactNode;
} {
  const t = useT();
  const plain = useConfirm();
  const { run, busy } = useAction();
  const [asking, setAsking] = useState<Asking | null>(null);
  const waiting = useRef<Asking | null>(null);
  waiting.current = asking;

  const ask = (kind: UsedKind, id: string, message: string, targets: Target[]): Promise<boolean> => {
    const uses = usesOf(kind, id, who);
    if (!uses.length) return plain.confirm(message);
    // Which other label or template would do is a guess nobody asked for, so
    // the dialog opens on what a deletion has always done.
    return new Promise((resolve) => setAsking({ kind, id, message, uses, targets, choice: null, resolve }));
  };
  const close = (ok: boolean) => {
    waiting.current?.resolve(ok);
    setAsking(null);
  };
  const dialog = (
    <>
      {plain.dialog}
      {asking && (
        <Sheet
          title={t('action.confirmTitle')}
          onClose={() => close(false)}
          footer={(
            <>
              <Button onClick={() => close(false)}>{t('action.cancel')}</Button>
              <Button
                variant="danger" disabled={busy}
                onClick={() => void run(async () => {
                  if (asking.choice) await replaceUses(asking.kind, asking.id, asking.choice);
                  close(true);
                })}
              >
                {t('action.delete')}
              </Button>
            </>
          )}
        >
          <p className="mt-0">{asking.message}</p>
          <UsedBy
            kind={asking.kind} uses={asking.uses} targets={asking.targets} choice={asking.choice}
            onChoice={(choice) => setAsking({ ...asking, choice })}
          />
        </Sheet>
      )}
    </>
  );
  return { ask, dialog };
}
