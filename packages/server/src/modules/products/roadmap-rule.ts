/**
 * The workspace's rule for what is done: a product that has been available for
 * so many days leaves the roadmap on its own.
 *
 * The roadmap is about what is coming, and the products that stop being
 * interesting to it are the ones nobody remembers to take off — they reached
 * "available", the work closed, and the lane they sit in grows every quarter.
 * Taking each off by hand is the chore people skip, so a workspace can say once
 * how long "available" has to last before it counts as done.
 *
 * **Off unless an admin switches it on.** A product leaving a page everybody
 * reads is a statement, and a timer making it is only acceptable because
 * somebody who runs the workspace chose the timer. The rule writes as the
 * system and leaves a trace saying so: the reason is `done`, the mark
 * `roadmap_hidden_auto`, the trail's actor `system` — and the owner and the
 * watchers are told, the same as when a person does it.
 *
 * Which products it takes is `dueForAutoHide` in shared, where the four ways
 * "available for n days" could be false are spelled out once.
 *
 * Kept in `workspaces.settings` beside the feature switches, under its own
 * key: a number is not a switch, and `features` is read as a list of them.
 */
import { AUTO_HIDE_LIMIT, dueForAutoHide, timestampOf, type Product } from '@kolibri/shared';
import { all, get, run, type Row } from '../../kernel/platform/db/index.ts';
import { hasFeature } from '../../kernel/platform/features.ts';
import { serverClock } from '../../kernel/write-path/bootstrap.ts';
import { writeEntity } from '../../kernel/write-path/repo.ts';

/** What a workspace has said about done. Null days is "never", the default. */
export interface RoadmapRule {
  hide_available_after_days: number | null;
}

const settingsOf = (workspaceId: string): Record<string, unknown> => {
  const row = get<Row>(`SELECT settings FROM workspaces WHERE id = ?`, workspaceId);
  try {
    const parsed = JSON.parse(String(row?.settings ?? '{}')) as unknown;
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
};

/**
 * A number of days the rule accepts, or null for anything else.
 *
 * Null rather than the nearest bound for a value out of range: a rule that
 * read "0" as "one day" would empty the roadmap overnight, and nobody who typed
 * a zero meant that.
 */
export function ruleDays(value: unknown): number | null {
  const days = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isInteger(days) && days >= AUTO_HIDE_LIMIT.min && days <= AUTO_HIDE_LIMIT.max ? days : null;
}

export function roadmapRuleOf(workspaceId: string): RoadmapRule {
  const roadmap = settingsOf(workspaceId).roadmap as Record<string, unknown> | undefined;
  return { hide_available_after_days: ruleDays(roadmap?.hide_available_after_days) };
}

/**
 * Store the rule, merged into the settings rather than replacing them — the
 * feature switches live in the same column, and the workspace route merges for
 * the same reason.
 */
export function setRoadmapRule(workspaceId: string, rule: RoadmapRule): RoadmapRule {
  const settings = settingsOf(workspaceId);
  const roadmap = (settings.roadmap && typeof settings.roadmap === 'object' ? settings.roadmap : {}) as Record<string, unknown>;
  settings.roadmap = { ...roadmap, hide_available_after_days: ruleDays(rule.hide_available_after_days) };
  run(`UPDATE workspaces SET settings = ?, updated_at = ? WHERE id = ?`, JSON.stringify(settings), Date.now(), workspaceId);
  return roadmapRuleOf(workspaceId);
}

/**
 * Take off what the rule says is done, in one workspace or in all of them.
 * Returns how many products it took off.
 *
 * Idempotent by construction, as everything on the sweep is: a product it took
 * off is no longer on the roadmap, so the next pass does not see it, and one
 * somebody put back carries `roadmap_shown_at`, which `dueForAutoHide` reads.
 * The query only narrows; the decision is the shared function's, so the
 * screen, the tests and this sweep cannot disagree about which products it is.
 */
export function hideWhatIsDone(now = Date.now(), only?: string): number {
  const workspaces = only
    ? [only]
    : all<Row>(`SELECT id FROM workspaces WHERE deleted_at IS NULL AND settings LIKE '%hide_available_after_days%'`)
      .map((row) => String(row.id));
  let hidden = 0;
  for (const workspaceId of workspaces) {
    const days = roadmapRuleOf(workspaceId).hide_available_after_days;
    // A workspace with the catalogue switched off has no roadmap to tidy; the
    // rule waits for it rather than tidying a page nobody can open.
    if (!days || !hasFeature(workspaceId, 'products')) continue;
    const candidates = all<Row>(
      `SELECT * FROM products
        WHERE workspace_id = ? AND deleted_at IS NULL AND roadmap_hidden IS NULL
          AND stage = 'available' AND stage_changed_at IS NOT NULL`,
      workspaceId,
    );
    for (const row of candidates) {
      if (!dueForAutoHide(row as unknown as Product, days, now)) continue;
      // As the system, so no person's name is on it and the mark can be set;
      // announced, so the trail shows it and the owner and watchers hear.
      writeEntity('product', String(row.id), { roadmap_hidden: 'done', roadmap_hidden_auto: 1 }, {
        workspaceId, actorId: 'system', hlc: serverClock.now(), system: true, announce: true,
      });
      hidden += 1;
    }
  }
  return hidden;
}

/**
 * A date for every rung that has none, read from the stamp of the write that
 * set it. Returns how many it dated.
 *
 * `stage_changed_at` arrived a release after `stage`, so every product moved
 * in between has a rung and no date — the card cannot say "since when", and
 * the rule above leaves it alone for ever, because `dueForAutoHide` will not
 * guess an age. The date was never lost, though: every field carries the HLC
 * of the write that last set it, in `clocks`, and an HLC is a wall-clock
 * reading with a counter attached.
 *
 * It is the last write *to* the field, not the last *change* of it — a device
 * that sent the same rung back re-stamps it — so it can only be later than the
 * truth, never earlier. That is the direction this may err in: a product
 * dated too late is taken off a little late; one dated too early would be
 * taken off a rule's worth of days before it had earned it. A stamp from the
 * future, or none, is left as no date, which is what it was.
 *
 * Written as the system and silently, like `backfillWorkCounts`: it is
 * bookkeeping, and nobody needs telling that a date was found.
 */
export function backfillStageStamps(now = Date.now()): number {
  const undated = all<Row>(
    `SELECT id, workspace_id, clocks FROM products
      WHERE stage IS NOT NULL AND stage_changed_at IS NULL AND deleted_at IS NULL`,
  );
  let dated = 0;
  for (const row of undated) {
    let clocks: Record<string, unknown> = {};
    try { clocks = JSON.parse(String(row.clocks ?? '{}')) as Record<string, unknown>; } catch { clocks = {}; }
    const at = typeof clocks.stage === 'string' ? timestampOf(clocks.stage) : 0;
    if (!at || at > now) continue;
    writeEntity('product', String(row.id), { stage_changed_at: at }, {
      workspaceId: String(row.workspace_id), actorId: 'system', hlc: serverClock.now(), system: true,
    });
    dated += 1;
  }
  return dated;
}
