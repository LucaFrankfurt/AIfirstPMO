/** A budget's first tab: what is left, where it went, and what it was for. */
import { useMemo, useState } from 'react';
import {
  COST_CONFIDENCE, COST_KINDS, byConfidence, byKind, monthOf, type Budget, type BudgetRollUp, type Minor,
} from '@kolibri/shared';
import { BurnChart, PlanVsActual, categoryKey, confidenceKey, stageKey, useProjectNames } from './budget';
import { asMoney } from '../../kernel/design-system/ui/money';
import { Button } from '../../kernel/design-system/ui/button';
import { DataTable, Td, Th, Tr } from '../../kernel/design-system/ui/data-table';
import { Empty } from '../../kernel/design-system/ui/empty';
import { Icon } from '../../kernel/design-system/ui/icon';
import { Segmented, SegmentedItem } from '../../kernel/design-system/ui/segmented';
import { daysBetween, shortDate, today } from '../../kernel/design-system/format';
import { currentLocale, useT, type TranslationKey } from '../../kernel/i18n/i18n';
import { list, useQuery } from '../../kernel/sync/store';
import { pageBody } from '../../kernel/design-system/ui/page';

const monthLabel = (month: string): string => shortDate(`${month}-01`);

/** "2026", or "Jul 2026 – Jun 2027" for a year that is not the calendar's. */
function periodName({ from, to }: BudgetRollUp['period']): string {
  if (from.slice(0, 4) === to.slice(0, 4) && from.endsWith('-01') && to.endsWith('-12')) return from.slice(0, 4);
  const name = (month: string) => new Date(`${month}-01T00:00:00`).toLocaleDateString(currentLocale(), { month: 'short', year: 'numeric' });
  return `${name(from)} – ${name(to)}`;
}

/** The last day of a month, `YYYY-MM-DD`. Day 0 of the next one. */
const lastDay = (month: string): string =>
  new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10);

const SPLITS = ['category', 'project', 'confidence', 'kind'] as const;
type Split = (typeof SPLITS)[number];
const SPLIT_KEY: Record<Split, TranslationKey> = {
  category: 'budget.category', project: 'budget.project', confidence: 'budget.confidence', kind: 'budget.kind',
};

/**
 * One question first: how much is left.
 *
 * This was ten figures in two rows of boxes, two charts and four more charts
 * in boxes, and the answer to that question was the ninth of the ten. It is
 * the headline now, with the bar that shows where the rest went under it; the
 * figures somebody checks it against are one line of text; the four breakdowns
 * are one table that is asked four ways.
 */
export function Dashboard({ budget, totals, onPlan }: {
  budget: Budget; totals: BudgetRollUp;
  /** To the plan, for spending no line accounts for. Absent for a reader. */
  onPlan?: () => void;
}) {
  const t = useT();
  const [chart, setChart] = useState<'burn' | 'monthly'>('burn');
  const lines = useQuery(() => list('budgetLine', (row) => row.budget_id === budget.id), [budget.id]);
  const currency = totals.currency;
  const money = (value: Minor) => asMoney(value, currency, true);
  const thisMonth = monthOf(today());

  if (!lines.length && !totals.actual) {
    return <Empty icon="wallet" title={t('budget.noLines')} hint={t('budget.noLinesHint')} />;
  }

  const envelope = budget.approved || totals.planned;
  const left = envelope - totals.actual;
  const period = periodName(totals.period);
  const end = lastDay(totals.period.to);
  const days = daysBetween(today(), end);
  const running = totals.period.from <= thisMonth && days >= 0;
  const open = totals.planned - totals.actual;

  return (
    <div className={pageBody}>
      <p className="m-0 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <strong className={`budget-left${left < 0 ? ' text-danger' : ''}`}>
          {t(left < 0 ? 'budget.overBy' : 'budget.left', { amount: money(Math.abs(left)) })}
        </strong>
        <span className="text-soft">
          {t(budget.approved ? 'budget.ofApproved' : 'budget.ofPlanned', { envelope: money(envelope), period })}
          {running && ` ${t('budget.daysLeft', { count: days })}`}
          {running && open > 0 && ` ${t('budget.notBooked', { amount: money(open) })}`}
        </span>
      </p>

      <Spent totals={totals} envelope={envelope} money={money} />

      <dl className="budget-facts">
        <Fact name={t('budget.planned')} value={money(totals.planned)} />
        <Fact name={t('budget.forecast')} value={money(totals.forecast)} hint={t('budget.forecastHint')} />
        {totals.runRate !== null && (
          <Fact name={t('budget.runRate')} value={money(totals.runRate)} hint={`${t('budget.runRateHint')}. ${t('budget.runRateAside')}`} />
        )}
      </dl>

      {totals.unplanned > 0 && (
        <div className="mt-4 flex min-h-11 items-center gap-2.5 border-y border-line py-1.5 text-soft">
          <Icon name="alert" size={16} className="flex-none text-warn" />
          <span className="flex-1">{t('budget.spentUnplanned', { amount: money(totals.unplanned) })}</span>
          {onPlan && <Button size="sm" onClick={onPlan}>{t('budget.addLine')}</Button>}
        </div>
      )}

      <section className="mt-8">
        <div className="mb-2 flex flex-wrap items-center gap-3">
          <h2 className="flex-1 text-title font-semibold">{t(chart === 'burn' ? 'budget.burn' : 'budget.monthly')}</h2>
          <Segmented>
            <SegmentedItem pressed={chart === 'burn'} onClick={() => setChart('burn')}>{t('budget.showTotal')}</SegmentedItem>
            <SegmentedItem pressed={chart === 'monthly'} onClick={() => setChart('monthly')}>{t('budget.showMonths')}</SegmentedItem>
          </Segmented>
        </div>
        {chart === 'burn' ? (
          <BurnChart
            labels={totals.byMonth.map((row) => monthLabel(row.month))}
            currency={currency}
            caption={t('budget.burnCaption', { period })}
            series={[
              // The record of what happened stops where the record does. See
              // `MoneySeries.points` — a flat line to December would read as a
              // promise that nothing more is coming.
              {
                name: t('budget.actual'),
                color: 'var(--chart-1)',
                points: totals.byMonth.filter((row) => row.month <= thisMonth).map((row) => row.actualToDate),
              },
              { name: t('budget.planned'), color: 'var(--chart-2)', points: totals.byMonth.map((row) => row.plannedToDate) },
              { name: t('budget.forecast'), color: 'var(--fg-soft)', points: totals.byMonth.map((row) => row.forecastToDate), dashed: true },
            ]}
          />
        ) : (
          <PlanVsActual
            currency={currency}
            caption={t('budget.monthlyCaption')}
            rows={totals.byMonth.map((row) => ({
              month: row.month, label: monthLabel(row.month), planned: row.planned, actual: row.actual,
            }))}
          />
        )}
      </section>

      <Breakdown budget={budget} totals={totals} />
    </div>
  );
}

/** A figure to check the headline against. Its explanation is on it rather than under it. */
function Fact({ name, value, hint }: { name: string; value: string; hint?: string }) {
  return <div title={hint}><dt>{name}</dt><dd>{value}</dd></div>;
}

/** Written out, because a class put together at run time is one no check can look for. */
const PART = { paid: 'part-paid', invoiced: 'part-invoiced', committed: 'part-committed' };

/**
 * The envelope as one bar: what has been paid, what has been invoiced, what is
 * promised, and what is left of it.
 *
 * One colour in three strengths, because the three are one thing at three
 * stages and not three kinds of thing — the strongest is the money that has
 * really gone. Every figure stands under the bar in words, so nothing on it is
 * carried by a shade alone. Overspent, the bar is what was spent and a line
 * marks where the envelope ended.
 */
function Spent({ totals, envelope, money }: { totals: BudgetRollUp; envelope: Minor; money: (value: Minor) => string }) {
  const t = useT();
  const parts = (['paid', 'invoiced', 'committed'] as const).map((stage) => ({ stage, value: totals[stage] }));
  const left = Math.max(0, envelope - totals.actual);
  const whole = Math.max(envelope, totals.actual, 1);
  const says = [...parts.map((part) => `${t(stageKey(part.stage))} ${money(part.value)}`), `${t('budget.leftLabel')} ${money(left)}`];
  return (
    <>
      <div className="budget-bar" role="img" aria-label={says.join(', ')}>
        {parts.filter((part) => part.value > 0).map((part) => (
          <span key={part.stage} className={PART[part.stage]} style={{ width: `${(part.value / whole) * 100}%` }} />
        ))}
        {left > 0 && <span className="part-left" />}
        {totals.actual > envelope && envelope > 0 && <i style={{ insetInlineStart: `${(envelope / whole) * 100}%` }} />}
      </div>
      <ul className="budget-legend">
        {parts.map((part) => (
          <li key={part.stage}><i className={PART[part.stage]} aria-hidden="true" /> {t(stageKey(part.stage))} <strong>{money(part.value)}</strong></li>
        ))}
        <li><i className="part-left" aria-hidden="true" /> {t('budget.leftLabel')} <strong>{money(left)}</strong></li>
      </ul>
    </>
  );
}

/** What the money is for, one table asked four ways. */
function Breakdown({ budget, totals }: { budget: Budget; totals: BudgetRollUp }) {
  const t = useT();
  const names = useProjectNames();
  const [by, setBy] = useState<Split>('category');
  const lines = useQuery(() => list('budgetLine', (row) => row.budget_id === budget.id), [budget.id]);
  const confidence = useMemo(() => byConfidence(lines, totals.period), [lines, totals.period]);
  const kinds = useMemo(() => byKind(lines, totals.period), [lines, totals.period]);
  const money = (value: Minor) => asMoney(value, totals.currency, true);

  // How sure a line is and what kind of cost it is are said of a plan. Nothing
  // spent carries either, so those two have no second column to show.
  const rows: { key: string; label: string; planned: Minor; actual?: Minor }[] =
    by === 'category' ? totals.byCategory.map((row) => ({ key: row.key, label: t(categoryKey(row.key)), planned: row.planned, actual: row.actual }))
    : by === 'project' ? totals.byProject.map((row) => ({
      key: row.project_id || 'unallocated',
      label: row.project_id ? names.get(row.project_id) ?? t('budget.unknownProject') : t('budget.unallocated'),
      planned: row.planned, actual: row.actual,
    }))
    : by === 'confidence' ? COST_CONFIDENCE.map((level) => ({ key: level, label: t(confidenceKey(level)), planned: confidence[level] }))
    : COST_KINDS.map((kind) => ({ key: kind, label: t(`budget.kind.${kind}` as TranslationKey), planned: kinds[kind] }));
  const shown = rows.filter((row) => row.planned || row.actual);
  const spent = by === 'category' || by === 'project';

  return (
    <section className="mt-8">
      <div className="mb-2 flex flex-wrap items-center gap-3">
        <h2 className="flex-1 text-title font-semibold">{t('budget.whatFor')}</h2>
        <Segmented>
          {SPLITS.map((one) => <SegmentedItem key={one} pressed={by === one} onClick={() => setBy(one)}>{t(SPLIT_KEY[one])}</SegmentedItem>)}
        </Segmented>
      </div>
      <div className="table-wrap">
        <DataTable>
          <thead>
            <tr>
              <Th>{t(SPLIT_KEY[by])}</Th>
              <Th numeric>{t('budget.planned')}</Th>
              {spent && <Th numeric optional>{t('budget.actual')}</Th>}
              {spent && <Th numeric>{t('budget.leftLabel')}</Th>}
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => {
              const rest = row.planned - (row.actual ?? 0);
              return (
                <Tr key={row.key}>
                  <Td lead>{row.label}</Td>
                  <Td numeric>{money(row.planned)}</Td>
                  {spent && <Td numeric optional>{money(row.actual ?? 0)}</Td>}
                  {spent && (
                    <Td numeric className={rest < 0 ? 'font-semibold text-danger' : undefined}>
                      {rest < 0 ? t('budget.overBy', { amount: money(-rest) }) : money(rest)}
                    </Td>
                  )}
                </Tr>
              );
            })}
          </tbody>
        </DataTable>
      </div>
    </section>
  );
}
