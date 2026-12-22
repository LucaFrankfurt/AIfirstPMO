import { cva } from 'class-variance-authority';

/**
 * A row in a list you navigate with.
 *
 * A function rather than a component, because the same row is a `<button>` in
 * one place, a `<Link>` in another and a `NavLink` in the sidebar — and which
 * of those it is matters. A sidebar entry is a link, so it opens in a new tab;
 * a row that runs an action is a button, so it announces as one.
 *
 * The selected state is read from `aria-current` rather than from a class,
 * which means the styling and the thing a screen reader announces cannot come
 * apart. `NavLink` sets it for free.
 */
export const navItem = cva(
  // The current row is a piece of the page laid on the panel: the content's
  // own surface with a hairline round it, so the row and the screen it opened
  // are the same white. Its words go to full ink and one weight up, which is
  // the part that survives a screen that renders colours badly.
  'flex w-full min-h-9 cursor-pointer select-none items-center gap-2.5 rounded-sm '
  + 'border border-transparent bg-transparent px-2.5 py-1.5 text-start text-body text-soft transition-colors '
  + 'hover:bg-active hover:text-fg outline-none focus-visible:ring-2 focus-visible:ring-accent/60 '
  + 'aria-[current=page]:border-line aria-[current=page]:bg-bg aria-[current=page]:font-medium aria-[current=page]:text-fg',
  {
    variants: {
      active: { true: 'border-line bg-bg font-medium text-fg hover:bg-bg', false: '' },
    },
    defaultVariants: { active: false },
  },
);

/** The number at the end of a nav row — unread, open, whatever it counts. */
export const navCount = 'ms-auto text-caption text-muted tabular-nums';

/**
 * One of the five areas in the rail: its icon with its word under it.
 *
 * The word stays. The rail before this one was icons alone, and nine of the
 * twenty-two places it listed shared a drawing with another — a column of
 * squares somebody had to hover one at a time. Five things fit with their
 * names on, which is most of why there are five.
 *
 * Its colours are the rail's own (`--rail-*`), in both themes; see `app.css`.
 */
export const railItem =
  'relative flex h-[54px] w-16 shrink-0 cursor-pointer select-none flex-col items-center justify-center gap-1 '
  + 'rounded border-none bg-transparent p-0 text-caption text-rail-fg transition-colors '
  + 'hover:bg-rail-on/60 hover:text-rail-on-fg outline-none focus-visible:ring-2 focus-visible:ring-rail-on-fg/80 '
  + 'aria-[current=true]:bg-rail-on aria-[current=true]:font-semibold aria-[current=true]:text-rail-on-fg';
