/**
 * What is open beside the list it came from.
 *
 * A task used to open as a dialog in the middle of the window, over the list it
 * was one of: reading five tasks was five times open, read, close, find the
 * next row. On a window with room the task stands to the right of the list now,
 * the list stays where it was, and pressing another row changes what is beside
 * it. Where there is no room it is the sheet it always was — the same
 * children, handed to the surface that fits.
 *
 * Not a dialog when it is docked, and that is the point of it: nothing behind
 * it is locked, so it has no trap and no backdrop. What a dialog did for a
 * keyboard is done here by hand — it takes the focus when something opens in
 * it, Escape closes it, and closing gives the focus back to the row.
 */
import { useEffect, useRef, type ReactNode } from 'react';
import { useT } from '../../i18n/i18n';
import { DOCK_QUERY, useMedia } from '../narrow';
import { Button } from './button';
import { Divider } from './divider';
import { Icon } from './icon';
import { Sheet } from './sheet';

/** The row, card or line on the screen behind that this pane was opened from: whatever opens one says so with `data-task`. */
const originOf = (id: string): HTMLElement | null => {
  const row = document.querySelector<HTMLElement>(`#content [data-task="${CSS.escape(id)}"]`);
  return row?.querySelector<HTMLElement>('button.title, .title button, [role="button"].title') ?? row;
};

export function Pane({
  of, label, title, tools, children, footer, onClose, expanded, onExpand,
}: {
  /** The id of what is shown: a new one moves the focus, and closing returns it there. */
  of: string;
  /** What a screen reader calls the region. */
  label: string;
  title: ReactNode;
  tools?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  /** Shown over the window although there is room beside it. */
  expanded: boolean;
  onExpand: (next: boolean) => void;
}) {
  const t = useT();
  const roomy = useMedia(DOCK_QUERY);
  const docked = roomy && !expanded;
  const pane = useRef<HTMLElement>(null);
  const shown = useRef(of);

  useEffect(() => {
    shown.current = of;
    const node = pane.current;
    // Stepping with the pane's own buttons keeps the keyboard on the button.
    if (docked && node && !node.contains(document.activeElement)) node.focus({ preventScroll: true });
  }, [of, docked]);

  useEffect(() => {
    if (!docked) return undefined;
    const node = pane.current;
    return () => {
      const at = document.activeElement;
      // Only when closing took the focus with it: somebody who closed the pane
      // by pressing something else is where they meant to be.
      if (at === null || at === document.body || node?.contains(at)) {
        const origin = originOf(shown.current);
        window.requestAnimationFrame(() => origin?.focus({ preventScroll: true }));
      }
    };
  }, [docked]);

  const buttons = (
    <>
      {tools}
      {roomy && (
        <Button
          variant="ghost" size="iconSm" onClick={() => onExpand(!expanded)}
          title={t(expanded ? 'pane.dock' : 'pane.expand')}
        >
          <Icon name={expanded ? 'dock' : 'expand'} size={15} />
        </Button>
      )}
    </>
  );

  if (!docked) {
    return <Sheet wide onClose={onClose} title={title} tools={buttons} footer={footer}>{children}</Sheet>;
  }

  return (
    <aside
      ref={pane} className="pane" tabIndex={-1} aria-label={label}
      onKeyDown={(event) => {
        // A menu or a sheet opened from in here answers Escape first and says
        // so; its keys arrive here all the same, through React's tree.
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.preventDefault();
        onClose();
      }}
    >
      <Divider name="pane" side="start" label={label} />
      <header className="pane-head">
        <span className="flex min-w-0 flex-1 items-center gap-1.5">{title}</span>
        {buttons}
        <Button variant="ghost" size="iconSm" onClick={onClose} title={t('action.close')}><Icon name="close" size={16} /></Button>
      </header>
      <div className="pane-body">{children}</div>
      {footer && <footer className="pane-foot">{footer}</footer>}
    </aside>
  );
}
