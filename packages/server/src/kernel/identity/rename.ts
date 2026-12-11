/**
 * Move an account to another email address, keeping everything it has done.
 *
 * Nothing in the database points at an address. Tasks, comments, time, chat,
 * memberships, sessions and tokens all name the account by its id, so the
 * address is one column on one row — and changing it is the whole of moving
 * somebody from a private address to a work one, or onto the address a single
 * sign-on provider will vouch for. What it must not be is an `UPDATE`: the row
 * is synced, and a write that does not move its `seq` reaches no device that
 * already has it. Every phone would go on showing the old address until the
 * account was next edited for some other reason. So it goes through
 * `writeEntity`, like any other change to a user.
 *
 * Two accounts are never merged here. If the new address already has an
 * account — somebody signed in through the provider before being moved, with
 * `KOLIBRI_OIDC_AUTO_CREATE` on — this refuses and says so, rather than
 * deciding on the operator's behalf whose history wins.
 */
import { get, tx, type Row } from '../platform/db/index.ts';
import { writeEntity } from '../write-path/repo.ts';
import { serverClock } from '../write-path/bootstrap.ts';
import { isEmailAddress } from '../mail/address.ts';

export interface Renamed {
  id: string;
  name: string;
  from: string;
  to: string;
}

/** Spelled the way sign-up and sign-in spell it, or the account is unreachable. */
const normalise = (address: string): string => address.trim().toLowerCase();

export function renameEmail(fromAddress: string, toAddress: string): Renamed {
  const from = normalise(fromAddress);
  const to = normalise(toAddress);
  if (!isEmailAddress(to)) throw new Error(`${JSON.stringify(toAddress)} is not an email address`);
  if (from === to) throw new Error(`${from} is already the address of that account`);

  return tx(() => {
    const account = get<Row>(`SELECT id, name, deleted_at FROM users WHERE email = ?`, from);
    if (!account) throw new Error(`No account uses ${from}`);
    if (account.deleted_at) throw new Error(`The account that used ${from} was deleted, so there is nothing to move`);

    // Deleted accounts count: the column is unique whether or not the row is
    // still in use, and the database's own refusal would say much less.
    const holder = get<Row>(`SELECT id, name, deleted_at FROM users WHERE email = ?`, to);
    if (holder?.deleted_at) throw new Error(`${to} still belongs to a deleted account, so it cannot be given to another`);
    if (holder) {
      throw new Error(
        `${to} already has an account of its own (${String(holder.name)}). Moving ${from} onto it would mean merging two accounts, which this does not do`,
      );
    }

    const id = String(account.id);
    writeEntity('user', id, { email: to }, { workspaceId: '', actorId: id, hlc: serverClock.now(), system: true });
    return { id, name: String(account.name), from, to };
  });
}
