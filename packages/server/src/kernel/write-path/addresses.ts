/**
 * An address as somebody who may not hold it is shown it: where it leads, and
 * not how to get in.
 *
 * Slack, Discord and n8n have no password beside the address — whoever holds it
 * can post. So a row that carries one is written out differently for its two
 * kinds of reader; `serializeFor` in `repo.ts` is the one caller.
 */

const REST = '…';

/** `https://hooks.slack.com/services/T0/B0/x` as `https://hooks.slack.com/…`. Nothing in, nothing out. */
export function shortenAddress(value: unknown): unknown {
  if (value === null || value === undefined || value === '') return value;
  try {
    // `host`, which leaves out a user and a password typed into the address.
    const { protocol, host } = new URL(String(value));
    if (host) return `${protocol}//${host}/${REST}`;
  } catch { /* not an address, so nothing in it can be called its host */ }
  return REST;
}

/** The same for every address inside a sentence — a delivery's error names the one a redirect ended on. */
export const shortenAddressesIn = (value: unknown): unknown =>
  typeof value === 'string' ? value.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, (found) => String(shortenAddress(found))) : value;

/**
 * Whether this is a shortened address rather than one to post to.
 *
 * Whoever becomes an admin still holds the short one until their next pull, and
 * saving the form then would store it over the real one. No address that works
 * ends this way: the character has to be escaped in one.
 */
export const isShortened = (value: unknown): boolean => String(value ?? '').trim().endsWith(REST);
