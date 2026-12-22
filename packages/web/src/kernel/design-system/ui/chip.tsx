import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { cn } from '../cn';

/**
 * A small piece of metadata — and whether it is a fact or a control.
 *
 * A **fact** is plain text: a due date, a state, a count, what kind of thing
 * this row is. It was a grey box 32px tall, the height a thumb needs, on the
 * reasoning that some chips navigate and a row of two sizes reads as a
 * mistake. Counted on one project screen, 112 chips were drawn and five of
 * them did anything: the other 107 were boxes that looked pressable and were
 * not, and every list in the app was a wall of them. A fact now looks like
 * the sentence it is part of, and two in a row are kept apart by a dot
 * (`.fact` in `app.css`) rather than by a box around each.
 *
 * A **control** — `interactive`, or `held` for something that carries its own
 * remove button — keeps the box and the 32px, because then the box is true.
 *
 * Chips carry a colour from the data often enough that `style` stays the right
 * tool for that one property.
 */
export const chipVariants = cva(
  'inline-flex max-w-full items-center gap-1.5 whitespace-nowrap',
  {
    variants: {
      tone: {
        default: 'text-soft',
        // A fact that is the live one of its kind; a chosen option.
        on: 'font-medium text-accent',
      },
      interactive: {
        true: 'h-8 cursor-pointer rounded-sm border border-transparent bg-fill px-2.5 text-label leading-[30px] '
          + 'transition-colors hover:bg-active outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
        false: '',
      },
      /** A thing somebody put here, with a way to take it out again inside it. */
      held: {
        true: 'h-8 rounded-sm border border-transparent bg-fill px-2.5 text-label leading-[30px]',
        false: '',
      },
    },
    compoundVariants: [
      { interactive: false, held: false, class: 'fact text-label' },
      { interactive: true, tone: 'on', class: 'bg-accent-soft hover:bg-accent-soft/70' },
      { held: true, tone: 'on', class: 'bg-accent-soft' },
    ],
    defaultVariants: { tone: 'default', interactive: false, held: false },
  },
);

export function Chip({ className, tone, interactive, held, ...props }: ComponentProps<'span'> & VariantProps<typeof chipVariants>) {
  return <span className={cn(chipVariants({ tone, interactive, held }), className)} {...props} />;
}

/** The coloured dot some chips carry — a label's colour, a state's group. */
export const chipDot = 'size-[7px] flex-none rounded-full';
