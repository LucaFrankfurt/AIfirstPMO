/** Rules that are switched off without anybody having switched them off: why, in one sentence, and the list a copy or an import ends with. */
import { useT } from '../../i18n/i18n';
import { whyOff } from '../why-off';
import { Button } from './button';
import { Sheet } from './sheet';

/** One rule that came along switched off, as `carry.ts` on the server names it. */
export interface LeftOff {
  rule: string;
  /** What kind of thing is missing, or `rights`, `incomplete`, `unreadable`. */
  kind: string;
  /** What it was called; empty where the reader may not know. */
  name: string;
}

export function LeftOffSheet({ off, onClose }: { off: LeftOff[]; onClose: () => void }) {
  const t = useT();
  return (
    <Sheet title={t('rule.leftOff', { count: off.length })} onClose={onClose} footer={<Button variant="primary" onClick={onClose}>{t('action.done')}</Button>}>
      {off.some((entry) => entry.kind !== 'unreadable') && <p className="mt-0 text-body text-muted">{t('rule.leftOffHint')}</p>}
      <ul className="m-0 list-none p-0">
        {off.map((entry, index) => (
          <li className="border-t border-line py-2 first:border-t-0" key={index}>
            <span className="block break-words text-body font-medium">{entry.rule}</span>
            <span className="block break-words text-label text-soft">{whyOff(entry.kind, entry.name, t)}</span>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
