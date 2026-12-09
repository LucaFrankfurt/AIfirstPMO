import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { cn } from '../cn';
import { buttonVariants } from './button';
import { Icon } from './icon';
import { Popover, PopoverContent, PopoverTrigger } from './popover';

/**
 * An explanation kept behind an "i": shown while a mouse rests on it, and held
 * open by a click, a tap or Enter.
 *
 * Made for a field's help text, which stood under its control at full length:
 * four select fields on a task carried four paragraphs of scale definitions,
 * pushed everything after them below the fold, and were read once and skipped
 * from then on. Behind the icon the text is one gesture away and otherwise
 * takes no room at all.
 *
 * A popover and not `Tooltip`, on purpose. A tooltip opens on hover and focus,
 * and a touch screen has neither — on a phone, and in the iOS and Android
 * shells, the text would never appear — and it is drawn as a label for a
 * moment, not as a paragraph somebody stops to read. So the popover is the
 * thing, and hover is added to it for the mouse alone:
 *
 *   - A mouse passing over opens it without taking the focus — a pointer
 *     crossing the form must not move the caret out of the field being typed
 *     in — and it closes when the mouse has left both the "i" and the text.
 *   - A click *pins* it. On an "i" the mouse has already opened, that click
 *     would otherwise have toggled it shut under the cursor, which reads as
 *     the click doing the opposite of what was asked.
 *   - A tap or Enter opens it pinned, as before, with the focus inside, and
 *     Escape, a click elsewhere or a second click closes it.
 *
 * The button is a 24px target, the WCAG minimum `check:a11y` holds every
 * control to, set into a line of label text by a negative margin. The target
 * is what can be hit; a label row that grew eight pixels whenever its field
 * had help would put the controls of one grid row out of line with each other.
 */
export function InfoTip({ label, children, className }: {
  /** What the button is called out loud: which thing it explains. */
  label: string;
  children: ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const pinned = useRef(false);
  const leaving = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(leaving.current), []);

  const stay = () => window.clearTimeout(leaving.current);
  const enter = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse') return;
    stay();
    setOpen(true);
  };
  // A moment's grace, so the mouse can cross the gap between the "i" and the text.
  const leave = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse' || pinned.current) return;
    stay();
    leaving.current = window.setTimeout(() => setOpen(false), 150);
  };

  return (
    <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) pinned.current = false; }}>
      <PopoverTrigger
        type="button"
        aria-label={label}
        className={cn(buttonVariants({ variant: 'ghost', size: 'iconSm' }), 'size-6 -my-1', className)}
        onPointerEnter={enter}
        onPointerLeave={leave}
        onClick={(event) => {
          if (open && !pinned.current) event.preventDefault();
          pinned.current = true;
        }}
      >
        <Icon name="info" size={14} />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="max-w-[min(20rem,90vw)] p-3 text-body"
        onPointerEnter={enter}
        onPointerLeave={leave}
        onOpenAutoFocus={(event) => { if (!pinned.current) event.preventDefault(); }}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}
