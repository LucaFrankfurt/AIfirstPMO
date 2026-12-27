/**
 * The rows of a list that may be as long as the workspace.
 *
 * Every open task of every project is one screen, and with five thousand of
 * them it was five thousand rows in the document, each asking the cache its
 * own dozen questions at every write: opening took seconds, and so did every
 * word typed into the filter. A list up to `SHORT` rows is drawn as it always
 * was, which is nearly every list there is. A longer one is cut into stretches,
 * and only the ones near what somebody is looking at are drawn. The others are
 * a gap of the height they had, so the scroll bar tells the truth.
 *
 * What keeps working, and how:
 *
 * - **The keyboard.** A stretch is drawn well before it is in sight, so Tab
 *   always finds a next row; and one that holds the focus stays, however far
 *   it is scrolled away.
 * - **The task beside the list.** `keep` names the row that is open, whose
 *   stretch stays for the way back to it, and a moment longer: the focus is
 *   given back when the task has been closed already. What reads the order off
 *   the screen asks `drawnOrLeftOut`, which knows the rows that are not there.
 * - **Headings.** They belong to the list and not to a stretch, so all of them
 *   are there, and the one that sticks has its whole group to stick to.
 * - **The columns of a table** are as wide as the widest thing in them, and
 *   that is among the rows that are not there as well: see `Widths`.
 * - **Selecting, sorting, filtering** never read the document to begin with.
 *
 * What does not is the browser's own search, which finds what is drawn. The
 * filter above the list finds all of it.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';

/** Up to here a list is simply drawn. */
const SHORT = 200;
/** How many rows come and go together. */
const STRETCH = 40;
/** How far outside of what is in sight a stretch is drawn already: a screen or so, either way. */
const AHEAD = 900;
/** How long the stretch of a row that was open is there after it, in milliseconds: until the focus is back on the row. */
const LINGERS = 300;

/** Whether a list of so many rows is cut up at all. */
export const isLong = (total: number): boolean => total > SHORT;

const leftOut = new WeakMap<Element, readonly string[]>();

/** The ids of a list in the order of the screen, those of the rows it has left out included. */
export const drawnOrLeftOut = (within: string, field: string): string[] =>
  [...document.querySelectorAll<HTMLElement>(`${within} [data-${field}], ${within} [data-stretch]`)]
    .flatMap((node) => (node.dataset[field] ? [node.dataset[field]] : leftOut.get(node) ?? []));

export interface RowSize { each: number; learn: (height: number) => void }

/** How high a row of this list is: guessed at first, and measured once, from the first stretch that is drawn. */
export function useRowSize(guess: number): RowSize {
  const [measured, setMeasured] = useState(0);
  return { each: measured || guess, learn: (height) => setMeasured((now) => now || height) };
}

export function LongRows<T extends { id: string }>({ rows, total, before, keep, size, table, head, children }: {
  /** One group's rows, out of `total` in the whole list, with `before` of them above. */
  rows: T[];
  total: number;
  before: number;
  /** A row that stays drawn wherever it is. */
  keep?: string;
  size: RowSize;
  /** The rows of a table with this many columns, and a row to head them. */
  table?: number;
  head?: ReactNode;
  children: (row: T) => ReactNode;
}) {
  if (!isLong(total)) return table ? <tbody>{head}{rows.map(children)}</tbody> : <>{rows.map(children)}</>;
  const stretches: T[][] = [];
  for (let at = 0; at < rows.length; at += STRETCH) stretches.push(rows.slice(at, at + STRETCH));
  return (
    <>
      {table && head && <tbody>{head}</tbody>}
      {stretches.map((own, at) => (
        <Stretch
          key={at} rows={own} table={table} size={size} draw={children}
          first={before + at * STRETCH < STRETCH * 2} keep={!!keep && own.some((row) => row.id === keep)}
        />
      ))}
    </>
  );
}

function Stretch<T extends { id: string }>({ rows, table, size, draw, first, keep }: {
  rows: T[]; table?: number; size: RowSize; draw: (row: T) => ReactNode;
  /** Among the first of the list, which are in sight before anything has been measured. */
  first: boolean;
  keep: boolean;
}) {
  const node = useRef<HTMLElement | null>(null);
  const [near, setNear] = useState(first || typeof IntersectionObserver !== 'function');
  const [kept, setKept] = useState(keep);
  const height = useRef(0);
  const drawn = near || keep || kept;

  useEffect(() => {
    if (keep) setKept(true);
    if (keep || !kept) return undefined;
    const timer = setTimeout(() => {
      // It has the focus now, and one that has the focus stays.
      if (node.current?.contains(document.activeElement)) setNear(true);
      setKept(false);
    }, LINGERS);
    return () => clearTimeout(timer);
  }, [keep, kept]);

  // What the observer needs of the latest render, which it outlives.
  const now = useRef({ drawn, count: rows.length, learn: size.learn });
  now.current = { drawn, count: rows.length, learn: size.learn };

  useEffect(() => {
    const own = node.current;
    if (!own || typeof IntersectionObserver !== 'function') return undefined;
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      const tall = entry.boundingClientRect.height;
      // Not on screen at all, like a list behind another screen: that says nothing about what is near.
      if (!tall) return;
      if (now.current.drawn) {
        height.current = tall / now.current.count;
        now.current.learn(height.current);
      }
      if (entry.isIntersecting) setNear(true);
      // Taken away from under the keyboard, the focus would start again at the top of the page.
      else if (!own.contains(document.activeElement)) setNear(false);
    }, { root: own.closest('#content'), rootMargin: `${AHEAD}px 0px` });
    observer.observe(own);
    return () => observer.disconnect();
  }, []);

  const ref = (own: HTMLElement | null) => {
    node.current = own;
    if (!own) return;
    if (drawn) leftOut.delete(own);
    else leftOut.set(own, rows.map((row) => row.id));
  };
  const gap = drawn ? 0 : (height.current || size.each) * rows.length;
  if (table) {
    return (
      <tbody ref={ref} data-stretch="">
        {drawn ? rows.map(draw) : <tr aria-hidden="true"><td colSpan={table} style={{ height: gap, padding: 0 }} /></tr>}
      </tbody>
    );
  }
  return <div ref={ref} data-stretch="" style={drawn ? undefined : { height: gap }}>{drawn && rows.map(draw)}</div>;
}

/**
 * What makes the columns of a long table as wide as they are, in a row of no
 * height at its head.
 *
 * A browser gives a column the width of the widest thing in it, and with a
 * stretch that comes or goes that was another one: every column behind the
 * title moved sideways under somebody who was only scrolling down. Here are the
 * widest of the whole list, so the table is laid out as if all of it were there.
 * `cells` is a cell for each column, with a `Widest` in it.
 */
export function Widths({ cells }: { cells: ReactNode }) {
  return <tbody aria-hidden="true"><tr style={{ visibility: 'hidden' }}>{cells}</tr></tbody>;
}

/** The contents of one column that may be its widest. As wide as they are, and not a pixel high. */
export const Widest = ({ children }: { children: ReactNode }) => <div className="h-0 overflow-hidden">{children}</div>;

/**
 * The end of what is drawn of a column that goes on: more of it when somebody
 * gets near.
 *
 * For a board, where a card is dropped between the cards that are there. What
 * is drawn is always the beginning of the column, so the place among them is
 * the place in it. `rest` are the ids of the others, for `drawnOrLeftOut`.
 */
export function Further({ rest, onNear }: { rest: readonly string[]; onNear: () => void }) {
  const node = useRef<HTMLDivElement | null>(null);
  const near = useRef(onNear);
  near.current = onNear;
  useEffect(() => {
    if (!node.current) return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) near.current();
    }, { root: node.current.parentElement, rootMargin: `${AHEAD}px 0px` });
    observer.observe(node.current);
    return () => observer.disconnect();
  }, []);
  const ref = (own: HTMLDivElement | null) => {
    node.current = own;
    if (own) leftOut.set(own, rest);
  };
  return <div ref={ref} data-stretch="" className="h-px flex-none" />;
}
