/**
 * A KPI falls behind its target, once.
 *
 * The screens work out where a KPI stands every time they draw it, which is
 * right for a screen and no use for telling anybody: nobody is told a colour.
 * So the last answer is kept beside the row, and news is the difference
 * between the two. It is told once, and again only after the KPI has been back
 * on its line in between, and no more than once a day.
 *
 * Two things move it. A measurement, or a new target, is a write. The other is
 * a day going by — the line between baseline and target climbs whether anybody
 * measures or not — and for that the hourly sweep looks.
 *
 * "Behind" is `at_risk` and `off_track` alike: both are below the line, and
 * the owner wants to know at the first. No reading, a reading too old to say
 * anything and no target are not an answer, and leave the last one standing.
 */
import { formatMeasure, progressOf, type Kpi, type KpiProgress, type KpiReading, type KpiTarget, type Module } from '@kolibri/shared';
import { all, beforeCommit, get, run, type Row } from '../../kernel/platform/db/index.ts';
import { hasFeature } from '../../kernel/platform/features.ts';
import { localeOf, todayFor, translatorFor } from '../../kernel/i18n/i18n.ts';
import { happened, raise } from '../../kernel/write-path/moments.ts';
import { canSeeSubject, parseIds, type WriteOpts } from '../../kernel/write-path/repo.ts';
import { didItThemselves, faceFor, mayBeSaid } from '../notifications/audience.ts';
import { createNotification } from '../notifications/notify.ts';

function progress(kpi: Row, now: number): KpiProgress {
  return progressOf({
    kpi: kpi as unknown as Kpi,
    readings: all<Row>(`SELECT * FROM kpi_readings WHERE kpi_id = ? AND deleted_at IS NULL`, kpi.id) as unknown as KpiReading[],
    targets: all<Row>(`SELECT * FROM kpi_targets WHERE kpi_id = ? AND deleted_at IS NULL`, kpi.id) as unknown as KpiTarget[],
    modules: all<Row>(
      `SELECT id, target_date FROM modules WHERE deleted_at IS NULL AND id IN (SELECT module_id FROM kpi_targets WHERE kpi_id = ?)`, kpi.id,
    ) as unknown as Module[],
    asOf: todayFor(kpi.owner_id as string | null, now),
  });
}

/**
 * Look at one, keep the answer, and tell its owner when it has turned bad.
 *
 * `opts` are the write's that moved it; the sweep has none. A first look that
 * is not somebody's write only keeps the answer: a KPI that arrived in a file
 * already behind did not fall behind today.
 */
export function weighKpi(id: string, opts?: WriteOpts, now = Date.now()): void {
  const kpi = get<Row>(`SELECT * FROM kpis WHERE id = ? AND deleted_at IS NULL AND archived = 0`, id);
  if (!kpi) return;
  const at = progress(kpi, now);
  const standing = at.health === 'on_track' ? 'fine' : at.health === 'at_risk' || at.health === 'off_track' ? 'behind' : null;
  if (!standing || standing === kpi.standing) return;
  if (standing === 'behind' && !mayBeSaid(kpi.standing_told_at, now)) return;
  const news = standing === 'behind' && (opts ? happened(opts) : !!kpi.standing) && hasFeature(String(kpi.workspace_id), 'kpi');
  // Straight into the column: it is the server's own memory, and no device has a copy.
  run(`UPDATE kpis SET standing = ?, standing_told_at = ? WHERE id = ?`, standing, news ? now : kpi.standing_told_at, id);
  if (!news) return;

  const owner = kpi.owner_id ? String(kpi.owner_id) : null;
  const measured = (locale: string) => ({
    value: formatMeasure(at.value, kpi as unknown as Kpi, locale),
    target: formatMeasure(at.target, kpi as unknown as Kpi, locale),
    due: at.due ?? '',
  });
  if (owner && !(opts && didItThemselves(owner, opts)) && canSeeSubject(owner, 'kpi', id)) {
    const t = translatorFor(owner);
    createNotification({
      workspaceId: String(kpi.workspace_id), userId: owner, kind: 'kpi_missed',
      title: t('notify.kpiMissed', { name: String(kpi.name) }),
      body: t(at.due ? 'notify.kpiMissedBy' : 'notify.kpiMissedOpen', measured(localeOf(owner))),
      link: `/kpis/${id}`, actorId: opts ? faceFor(owner, opts) : null,
    });
  }
  raise('kpi_missed', {
    workspaceId: String(kpi.workspace_id), projectId: (kpi.project_id as string | null) ?? null, projects: parseIds(kpi.projects),
    actorId: opts?.actorId ?? '', title: String(kpi.name), url: `/kpis/${id}`,
    details: (locale) => { const { value, target } = measured(locale); return `${value} / ${target}`; },
    subject: kpi, seenBy: (userId) => canSeeSubject(userId, 'kpi', id), cause: opts?.cause,
  });
}

/**
 * Look at one when everything in this transaction is written.
 *
 * Once, however many readings came in it, and on behalf of whoever did something.
 * What the server moves along the way — a target that lets go of a milestone
 * somebody deletes — used to be weighed first and by itself, and settled in
 * silence what the deletion then had nothing left to say about.
 */
export const weighKpiLater = (id: string, opts: WriteOpts): void =>
  beforeCommit(`kpi:${id}`, () => weighKpi(id, opts), !happened(opts));

/** After a write to a KPI, its targets, its readings, or a milestone a target is due by. */
export function weighAfter(entity: string, row: Row, opts: WriteOpts): void {
  if (entity === 'kpi') { if (!row.deleted_at) weighKpiLater(String(row.id), opts); return; }
  if (entity === 'kpiTarget' || entity === 'kpiReading') { weighKpiLater(String(row.kpi_id), opts); return; }
  if (entity === 'module') {
    for (const target of all<Row>(`SELECT DISTINCT kpi_id FROM kpi_targets WHERE module_id = ? AND deleted_at IS NULL`, row.id)) {
      weighKpiLater(String(target.kpi_id), opts);
    }
  }
}

/** Every KPI, once an hour: a day that goes by moves the line. Returns how many turned. */
export function weighKpis(now = Date.now()): number {
  let turned = 0;
  for (const { id, standing } of all<Row>(`SELECT id, standing FROM kpis WHERE deleted_at IS NULL AND archived = 0`)) {
    weighKpi(String(id), undefined, now);
    if (get<Row>(`SELECT standing FROM kpis WHERE id = ?`, id)?.standing !== standing) turned++;
  }
  return turned;
}
