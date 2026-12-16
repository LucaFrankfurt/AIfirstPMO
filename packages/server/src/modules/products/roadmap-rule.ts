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
import { AUTO_HIDE_LIMIT, dueForAutoHide, parseHLC, type Product } from '@kolibri/shared';
import { all, get, run, type Row } from '../../kernel/platform/db/index.ts';
import { hasFeature } from '../../kernel/platform/features.ts';
import { HttpError } from '../../kernel/platform/http.ts';
import { serverClock } from '../../kernel/write-path/bootstrap.ts';
import { writeEntity } from '../../kernel/write-path/repo.ts';

/** What a workspace has said about done. Null days is "never", the default. */
export interface RoadmapRule {
  hide_available_after_days: number | null;
  /**
   * When it was decided, by the decider's clock as the server reads it, and by
   * whom. Null on a rule stored before either was kept.
   *
   * Kept because the rule can now be decided offline and sent later: an
   * admin on a train who switches it on, while a colleague at a desk switches
   * it off, must not win by arriving second. The later *decision* wins, which
   * is the same answer the rows give with their per-field clocks.
   */
  decided_at: number | null;
  decided_by: string | null;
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
  return {
    hide_available_after_days: ruleDays(roadmap?.hide_available_after_days),
    decided_at: typeof roadmap?.decided_at === 'number' ? roadmap.decided_at : null,
    decided_by: typeof roadmap?.decided_by === 'string' ? roadmap.decided_by : null,
  };
}

/** Somebody's decision about the rule: the days, and when and by whom. */
export interface RuleDecision {
  days: number | null;
  /** When it was decided. Defaults to now; never later than now. */
  at?: number;
  by: string | null;
}

/**
 * Store the rule, merged into the settings rather than replacing them — the
 * feature switches live in the same column, and the workspace route merges for
 * the same reason.
 *
 * Refused with `roadmap_rule_newer` when a later decision is already stored:
 * one made offline and sent when the device came back is still a decision of
 * that moment, and the rule somebody set since is the one that stands. A time
 * in the future is read as now, so a fast clock cannot win every argument.
 */
export function setRoadmapRule(workspaceId: string, decision: RuleDecision): RoadmapRule {
  const now = Date.now();
  const at = typeof decision.at === 'number' && Number.isFinite(decision.at) ? Math.min(now, Math.round(decision.at)) : now;
  const current = roadmapRuleOf(workspaceId);
  if (current.decided_at !== null && at < current.decided_at) {
    throw new HttpError(409, 'A newer roadmap rule was set after this one was decided', 'roadmap_rule_newer');
  }
  const settings = settingsOf(workspaceId);
  const roadmap = (settings.roadmap && typeof settings.roadmap === 'object' ? settings.roadmap : {}) as Record<string, unknown>;
  settings.roadmap = { ...roadmap, hide_available_after_days: ruleDays(decision.days), decided_at: at, decided_by: decision.by };
  run(`UPDATE workspaces SET settings = ?, updated_at = ? WHERE id = ?`, JSON.stringify(settings), now, workspaceId);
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

/** How much later a device's stamp is read than it says. See `backfillStageStamps`. */
const DEVICE_MARGIN = 86_400_000;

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
 * Except for one way a stamp can be early: it is the clock of whoever wrote
 * it. The server's is the timeline; a device's is its own clock corrected by
 * the offset it measured, which is right to within a round trip and wrong by
 * however far it drifted since. So a stamp from anything but the server is
 * moved a day later (`DEVICE_MARGIN`, never past now). The rule counts whole
 * days from thirty up, so a day of margin costs at most a day's delay and
 * covers any clock that could still have synced.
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
    const stamp = typeof clocks.stage === 'string' ? parseHLC(clocks.stage) : null;
    if (!stamp?.millis || stamp.millis > now) continue;
    const at = stamp.nodeId === serverClock.nodeId ? stamp.millis : Math.min(now, stamp.millis + DEVICE_MARGIN);
    writeEntity('product', String(row.id), { stage_changed_at: at }, {
      workspaceId: String(row.workspace_id), actorId: 'system', hlc: serverClock.now(), system: true,
    });
    dated += 1;
  }
  return dated;
}

/* ------------------------------------------------------------ default view */

/**
 * The saved view the roadmap opens on for everybody who has not chosen one,
 * or null.
 *
 * Kept beside the rule in the workspace's settings rather than as a flag on
 * the view, for the reason the task views pin theirs on the project: two
 * admins choosing two views at once leave one answer, not two rows each
 * claiming to be the default. Read through the view itself every time — one
 * that has since been deleted or made private is no default at all, because a
 * screen everybody opens on cannot be a view most of them may not read.
 */
export function defaultRoadmapViewOf(workspaceId: string): string | null {
  const id = (settingsOf(workspaceId).roadmap as Record<string, unknown> | undefined)?.default_view_id;
  if (typeof id !== 'string' || !id) return null;
  const view = get<Row>(
    `SELECT id FROM roadmap_views WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL AND shared = 1`,
    id, workspaceId,
  );
  return view ? id : null;
}

/** Choose the default, or clear it with null. Refuses a view nobody else could open. */
export function setDefaultRoadmapView(workspaceId: string, viewId: string | null): string | null {
  if (viewId) {
    const view = get<Row>(`SELECT shared, deleted_at FROM roadmap_views WHERE id = ? AND workspace_id = ?`, viewId, workspaceId);
    if (!view || view.deleted_at) throw new HttpError(404, `There is no saved roadmap view ${viewId} in this workspace`, 'not_found');
    if (!Number(view.shared)) throw new HttpError(422, 'Only a view shared with the team can be everybody’s default', 'roadmap_view_private');
  }
  const settings = settingsOf(workspaceId);
  const roadmap = (settings.roadmap && typeof settings.roadmap === 'object' ? settings.roadmap : {}) as Record<string, unknown>;
  settings.roadmap = { ...roadmap, default_view_id: viewId };
  run(`UPDATE workspaces SET settings = ?, updated_at = ? WHERE id = ?`, JSON.stringify(settings), Date.now(), workspaceId);
  return defaultRoadmapViewOf(workspaceId);
}
