/**
 * Selecting several rows and doing one thing to all of them.
 *
 * Its own docblock said it: "the hook and the checkbox live here and know
 * nothing about tasks". They sat in `modules/work/` anyway, which was fine
 * while work was the only list long enough to need them — and the day the page
 * tree needed the same three gestures the choice was between a second copy and
 * moving this down. `CLAUDE.md` says which, and a selection that behaves one
 * way on a board and another way in a wiki is the thing a copy guarantees.
 *
 * What stays in `modules/work/selection-bar.tsx` is the part that is actually
 * about tasks: the bar, which needs the task pickers, and the rule that shapes
 * it — **states and labels belong to a project**, so a selection spanning two
 * of them offers neither. `modules/pages/page-bulk.tsx` is the same arrangement
 * for pages. Every action either bar takes is an ordinary local write, so a
 * bulk change made on a train lands in the outbox with everything else.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type React from 'react';

export interface Selection {
  ids: Set<string>;
  count: number;
  has: (id: string) => boolean;
  /** `extend` is a shift-click: everything between the last click and this one. */
  toggle: (id: string, order: string[], extend?: boolean) => void;
  /** Select or clear a whole group in one go. */
  setMany: (ids: string[], selected: boolean) => void;
  clear: () => void;
}

export function useSelection(): Selection {
  const [ids, setIds] = useState<Set<string>>(() => new Set());
  const anchor = useRef<string | null>(null);

  const toggle = useCallback((id: string, order: string[], extend = false) => {
    setIds((current) => {
      const next = new Set(current);
      const from = anchor.current ? order.indexOf(anchor.current) : -1;
      const to = order.indexOf(id);
      // A shift-click with no anchor, or across a regrouping that moved the
      // anchor out of view, degrades to an ordinary click rather than nothing.
      if (extend && from !== -1 && to !== -1) {
        const [start, end] = from < to ? [from, to] : [to, from];
        for (const between of order.slice(start, end + 1)) next.add(between);
        return next;
      }
      if (next.has(id)) next.delete(id);
      else next.add(id);
      anchor.current = id;
      return next;
    });
  }, []);

  const setMany = useCallback((many: string[], selected: boolean) => {
    setIds((current) => {
      const next = new Set(current);
      for (const id of many) {
        if (selected) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }, []);

  return {
    ids,
    count: ids.size,
    has: (id) => ids.has(id),
    toggle,
    setMany,
    clear: useCallback(() => setIds(new Set()), []),
  };
}

/**
 * The checkbox in front of a row. Its own click, never the row's.
 *
 * On a pointer device it fades in on hover. There is no hover on a touch
 * screen, and a checkbox on every row turns a list into a form — so there it
 * stays hidden until a selection exists, and a long press starts one.
 */
export function SelectBox({
  id, order, selection, label,
}: { id: string; order: string[]; selection: Selection; label: string }) {
  return (
    <span
      className={`select-box${selection.count === 0 ? ' idle' : ''}`}
      onClick={(event) => {
        event.stopPropagation();
        selection.toggle(id, order, event.shiftKey);
      }}
    >
      {/* The click is handled on the wrapper, where `shiftKey` is available and
          a single `stopPropagation` keeps the row from opening. The input must
          not stop it itself, or a click on the box would reach nothing. */}
      <input type="checkbox" checked={selection.has(id)} aria-label={label} data-select={id} onChange={() => {}} />
    </span>
  );
}

/** Where a letter is a letter. A checkbox is an `input` too, and the one place the key is wanted most. */
const TYPING = 'input:not([type=checkbox]), textarea, select, [contenteditable], [role=textbox], [role=menu], [role=dialog]';

const boxes = () => [...document.querySelectorAll<HTMLElement>('[data-select]')];

/**
 * The keyboard's way into the bar over a selection, and back out.
 *
 * The bar is at the foot of the screen and at the end of the document, so from
 * a ticked row it lay behind every row below: eighty-nine presses of Tab in a
 * list of twenty-seven. `A` goes there, Escape goes back.
 *
 * And whatever is chosen there clears the selection, which takes the bar away
 * with the focus in it, and the next Tab began at the top of the page. So the
 * focus goes to the row the selection began at, or to the one that stands there
 * now where the change took it out of the list. Not after a click: a pointer is
 * where it is, and a lit checkbox far from it would only be a riddle.
 *
 * `shown` is whether the bar is on the screen. What comes back belongs on it.
 *
 * How far up it reaches is said on the page, as `--selection-bar`, and the
 * messages stand above that: they lay over the bar's own buttons, for the
 * seconds in which somebody going through a list wants the next one. Measured,
 * because the buttons wrap and a narrow window gives them two rows or three.
 */
export function useSelectionBar(selection: Selection, shown: boolean) {
  const bar = useRef<HTMLDivElement>(null);
  const pointed = useRef(false);
  const began = useRef<{ id: string; at: number } | null>(null);

  const back = useCallback(() => {
    const from = began.current;
    const all = boxes();
    (all.find((box) => box.dataset.select === from?.id) ?? all[Math.min(from?.at ?? 0, all.length - 1)])?.focus();
  }, []);

  useEffect(() => {
    if (!shown) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'a' || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest(TYPING)) return;
      event.preventDefault();
      pointed.current = false;
      bar.current?.querySelector('button')?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [shown]);

  // Before it is painted, so a message is never on it for a frame either.
  useLayoutEffect(() => {
    const node = bar.current;
    if (!shown || !node) return undefined;
    const page = document.documentElement.style;
    const say = () => page.setProperty('--selection-bar', `${Math.ceil(window.innerHeight - node.getBoundingClientRect().top)}px`);
    say();
    const watch = new ResizeObserver(say);
    watch.observe(node);
    return () => { watch.disconnect(); page.removeProperty('--selection-bar'); };
  }, [shown]);

  useEffect(() => {
    if (shown || !began.current || pointed.current) return undefined;
    // After the menu something was chosen in has handed the focus to its button, which has gone.
    const handle = setTimeout(() => {
      if (!document.activeElement || document.activeElement === document.body) back();
      began.current = null;
    }, 0);
    return () => clearTimeout(handle);
  }, [shown, back]);

  return {
    ref: bar,
    'aria-keyshortcuts': 'A',
    onFocus: () => {
      const [id] = selection.ids;
      if (id) began.current = { id, at: boxes().findIndex((box) => box.dataset.select === id) };
    },
    onPointerDown: () => { pointed.current = true; },
    onKeyDown: (event: React.KeyboardEvent) => {
      pointed.current = false;
      // Its own Escape. One pressed in a menu of the bar arrives here as well, and has closed the menu.
      if (event.key === 'Escape' && bar.current?.contains(event.target as Node)) back();
    },
  };
}

/** A stand-in so a row without selection can still call the hook unconditionally. */
export const EMPTY_SELECTION: Selection = {
  ids: new Set(),
  count: 0,
  has: () => false,
  toggle: () => {},
  setMany: () => {},
  clear: () => {},
};

/**
 * The click a long press ends in, kept from whatever it lands on.
 *
 * Not from the row that was pressed alone, which is what this did: the first
 * tick brings the boxes, the titles have less room and wrap, and the rows slide
 * down under the finger — so it is lifted over another one, and the click that
 * follows opened that task over the selection.
 */
function swallowClick(): void {
  const over = new AbortController();
  const once = { capture: true, signal: over.signal };
  document.addEventListener('click', (event) => { event.preventDefault(); event.stopPropagation(); over.abort(); }, once);
  // Some phones send none after a long hold, and the next one is somebody's own.
  document.addEventListener('pointerdown', () => over.abort(), once);
  document.addEventListener('pointerup', () => setTimeout(() => over.abort(), 400), once);
}

/**
 * Long press to start selecting, for the screens with no hover.
 *
 * Returns handlers for the row. Once something is selected the checkboxes are
 * visible and an ordinary tap is enough, so the long press only has to cover
 * the first one.
 */
export function useLongPressSelect(id: string, order: string[], selection: Selection) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };

  return {
    onPointerDown: (event: React.PointerEvent) => {
      // Mouse users have the checkbox on hover; holding a mouse button down
      // over a row is not a gesture anybody makes on purpose.
      if (event.pointerType === 'mouse') return;
      timer.current = setTimeout(() => {
        swallowClick();
        selection.toggle(id, order);
        // A press that became a selection should feel like it did something.
        navigator.vibrate?.(12);
      }, 450);
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onPointerMove: cancel,
  };
}
