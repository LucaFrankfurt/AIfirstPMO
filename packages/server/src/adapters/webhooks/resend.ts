/**
 * Sending hooks out again when who may read their address has changed.
 *
 * What a device holds of a hook depends on who is asking (`addressForAdmins` in
 * the registry), and a delta pull only knows rows. So where the *answer* changes
 * and the row does not, the row's `seq` is moved by hand — the same move as
 * `resendUser` in the write path, and for the same reason. `updated_at` stays:
 * nobody edited anything.
 */
import { all, nextSeq, run, tx, type Row } from '../../kernel/platform/db/index.ts';
import { serverClock } from '../../kernel/write-path/bootstrap.ts';

/** Deleted ones too: a device keeps the tombstone, and the address in it. A number each, because a pull pages by it. */
export function resendHooks(workspaceId: string): void {
  for (const hook of all<Row>(`SELECT id FROM webhooks WHERE workspace_id = ?`, workspaceId)) {
    run(`UPDATE webhooks SET seq = ? WHERE id = ?`, nextSeq(), hook.id);
  }
}

/** Kept among the row's stamps, where `__deleted` already is; no device is sent those. */
const SENT = '__address_shortened';

/**
 * Hooks last sent while their whole address went to everybody, sent once more —
 * at boot, so the copies on members' devices are overwritten by the shortened
 * one. Returns how many.
 *
 * "Once" is asked of the row rather than of the instance, so a backup from
 * before this is covered too when it is restored. A hook made since is sent a
 * second time at the next start, and never again.
 */
export function resendHookAddresses(): number {
  const unsent = all<Row>(
    `SELECT id, clocks FROM webhooks WHERE json_extract(CASE WHEN json_valid(clocks) THEN clocks ELSE '{}' END, '$.${SENT}') IS NULL`,
  );
  if (!unsent.length) return 0;
  tx(() => {
    for (const hook of unsent) {
      let clocks: Record<string, unknown> = {};
      try { clocks = JSON.parse(String(hook.clocks ?? '{}')) as Record<string, unknown>; } catch { /* unreadable stamps are none */ }
      run(
        `UPDATE webhooks SET seq = ?, clocks = ? WHERE id = ?`,
        nextSeq(), JSON.stringify({ ...clocks, [SENT]: serverClock.now() }), hook.id,
      );
    }
  });
  return unsent.length;
}
