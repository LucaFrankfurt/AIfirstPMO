/**
 * What the instance's model used, a day at a time, in the split it is billed in.
 *
 * Counted where it was asked from: a support widget's calls on the widget
 * (`assistant_usage`, in the support module), a workspace's own — a task read
 * back, a board drawn — on the workspace (`ai_usage`, here). Until 2 December
 * 2026 only the widgets were counted, so a workspace that reviewed tasks and
 * drew boards spent the key where nobody could see it: a board is minutes of
 * HTML, the most expensive single thing the model is asked for, and the one
 * figure the screens did not have.
 *
 * The day, the shape of a total and the sum are this file's, and the support
 * module reads them from here, so a widget's thirty days and a workspace's are
 * the same arithmetic.
 */
import { all, get, run, type Row } from '../../kernel/platform/db/index.ts';
import type { AiUsage } from './model.ts';

/** The server's own date, which is the day a budget and a usage count are counted in. */
export const dayOf = (now: number): string => {
  const at = new Date(now);
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
};

/** The first day of the last `days` days, today included: `1` is today alone. */
export function firstDayOf(days: number, now = Date.now()): string {
  const first = new Date(now);
  first.setDate(first.getDate() - (Math.max(1, days) - 1));
  return dayOf(first.getTime());
}

/** How long a day's count is kept: nothing reads further back. */
export const USAGE_DAYS = 30;

/** What the model used over some days, for one kind of asking. */
export interface UsageTotal {
  calls: number;
  input_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  output_tokens: number;
  /**
   * The input read from the cache, of all the input: what caching actually
   * bought. Null with no input to divide by.
   */
  cache_read_share: number | null;
  /** The price the provider said, summed — only over `priced_calls`, and null where none said one. */
  cost_usd: number | null;
  priced_calls: number;
}

/** A call's count as the columns take it: the price in millionths of a dollar, and whether there was one. */
export function usageColumns(usage: AiUsage): { priced: number; micro: number } {
  return usage.costUsd === null
    ? { priced: 0, micro: 0 }
    : { priced: 1, micro: Math.round(usage.costUsd * 1_000_000) };
}

/**
 * Rows of `kind, calls, input, read, written, output, priced, micro` — summed
 * per kind by the query — as totals by kind.
 */
export function totalsByKind<K extends string>(rows: Row[]): Partial<Record<K, UsageTotal>> {
  const out: Partial<Record<K, UsageTotal>> = {};
  for (const row of rows) {
    const input = Number(row.input), read = Number(row.read), written = Number(row.written);
    const whole = input + read + written;
    const priced = Number(row.priced);
    out[String(row.kind) as K] = {
      calls: Number(row.calls),
      input_tokens: input,
      cache_read_tokens: read,
      cache_write_tokens: written,
      output_tokens: Number(row.output),
      cache_read_share: whole ? Math.round((read / whole) * 1000) / 1000 : null,
      cost_usd: priced ? Number(row.micro) / 1_000_000 : null,
      priced_calls: priced,
    };
  }
  return out;
}

/** What a workspace asks the model for itself, outside any widget. */
export type WorkspaceUsageKind = 'review' | 'board' | 'testing';

/**
 * One call's tokens, added to the workspace's day.
 *
 * Never allowed to fail what it counts: a review or a board somebody is
 * waiting for does not wait on bookkeeping.
 */
export function recordWorkspaceUsage(workspaceId: string, kind: WorkspaceUsageKind, usage: AiUsage, now = Date.now()): void {
  const { priced, micro } = usageColumns(usage);
  try {
    run(
      `INSERT INTO ai_usage
         (workspace_id, day, kind, calls, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, priced, cost_micro_usd)
       VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (workspace_id, day, kind) DO UPDATE SET
         calls = calls + 1,
         input_tokens = input_tokens + excluded.input_tokens,
         cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens,
         cache_write_tokens = cache_write_tokens + excluded.cache_write_tokens,
         output_tokens = output_tokens + excluded.output_tokens,
         priced = priced + excluded.priced,
         cost_micro_usd = cost_micro_usd + excluded.cost_micro_usd`,
      workspaceId, dayOf(now), kind, usage.input, usage.cacheRead, usage.cacheWrite, usage.output, priced, micro,
    );
  } catch (error) {
    console.error('[ai] could not count what the model used', error);
  }
}

/** A workspace's own usage over the last `days` days, by what it asked for. Only kinds that were asked for appear. */
export function workspaceUsage(workspaceId: string, days: number, now = Date.now()): Partial<Record<WorkspaceUsageKind, UsageTotal>> {
  return totalsByKind<WorkspaceUsageKind>(all<Row>(
    `SELECT kind, SUM(calls) AS calls, SUM(input_tokens) AS input, SUM(cache_read_tokens) AS read,
            SUM(cache_write_tokens) AS written, SUM(output_tokens) AS output,
            SUM(priced) AS priced, SUM(cost_micro_usd) AS micro
       FROM ai_usage WHERE workspace_id = ? AND day >= ? GROUP BY kind ORDER BY kind`,
    workspaceId, firstDayOf(days, now),
  ));
}

/** Days of a workspace's counting nobody reads any more. */
export function forgetOldWorkspaceUsage(now = Date.now()): number {
  const cutoff = dayOf(now - USAGE_DAYS * 86_400_000);
  const stale = Number(get<Row>(`SELECT COUNT(*) AS n FROM ai_usage WHERE day < ?`, cutoff)?.n ?? 0);
  if (stale) run(`DELETE FROM ai_usage WHERE day < ?`, cutoff);
  return stale;
}
