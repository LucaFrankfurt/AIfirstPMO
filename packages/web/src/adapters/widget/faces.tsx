/**
 * Who is speaking, as something you can tell apart without reading.
 *
 * The site, the assistant and a colleague wore one mark — a chat bubble in the
 * site's colour — so the moment a person took over from the model did not show.
 * Now the site speaks from a square with its letter in it, the model with it,
 * and a person is round and has their own initials.
 */
import { cn } from '../../kernel/design-system/cn';

/** The site's own mark: the first letter of the widget's name. The assistant answers under it, because it speaks for the site. */
export function SiteMark({ name, size = 28 }: { name: string; size?: number }) {
  return (
    <span
      aria-hidden="true"
      className="inline-flex flex-none items-center justify-center rounded-sm bg-accent-soft font-bold leading-none text-accent"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.5) }}
    >
      {[...name.trim()][0]?.toUpperCase() ?? '?'}
    </span>
  );
}

function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return [words[0], words.length > 1 ? words[words.length - 1] : ''].map((word) => [...(word ?? '')][0] ?? '').join('').toUpperCase();
}

/** Told apart by the name, so two people beside each other are two people. */
const GROUNDS = ['#d7e3f4', '#f1ddd0', '#dcead6', '#e7dcf0'];

/** By the first name alone: it is all the start page is given, and somebody is one colour from there to their answer. */
function groundOf(name: string): string {
  const first = name.trim().split(/\s+/)[0] ?? '';
  return GROUNDS[[...first].reduce((sum, letter) => sum + (letter.codePointAt(0) ?? 0), 0) % GROUNDS.length];
}

export function Face({ name, initials, size = 28, className }: { name: string; initials?: string; size?: number; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn('inline-flex flex-none items-center justify-center rounded-full font-semibold leading-none', className)}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.38), background: groundOf(name), color: '#22303f' }}
    >
      {initials ?? initialsOf(name)}
    </span>
  );
}
