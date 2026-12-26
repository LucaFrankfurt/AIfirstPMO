/**
 * The key a receiver asks for.
 *
 * Our own signature proves a call came from here. Most of what somebody wants
 * to call does not check it: an n8n flow behind a header, an API with a token.
 * A URL with a password in it is refused on purpose (`outbound.ts`), so until
 * a hook could carry a header the answer was a flow in between.
 *
 * One per hook, sealed the way the vault seals, under a purpose of its own. It
 * is written and it is sent, and nothing reads it back out: a route says that
 * there is one and in which header. It belongs to the address it was typed for,
 * so it is dropped when the address moves to another host — otherwise whoever
 * may edit the address could send the key to themselves.
 */
import { afterCommit, get, nextSeq, run, tx, type Row } from '../../kernel/platform/db/index.ts';
import { publish } from '../../kernel/platform/bus.ts';
import { badRequest } from '../../kernel/platform/http.ts';
import { seal, unseal } from '../../kernel/platform/seal.ts';

/** Its own, for the reason in `seal.ts`: a value lifted out of another table does not open here. */
const PURPOSE = 'webhook-key';

/** A header's name, as HTTP spells one. */
const HEADER = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;
/** Said by every call already, or not a caller's to say. */
const TAKEN = /^(host|connection|content-.*|transfer-encoding|user-agent|cookie|expect|te|trailer|upgrade|proxy-.*|x-kolibri-.*)$/i;
/** What a header's value may hold. Not a line break: that would be a second header. */
const VALUE = /^[\x21-\x7e\x80-\xff](?:[\t\x20-\x7e\x80-\xff]{0,4094}[\x21-\x7e\x80-\xff])?$/;

export class KeyUnreadable extends Error {
  constructor() { super('The key of this connection cannot be read any more. Enter it again.'); }
}

export function setKey(hook: Row, header: unknown, value: unknown): void {
  const name = String(header ?? '').trim();
  const key = String(value ?? '').trim();
  if (!HEADER.test(name) || TAKEN.test(name)) throw badRequest('That is not a header a key can be sent in');
  if (!VALUE.test(key)) throw badRequest('That key is empty, too long, or has a character no header can carry');
  write(hook, name, seal(PURPOSE, key));
}

export const clearKey = (hook: Row): void => write(hook, null, null);

/** With a new `seq`, so the card on every administrator's device says which it is. */
function write(hook: Row, header: string | null, sealed: string | null): void {
  tx(() => {
    const seq = nextSeq();
    run(`UPDATE webhooks SET auth_header = ?, auth_value = ?, updated_at = ?, seq = ? WHERE id = ?`, header, sealed, Date.now(), seq, hook.id);
    afterCommit(() => publish({ workspaceId: String(hook.workspace_id), seq, kind: 'webhook' }));
  });
}

/** The header for one call, or nothing where the hook has no key. */
export function keyHeader(hook: Row): Record<string, string> {
  if (!hook.auth_header) return {};
  const value = unseal(PURPOSE, String(hook.auth_value ?? ''));
  if (value === null) throw new KeyUnreadable();
  return { [String(hook.auth_header)]: value };
}

/** Letters in a row that count as a piece of the key. A shorter key is one piece. */
const PIECE = 8;

/**
 * What the far end said, without our key in it: some of them repeat what they
 * were sent.
 *
 * Seldom as it was sent. An API answers "invalid key: sk_live_…" without the
 * `Bearer` in front, a redirect carries it encoded in an address, a user and a
 * password come back in the clear. So every piece of every form of it goes.
 */
export function withoutKey(hook: Row, said: string): string {
  const value = hook.auth_header ? unseal(PURPOSE, String(hook.auth_value ?? '')) : null;
  if (!value) return said;
  const [scheme, ...rest] = value.split(/\s+/);
  const key = rest.join(' ') || scheme;
  const plain = Buffer.from(key, 'base64').toString('utf8');
  const forms = [value, key, Buffer.from(key).toString('base64'), ...(/^basic$/i.test(scheme) ? [plain, ...plain.split(':')] : [])];
  const hidden = new Array<boolean>(said.length).fill(false);
  for (const form of new Set([...forms, ...forms.map(encodeURIComponent)])) {
    if (!form) continue;
    const size = Math.min(PIECE, form.length);
    for (let at = 0; at + size <= form.length; at += 1) {
      const piece = form.slice(at, at + size);
      for (let found = said.indexOf(piece); found >= 0; found = said.indexOf(piece, found + 1)) hidden.fill(true, found, found + size);
    }
  }
  return [...said].reduce((out, letter, at) => (hidden[at] ? (out.endsWith('•••') ? out : `${out}•••`) : out + letter), '');
}

const hostOf = (url: unknown): string => {
  try { return new URL(String(url)).origin; } catch { return ''; }
};

/** Called for every edit of a hook: its key does not follow the address to somebody else. */
export function keepKeyAtHome(row: Row, before: Row): void {
  if (hostOf(row.url) === hostOf(before.url)) return;
  const hook = get<Row>(`SELECT id, workspace_id, auth_header FROM webhooks WHERE id = ?`, row.id);
  if (hook?.auth_header) clearKey(hook);
}
