/**
 * The tasks a text names, by their keys.
 *
 * Shared, because it is asked twice about a call from another system: by the
 * server when it arrives, and by the builder about the last one that did.
 */

/** `WEB-12`, `fixes WEB-12`, `feature/web-12-login` — anything that names a task. */
export const REFERENCE = /\b([A-Za-z][A-Za-z0-9]{0,9})-(\d{1,7})\b/g;

/** How much of a text is read for them, and how many of them are looked up. */
const MAX_READ = 50_000;
const MAX_KEYS = 500;

/** In the order they are named, each once, as a task writes its own. */
export const keysNamed = (text: string): string[] => [...new Set(
  [...text.slice(0, MAX_READ).matchAll(REFERENCE)].map((match) => `${match[1].toUpperCase()}-${match[2]}`),
)].slice(0, MAX_KEYS);
