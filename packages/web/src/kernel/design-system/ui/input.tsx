/**
 * A field to type into, and the box every field is drawn as.
 *
 * Apart from `field.tsx`, which has the dropdown too — and with it a popover.
 * The support window on other people's sites has one text field and no
 * dropdown, and for a day each of its visitors downloaded 24 KB of popover
 * because the two shared a file.
 */
import type { ComponentProps } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../cn';

/** The text controls, with one focus treatment between them. */
export const control = cva(
  'w-full text-fg placeholder:text-muted transition-shadow border rounded-sm '
  + 'outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/25 '
  + 'disabled:opacity-60 disabled:cursor-not-allowed aria-invalid:border-danger aria-invalid:ring-danger/25',
  {
    variants: {
      inputSize: {
        // 16px on a phone, because anything smaller makes iOS zoom the page in
        // on focus and never zoom back out.
        default: 'h-9 px-2.5 text-input sm:text-body',
        sm: 'h-8 px-2 text-input sm:text-label',
      },
      // The value alone until the pointer is on it. For a property beside its
      // name, where eleven boxes in a column were eleven boxes to look past.
      quiet: {
        true: 'h-8 border-transparent bg-transparent px-2.5 sm:text-label hover:bg-hover',
        false: 'border-line-strong bg-raised',
      },
    },
    defaultVariants: { inputSize: 'default', quiet: false },
  },
);

export const Input = ({ className, inputSize, quiet, ...props }: ComponentProps<'input'> & VariantProps<typeof control>) => (
  <input className={cn(control({ inputSize, quiet }), className)} {...props} />
);
