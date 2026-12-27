/**
 * A budget goes over its limit, once.
 *
 * What a KPI's `standing` is next door, for money: the last answer is kept
 * beside the row, the owner hears when it turns, and hears again only after
 * the budget has been within its limit in between — because somebody raised
 * it, or an invoice was taken back — and no more than once a day.
 *
 * Over means what has gone or been promised is more than was approved, or than
 * was planned where nobody has approved anything. Not the forecast, which the
 * list colours by: a forecast is a warning, and this says it has happened.
 */
import { formatMoney, rollUp, type Budget, type BudgetActual, type BudgetLine } from '@kolibri/shared';
import { all, beforeCommit, get, run, type Row } from '../../kernel/platform/db/index.ts';
import { hasFeature } from '../../kernel/platform/features.ts';
import { localeOf, todayFor, translatorFor } from '../../kernel/i18n/i18n.ts';
import { happened, raise } from '../../kernel/write-path/moments.ts';
import { canSeeSubject, parseIds, serialize, type WriteOpts } from '../../kernel/write-path/repo.ts';
import { didItThemselves, faceFor, mayBeSaid } from '../notifications/audience.ts';
import { createNotification } from '../notifications/notify.ts';

const rows = (entity: 'budgetLine' | 'budgetActual', table: string, budgetId: unknown): unknown[] =>
  all<Row>(`SELECT * FROM ${table} WHERE budget_id = ? AND deleted_at IS NULL`, budgetId).map((row) => serialize(entity, row));

/**
 * Look at one when everything in this transaction is written. See `weighKpiLater`:
 * a planned line that is deleted lets go of its invoices first, one by one and
 * as the server, and it is the deletion that took the budget over.
 */
export const weighBudgetLater = (id: string, opts: WriteOpts): void =>
  beforeCommit(`budget:${id}`, () => weighBudget(id, opts), !happened(opts));

/** Look at one, keep the answer, and tell its owner when it has gone over. See `weighKpi`. */
export function weighBudget(id: string, opts?: WriteOpts, now = Date.now()): void {
  const budget = get<Row>(`SELECT * FROM budgets WHERE id = ? AND deleted_at IS NULL AND archived = 0`, id);
  if (!budget) return;
  const totals = rollUp({
    budget: serialize('budget', budget) as unknown as Budget,
    lines: rows('budgetLine', 'budget_lines', id) as BudgetLine[],
    actuals: rows('budgetActual', 'budget_actuals', id) as BudgetActual[],
    asOf: todayFor(budget.owner_id as string | null, now),
  });
  const limit = totals.approved || totals.planned;
  // No limit yet is not an answer. Spending booked before anybody planned is
  // not spending past a plan.
  if (!limit) return;
  const standing = totals.actual > limit ? 'over' : 'within';
  if (standing === budget.standing) return;
  if (standing === 'over' && !mayBeSaid(budget.standing_told_at, now)) return;
  const news = standing === 'over' && (opts ? happened(opts) : !!budget.standing) && hasFeature(String(budget.workspace_id), 'budget');
  run(`UPDATE budgets SET standing = ?, standing_told_at = ? WHERE id = ?`, standing, news ? now : budget.standing_told_at, id);
  if (!news) return;

  const owner = budget.owner_id ? String(budget.owner_id) : null;
  const said = (locale: string) => ({
    actual: formatMoney(totals.actual, totals.currency, locale),
    limit: formatMoney(limit, totals.currency, locale),
  });
  if (owner && !(opts && didItThemselves(owner, opts)) && canSeeSubject(owner, 'budget', id)) {
    const t = translatorFor(owner);
    createNotification({
      workspaceId: String(budget.workspace_id), userId: owner, kind: 'budget_over',
      title: t('notify.budgetOver', { name: String(budget.name) }),
      body: t('notify.budgetOverBy', said(localeOf(owner))),
      link: `/budgets/${id}`, actorId: opts ? faceFor(owner, opts) : null,
    });
  }
  raise('budget_over', {
    workspaceId: String(budget.workspace_id), projectId: (budget.project_id as string | null) ?? null, projects: parseIds(budget.projects),
    actorId: opts?.actorId ?? '', title: String(budget.name), url: `/budgets/${id}`,
    details: (locale) => { const { actual, limit: most } = said(locale); return `${actual} / ${most}`; },
    subject: budget, seenBy: (userId) => canSeeSubject(userId, 'budget', id), cause: opts?.cause,
  });
}

/**
 * Every budget, once an hour. Only the calendar can move one without a write:
 * a budget with no dates covers the twelve months from this one, so last
 * month's spending leaves it when the month turns.
 */
export function weighBudgets(now = Date.now()): number {
  let turned = 0;
  for (const { id, standing } of all<Row>(`SELECT id, standing FROM budgets WHERE deleted_at IS NULL AND archived = 0`)) {
    weighBudget(String(id), undefined, now);
    if (get<Row>(`SELECT standing FROM budgets WHERE id = ?`, id)?.standing !== standing) turned++;
  }
  return turned;
}
