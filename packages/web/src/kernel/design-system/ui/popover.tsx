import * as Primitive from '@radix-ui/react-popover';
import type { ComponentProps } from 'react';
import { cn } from '../cn';
import { floatingSurface, overMessages } from './surface';

/**
 * A panel hung off a button, for the things a menu is the wrong shape for.
 *
 * `MenuContent` is a column of full-width rows at least thirteen rem across,
 * which is right for a list of commands and wrong for six emoji — those came
 * out as a tall ladder with two hundred pixels of empty space beside them. A
 * popover holds whatever it is given and is sized by its content.
 *
 * Same borders, same shadow, same open animation as the menu: this is a
 * different shape, not a different look. Solid, though, where a menu is glass.
 * A menu is a column of words read for a second; this holds fields and a grid
 * of numbers, and on a machine that blurs in software or not at all the form
 * underneath was legible between them.
 */
export const Popover = Primitive.Root;
export const PopoverTrigger = Primitive.Trigger;
/**
 * What a popover hangs off when nothing was pressed to open it: a point in a
 * page — where a selection was, or a chip on a line — rather than a button.
 */
export const PopoverAnchor = Primitive.Anchor;

export function PopoverContent({ className, sideOffset = 6, ...props }: ComponentProps<typeof Primitive.Content>) {
  return (
    <Primitive.Portal>
      <Primitive.Content
        sideOffset={sideOffset}
        collisionPadding={10}
        className={cn(
          'p-1', floatingSurface, overMessages, 'bg-raised backdrop-blur-none',
          'data-[state=open]:animate-in data-[state=closed]:animate-out motion-reduce:animate-none',
          className,
        )}
        {...props}
      />
    </Primitive.Portal>
  );
}
