/**
 * The line between two columns, to be moved.
 *
 * The widths were ours: 224px of panel, 372 of inbox, 448 or 540 of an open
 * task. On a 2560px window that left a list of short titles 1300px wide beside
 * a description wrapped at 540, and no way to say otherwise.
 *
 * A divider knows what somebody asked for and nothing about what is allowed.
 * It writes `--width-<name>`, and `app.css` holds that between a least and a
 * most where it lays the column out. So the limits are in one place and follow
 * the window: a width chosen on a desk monitor gives way on a laptop, and is
 * there again back at the desk. What is kept after a drag is what was drawn,
 * not what the pointer asked for.
 *
 * Kept on this device and never synced, as whether the panel is folded is:
 * a width is about a screen and not about a person.
 */
import { useLayoutEffect, useRef, useState } from 'react';
import { useT } from '../../i18n/i18n';
import { cn } from '../cn';

const KEY = (name: string) => `kolibri.width.${name}`;
/** One press of an arrow key, and one with Shift held. */
const STEP = 16;
const STRIDE = 80;

/** What this device asked for, or null for the width it comes with. */
export function keptWidth(name: string): number | null {
  try {
    const kept = Number(localStorage.getItem(KEY(name)));
    return Number.isFinite(kept) && kept > 0 ? kept : null;
  } catch { return null; }
}

function keep(name: string, width: number | null): void {
  try {
    if (width === null) localStorage.removeItem(KEY(name));
    else localStorage.setItem(KEY(name), String(width));
  } catch { /* private window: it lasts as long as the page does */ }
}

function ask(name: string, width: number | null): void {
  const root = document.documentElement.style;
  if (width === null) root.removeProperty(`--width-${name}`);
  else root.setProperty(`--width-${name}`, `${Math.max(0, Math.round(width))}px`);
}

export function Divider({ name, side, label }: {
  /** Names the custom property and what is kept: `--width-inbox`. */
  name: string;
  /**
   * Which edge of the column it stands on. At its start it is inside the
   * column; at its end it comes after it, because the one column that has it
   * there scrolls, and would take the line along.
   */
  side: 'start' | 'end';
  /** What the column is called, for whoever cannot see which one this moves. */
  label: string;
}) {
  const t = useT();
  const bar = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const held = useRef<{ x: number; from: number; before: number | null; moved: boolean } | null>(null);

  const column = () => (side === 'start' ? bar.current?.parentElement : bar.current?.previousElementSibling) as HTMLElement | null;
  const drawn = () => column()?.offsetWidth ?? 0;
  /** +1 where moving right makes the column wider. */
  const towards = () => ((side === 'end') === (getComputedStyle(bar.current!).direction !== 'rtl') ? 1 : -1);

  // Before the first paint, or every load would show the old width and jump.
  useLayoutEffect(() => {
    ask(name, keptWidth(name));
    const node = column();
    if (!node || typeof ResizeObserver === 'undefined') return undefined;
    const watch = new ResizeObserver(() => setWidth(node.offsetWidth));
    watch.observe(node);
    return () => watch.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `column` reads refs and `side`, which never changes for one divider
  }, [name]);

  const settle = () => {
    const now = drawn();
    ask(name, now);
    keep(name, now);
    // Said at once: the observer answers a frame later, and a screen reader
    // reads the value out on the key that changed it.
    setWidth(now);
  };
  const reset = () => { ask(name, null); keep(name, null); setWidth(drawn()); };

  const letGo = () => {
    const was = held.current;
    if (!was) return;
    held.current = null;
    delete document.documentElement.dataset.resizing;
    // A press that moved nothing is half of a double click, not a choice.
    if (was.moved) settle();
  };

  return (
    <div
      ref={bar}
      role="separator"
      aria-orientation="vertical"
      aria-label={t('divider.label', { name: label })}
      // Of the window, because the range is 0 to 100 unless something says
      // otherwise; the text is what is read out.
      aria-valuenow={Math.min(100, Math.round((width / window.innerWidth) * 100))}
      aria-valuetext={`${width} px`}
      title={t('divider.hint')}
      tabIndex={0}
      className={cn('divider', side === 'start' ? 'at-start' : 'at-end')}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        held.current = { x: event.clientX, from: drawn(), before: keptWidth(name), moved: false };
        document.documentElement.dataset.resizing = '';
      }}
      onPointerMove={(event) => {
        const start = held.current;
        if (!start) return;
        // Let go where nobody told us: outside the window, or over a dialog of
        // the system's. The line would follow a hand that holds nothing.
        if (event.buttons === 0) { letGo(); return; }
        const by = event.clientX - start.x;
        // A hand that trembles between the two presses of a double click.
        if (!start.moved && Math.abs(by) < 3) return;
        start.moved = true;
        ask(name, start.from + by * towards());
      }}
      onLostPointerCapture={letGo}
      onDoubleClick={reset}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && held.current) {
          // Escape during a drag puts it back, and closes nothing around it.
          ask(name, held.current.before);
          held.current = null;
          delete document.documentElement.dataset.resizing;
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          const by = event.shiftKey ? STRIDE : STEP;
          ask(name, drawn() + by * towards() * (event.key === 'ArrowRight' ? 1 : -1));
          settle();
        } else if (event.key === 'Home' || event.key === 'End') {
          // Asked for the impossible, and given the least or the most there is.
          ask(name, event.key === 'Home' ? 0 : window.innerWidth);
          settle();
        } else if (event.key === 'Enter') {
          reset();
        } else return;
        event.preventDefault();
      }}
    />
  );
}
