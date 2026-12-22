/**
 * Our own list on a real `<select>`, for the browsers that will not draw one.
 *
 * Chromium hands a select's popup to the stylesheet (`appearance: base-select`
 * in `app.css`) and needs nothing from here. Firefox and Safari do not, and
 * opened the operating system's list over every form: another font, a light box
 * on a dark screen.
 *
 * The `<select>` stays. It is what a `<label>` names, a form submits, a screen
 * reader announces and `onChange` listens to; only the opening is taken over,
 * and picking a row sets its value and says so with the event the browser would
 * have sent. Not under a finger: a phone's own wheel is better than a list with
 * rows this size, and its owner knows it.
 */
import { useEffect, useRef, useState, type ComponentProps, type KeyboardEvent } from 'react';
import { cn } from '../cn';
import { Icon } from './icon';
import { Popover, PopoverAnchor, PopoverContent } from './popover';

/** Whether the browser draws the list the stylesheet asks for. */
export const STYLED_BY_BROWSER = typeof CSS !== 'undefined' && CSS.supports('appearance', 'base-select');

interface Row { index: number; label: string; disabled: boolean; group?: string }

function rowsOf(select: HTMLSelectElement): Row[] {
  return [...select.options].filter((option) => !option.hidden).map((option) => {
    const group = option.parentElement instanceof HTMLOptGroupElement ? option.parentElement : null;
    return { index: option.index, label: option.label, disabled: option.disabled || !!group?.disabled, group: group?.label };
  });
}

/** What opens a select from the keyboard in one browser or another. */
const OPENS = new Set([' ', 'ArrowDown', 'ArrowUp', 'F4']);

export function ListedSelect({ onMouseDown, onKeyDown, ...props }: ComponentProps<'select'>) {
  const select = useRef<HTMLSelectElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [at, setAt] = useState(0);
  const typed = useRef({ text: '', when: 0 });

  const open = () => {
    const from = select.current;
    if (!from || from.disabled) return;
    const next = rowsOf(from);
    setRows(next);
    setAt(Math.max(0, next.findIndex((row) => row.index === from.selectedIndex)));
  };
  const pick = (row: Row | undefined) => {
    const to = select.current;
    if (!to || !row || row.disabled) return;
    setRows(null);
    if (to.selectedIndex === row.index) return;
    to.selectedIndex = row.index;
    to.dispatchEvent(new Event('input', { bubbles: true }));
    to.dispatchEvent(new Event('change', { bubbles: true }));
  };

  useEffect(() => {
    list.current?.querySelector('[data-at]')?.scrollIntoView({ block: 'nearest' });
  }, [at, rows]);

  const walk = (event: KeyboardEvent) => {
    if (!rows) return;
    const to = (from: number, by: number) => {
      let next = from;
      while (rows[next]?.disabled) next += by;
      if (rows[next]) setAt(next);
    };
    if (event.key === 'ArrowDown') to(at + 1, 1);
    else if (event.key === 'ArrowUp') to(at - 1, -1);
    else if (event.key === 'Home') to(0, 1);
    else if (event.key === 'End') to(rows.length - 1, -1);
    else if (event.key === 'Tab') setRows(null);
    else if (event.key === 'Enter' || (event.key === ' ' && Date.now() - typed.current.when > 700)) pick(rows[at]);
    else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      // Letters find a row, and the same letter again finds the next one.
      const now = Date.now();
      const text = (now - typed.current.when > 700 ? '' : typed.current.text) + event.key.toLowerCase();
      typed.current = { text, when: now };
      const same = [...text].every((letter) => letter === text[0]);
      const wanted = same ? text[0] : text;
      const start = same ? at + 1 : at;
      const found = [...rows.slice(start), ...rows.slice(0, start)]
        .find((row) => !row.disabled && row.label.toLowerCase().startsWith(wanted));
      if (found) setAt(rows.indexOf(found));
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    // Modal, so the wheel scrolls the list and not the sheet it was opened from.
    <Popover modal open={rows !== null} onOpenChange={(next) => { if (!next) setRows(null); }}>
      <PopoverAnchor asChild>
        <select
          ref={select}
          onMouseDown={(event) => {
            onMouseDown?.(event);
            if (event.button !== 0 || window.matchMedia('(pointer: coarse)').matches) return;
            event.preventDefault();
            event.currentTarget.focus();
            open();
          }}
          onKeyDown={(event) => {
            onKeyDown?.(event);
            if (event.defaultPrevented || !OPENS.has(event.key) || event.ctrlKey || event.metaKey) return;
            event.preventDefault();
            open();
          }}
          {...props}
        />
      </PopoverAnchor>
      <PopoverContent
        align="start" sideOffset={5}
        className="max-h-[min(360px,60dvh)] min-w-[max(var(--radix-popover-trigger-width),160px)] max-w-[min(420px,94vw)] overflow-y-auto border-line-strong p-1"
        onOpenAutoFocus={(event) => { event.preventDefault(); list.current?.focus(); }}
        onCloseAutoFocus={(event) => { event.preventDefault(); select.current?.focus(); }}
      >
        <div
          ref={list} role="listbox" tabIndex={0} className="outline-none"
          aria-label={select.current?.getAttribute('aria-label') ?? select.current?.labels?.[0]?.textContent ?? undefined}
          aria-activedescendant={rows ? `select-row-${at}` : undefined}
          onKeyDown={walk}
        >
          {rows?.map((row, position) => (
            <div key={row.index} role="presentation">
              {row.group && row.group !== rows[position - 1]?.group && (
                <div className="px-2.5 pb-1 pt-2 text-caption font-semibold text-muted" role="presentation">{row.group}</div>
              )}
              <div
                role="option" id={`select-row-${position}`} aria-selected={row.index === select.current?.selectedIndex}
                aria-disabled={row.disabled || undefined} data-at={position === at ? '' : undefined}
                className={cn(
                  'flex min-h-8 cursor-pointer items-center gap-2 rounded-sm px-2.5 py-1 text-body',
                  position === at && 'bg-hover',
                  row.index === select.current?.selectedIndex && 'font-semibold',
                  row.disabled && 'cursor-default text-muted',
                )}
                onPointerMove={() => { if (!row.disabled && position !== at) setAt(position); }}
                onClick={() => pick(row)}
              >
                <span className="min-w-0 flex-1">{row.label || ' '}</span>
                {row.index === select.current?.selectedIndex && <Icon name="check" size={15} className="text-accent" />}
              </div>
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
