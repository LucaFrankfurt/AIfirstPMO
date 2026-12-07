import type { ReactNode } from 'react';
import { cn } from '../cn';
import { buttonVariants } from './button';
import { Icon } from './icon';
import { Popover, PopoverContent, PopoverTrigger } from './popover';

/**
 * An explanation kept behind an "i", opened by a click, a tap or Enter.
 *
 * Made for a field's help text, which stood under its control at full length:
 * four select fields on a task carried four paragraphs of scale definitions,
 * pushed everything after them below the fold, and were read once and skipped
 * from then on. Behind the icon the text is one tap away and otherwise takes
 * no room at all.
 *
 * A popover and not `Tooltip`, on purpose. A tooltip opens on hover and focus,
 * and a touch screen has neither — on a phone, and in the iOS and Android
 * shells, the text would never appear — and it is drawn as a label for a
 * moment, not as a paragraph somebody stops to read. A popover opens on a tap,
 * stays open while it is read, and closes on Escape or a click anywhere else.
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
  return (
    <Popover>
      <PopoverTrigger
        type="button"
        aria-label={label}
        className={cn(buttonVariants({ variant: 'ghost', size: 'iconSm' }), 'size-6 -my-1', className)}
      >
        <Icon name="info" size={14} />
      </PopoverTrigger>
      <PopoverContent align="start" className="max-w-[min(20rem,90vw)] p-3 text-body">
        {children}
      </PopoverContent>
    </Popover>
  );
}
