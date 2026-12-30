/**
 * Who is speaking, as something you can tell apart without reading.
 *
 * The site, the assistant and a colleague wore one mark — a chat bubble in the
 * site's colour — so the moment a person took over from the model did not show.
 * Now the site speaks from a square with the chat's own sign in it, the model
 * with it, and a person is round and has their own initials.
 */
import { cn } from '../../kernel/design-system/cn';

/**
 * The site's own mark: a kolibri in a speech bubble, the same as on the button
 * (`public/widget.js`). It was the first letter of the widget's name, which
 * says nothing to a visitor who has never seen that name. The assistant
 * answers under it, because it speaks for the site — a sign, not a face: it is
 * no person and is not drawn as one.
 */
export function SiteMark({ size = 28 }: { size?: number }) {
  return (
    <span
      aria-hidden="true"
      className="inline-flex flex-none items-center justify-center rounded-sm bg-accent-soft text-accent"
      style={{ width: size, height: size }}
    >
      <svg width={Math.round(size * 0.72)} height={Math.round(size * 0.72)} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 2.6c5.6 0 9.6 3.6 9.6 8.3s-4 8.3-9.6 8.3c-1 0-2-.1-2.9-.35L4.9 21.3l.7-4.1C3.6 15.7 2.4 13.5 2.4 10.9 2.4 6.2 6.4 2.6 12 2.6z" />
        <path fill="currentColor" stroke="none" d="M5.6 7.7l4.7.9c.6-.8 1.5-1.2 2.5-1.1.5-1.1 2.1-2.7 5-3.3.3 2.7-.9 5-2.7 6.2-.1 2.7-2 4.7-5.5 6 .9-1.4 1.2-2.7.9-4-.2-.9-.6-1.7-.7-2.5z" />
      </svg>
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
