/**
 * Ticks with an order: what is shown first, in the order chosen, then what is
 * not shown. The arrows move a shown one up or down — the place of a column in
 * a table or of a tile on a dashboard is a decision, not an accident of the
 * order it was ticked in.
 *
 * Written for the roadmap's display sheet and moved down here when the
 * dashboard needed the same thing: two screens choosing "which, and in what
 * order" should not answer it two ways.
 */
import { useT } from '../../i18n/i18n';
import { Button } from './button';
import { Icon } from './icon';
import { checkRow } from './field';
import { cn } from '../cn';

export function OrderedTicks<T extends string>({ label, all, chosen, wordOf, onChange }: {
  label: string;
  all: readonly T[];
  chosen: T[];
  wordOf: (value: T) => string;
  onChange: (next: T[]) => void;
}) {
  const t = useT();
  const rows = [...chosen, ...all.filter((value) => !chosen.includes(value))];
  const move = (value: T, by: number) => {
    const index = chosen.indexOf(value);
    const next = [...chosen];
    next.splice(index, 1);
    next.splice(index + by, 0, value);
    onChange(next);
  };
  return (
    <fieldset className="mb-3">
      <legend className="mb-1 text-label font-[550] text-soft">{label}</legend>
      <ul className="grid">
        {rows.map((value) => {
          const index = chosen.indexOf(value);
          return (
            <li key={value} className="flex items-center gap-1">
              <label className={cn(checkRow, 'flex-1')}>
                <input
                  type="checkbox"
                  checked={index >= 0}
                  onChange={(event) => onChange(event.target.checked ? [...chosen, value] : chosen.filter((other) => other !== value))}
                />
                <span>{wordOf(value)}</span>
              </label>
              {index >= 0 && (
                <>
                  <Button size="iconSm" variant="ghost" disabled={index === 0} aria-label={t('action.moveUpNamed', { name: wordOf(value) })} onClick={() => move(value, -1)}>
                    <Icon name="chevronUp" size={13} />
                  </Button>
                  <Button size="iconSm" variant="ghost" disabled={index === chosen.length - 1} aria-label={t('action.moveDownNamed', { name: wordOf(value) })} onClick={() => move(value, 1)}>
                    <Icon name="chevronDown" size={13} />
                  </Button>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}
