import * as Primitive from '@radix-ui/react-dialog';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from '../cn';
import { Icon } from './icon';

/**
 * A dialog, on Radix rather than on a `createPortal` and a keydown listener.
 *
 * What the hand-written one did not do, and could not be talked into doing
 * without becoming this: trap focus inside itself, return focus to whatever
 * opened it, mark the rest of the page `aria-hidden`, and hold the scroll
 * position of the page behind. Somebody using a keyboard could Tab straight out
 * of an open sheet and start editing the screen underneath it.
 *
 * It still looks like the sheet it replaces — full width from the bottom on a
 * phone, centred and bounded on a desktop — because that part was right.
 */
export const Dialog = Primitive.Root;
export const DialogTrigger = Primitive.Trigger;

/**
 * `full` is for a dialog whose content *is* the point — a diagram you have
 * opened in order to get close to it. `wide` widens a form; this one takes the
 * window, because the measurement that made it necessary was a picture drawn
 * at 0.28 of its own size.
 */
/**
 * Where the keyboard is when a dialog opens.
 *
 * Radix hands it to the first thing that can take it, and when that is a text
 * field it selects what is in it — which on a new form is the right place to
 * start typing. On a task it was the title: press Enter on a card, press `c`
 * for a new task out of habit, and the title of the task you had opened was
 * the letter `c`, saved on the way out. So a field that already holds
 * something is never handed the keyboard on opening; the dialog itself takes
 * it, Escape still closes, and Tab goes to the field when somebody means it.
 *
 * Radix asks only when nothing inside took focus with `autoFocus`, so a form
 * that says where it starts is not overruled.
 */
export function holdFocus(event: Event): void {
  const dialog = event.currentTarget as HTMLElement | null;
  const first = dialog?.querySelector<HTMLElement>(
    'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled])',
  );
  if (!first || !('value' in first) || !String((first as HTMLInputElement).value).trim()) return;
  if (first instanceof HTMLButtonElement) return;
  event.preventDefault();
  dialog!.focus({ preventScroll: true });
}

export function DialogContent({
  className, children, wide, full, closeLabel, ...props
}: ComponentProps<typeof Primitive.Content> & { wide?: boolean; full?: boolean; closeLabel: string }) {
  return (
    <Primitive.Portal>
      <Primitive.Overlay
        // A scrim and nothing more. It used to blur the page behind as well,
        // which made the one thing on screen that is not glass look like it.
        className="fixed inset-0 z-50 bg-[var(--overlay)] data-[state=open]:animate-in data-[state=closed]:animate-out motion-reduce:animate-none"
      />
      <Primitive.Content
        className={cn(
          'fixed z-50 flex flex-col overflow-hidden bg-raised text-fg shadow',
          'inset-x-0 bottom-0 max-h-[92dvh] rounded-t-xl border-t border-line',
          'sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:max-h-[86dvh] sm:-translate-x-1/2 sm:-translate-y-1/2',
          'sm:rounded-xl sm:border',
          full
            ? 'inset-x-2 bottom-2 top-2 max-h-none rounded-xl border sm:inset-4 sm:w-auto sm:max-h-none sm:translate-x-0 sm:translate-y-0 sm:left-4 sm:top-4'
            : wide ? 'sm:w-[min(940px,94vw)]' : 'sm:w-[min(560px,94vw)]',
          'outline-none data-[state=open]:animate-in data-[state=closed]:animate-out motion-reduce:animate-none',
          className,
        )}
        onOpenAutoFocus={holdFocus}
        // The line that says what just happened stands over the dialog, not
        // behind it. Pressing its Undo is not a press on the page: it used to
        // close the task somebody was putting back the way it was.
        onInteractOutside={(event) => { if ((event.target as Element | null)?.closest?.('.toast')) event.preventDefault(); }}
        {...props}
      >
        {children}
        <Primitive.Close
          className="absolute right-3 top-3 grid size-8 place-items-center rounded-sm text-muted transition-colors hover:bg-hover hover:text-fg outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
          aria-label={closeLabel}
        >
          <Icon name="close" size={16} />
        </Primitive.Close>
      </Primitive.Content>
    </Primitive.Portal>
  );
}

export const DialogTitle = ({ className, ...props }: ComponentProps<typeof Primitive.Title>) => (
  <Primitive.Title className={cn('truncate pr-10 text-title font-semibold', className)} {...props} />
);

/** Present but invisible: Radix warns without one, and a screen reader needs it. */
export const DialogDescription = Primitive.Description;

export const DialogHeader = ({ children }: { children: ReactNode }) => (
  <header className="flex items-center gap-2 border-b border-line px-4 py-3">{children}</header>
);

/** `body` is kept as a hook for the few screens and tests that reach for it. */
export const DialogBody = ({ children }: { children: ReactNode }) => (
  <div className="body min-h-0 flex-1 overflow-y-auto px-4 py-4">{children}</div>
);

export const DialogFooter = ({ children }: { children: ReactNode }) => (
  <footer className="flex items-center justify-end gap-2 border-t border-line px-4 py-3">{children}</footer>
);
