/**
 * The roadmap: where every product stands, read by sales and delivery from one
 * screen.
 *
 * Everything here is computed from the local mirror by `roadmap` in
 * `@kolibri/shared`, on render — the same function `product_roadmap` answers
 * from over MCP — so it works on a train and cannot disagree with an assistant
 * about whether a product is late. What a person *says* (the rung, the target,
 * who it is for, what it does not do yet) is on the product; everything a
 * machine can count (how much of the work is done, which milestone is next)
 * is counted.
 *
 * Two views of one list. The lanes answer "what can I sell, what can I show,
 * what is coming" — the question sales brings. The timeline answers "when" —
 * the question delivery is asked. Neither is the other with a different
 * layout: the lanes show no dates and the timeline shows no guidance, because
 * each one is read for one thing.
 */
import { Link } from 'react-router-dom';
import {
  hiddenOf, isTopic, PRODUCT_STAGES, productLinkId, roadmap, ROADMAP_CARD_FIELDS, stageRank,
  type Product, type ProductLink, type ProductStage, type RoadmapCardField, type RoadmapEntry, type RoadmapHealth,
  type RoadmapItem, type RoadmapSignal, type RoadmapWorld, type SalesGuidance,
} from '@kolibri/shared';
import { roadmapHref } from './address';
import { useT, type TranslationKey } from '../../kernel/i18n/i18n';
import { list, useQuery } from '../../kernel/sync/store';
import { update } from '../../kernel/sync/mutations';
import { useCanWrite, useMe, useRunsWorkspace } from '../../kernel/identity/session';
import { Button } from '../../kernel/design-system/ui/button';
import { Chip } from '../../kernel/design-system/ui/chip';
import { useToast } from '../../kernel/design-system/ui/toast';
import { Progress } from '../../kernel/design-system/ui/progress';
import { noticeWarn } from '../../kernel/design-system/ui/notice';
import { shortDate, today } from '../../kernel/design-system/format';
import { cn } from '../../kernel/design-system/cn';

/* ------------------------------------------------------------------ words */

export const stageKey = (stage: ProductStage | null): TranslationKey =>
  (stage ? `roadmap.stage.${stage}` : 'roadmap.unassessed') as TranslationKey;
export const stageHintKey = (stage: ProductStage | null): TranslationKey =>
  `roadmap.stageHint.${stage ?? 'unassessed'}` as TranslationKey;
export const kindKey = (kind: string): TranslationKey => `roadmap.kind.${kind}` as TranslationKey;
export const healthKey = (health: RoadmapHealth): TranslationKey => `roadmap.health.${health}` as TranslationKey;

/**
 * The traffic light, in the three colours the budget and catalogue screens
 * already use — "red means this is going badly" has to mean the same thing a
 * scroll apart or it means nothing on either. Not assessed is no colour at
 * all, because it is not a judgement. Written out so `check:css` sees them.
 */
const HEALTH_CLASS: Record<RoadmapHealth, string> = {
  unassessed: '',
  late: 'health-over',
  at_risk: 'health-tight',
  on_track: 'health-healthy',
};

/* ------------------------------------------------------------------ data */

/**
 * Every product's place on the roadmap, from this device's mirror.
 *
 * Only the work some link points at is handed over, rather than every task in
 * the workspace: the shared function would index all of them, and a roadmap
 * of five products should not cost a walk over ten thousand tasks on every
 * render. What the mirror holds is already exactly what this person may see —
 * the pull filtered both the links and the work — so nothing is filtered here.
 */
export function useRoadmap(): RoadmapEntry[] {
  return useQuery(() => {
    const links = list('productLink');
    const wanted = (kind: ProductLink['subject_kind']) =>
      new Set(links.filter((link) => link.subject_kind === kind).map((link) => link.subject_id));
    const tasks = wanted('task');
    const modules = wanted('module');
    const cycles = wanted('cycle');
    const projects = wanted('project');
    const pages = wanted('page');
    const groups = new Map(list('state').map((state) => [state.id, state.group_key]));
    const world: RoadmapWorld = {
      projects: list('project', (row) => projects.has(row.id)),
      modules: list('module', (row) => modules.has(row.id)),
      cycles: list('cycle', (row) => cycles.has(row.id)),
      pages: list('page', (row) => pages.has(row.id)).map((row) => ({ id: row.id, title: row.title })),
      tasks: list('task', (row) => tasks.has(row.id)
        || (!!row.module_id && modules.has(row.module_id))
        || (!!row.cycle_id && cycles.has(row.cycle_id))
        || projects.has(row.project_id))
        .map((row) => ({ ...row, group_key: groups.get(row.state_id) ?? null })),
    };
    return roadmap(list('product'), links, world, today());
  }, []);
}

/** The links one product has, by their derived id, for the picker to grey out. */
export const linkedIds = (entry: RoadmapEntry): Set<string> =>
  new Set(entry.items.map((item) => productLinkId(entry.product.id, item.kind, item.id)));

/* ------------------------------------------------------------- the pieces */

/**
 * The ladder, drawn: one segment per rung, filled as far as the product has
 * got, and the rung it is aiming at outlined.
 *
 * Seven segments rather than a percentage, because "five of seven" is not 71%
 * of anything — the rungs are not equal steps, and a number would invite the
 * arithmetic. The label says the rung in words for anybody who cannot see it.
 */
export function StageLadder({ stage, target }: { stage: ProductStage | null; target?: ProductStage | null }) {
  const t = useT();
  const rank = stageRank(stage);
  return (
    <div
      className="flex gap-0.5"
      role="img"
      aria-label={stage
        ? t('roadmap.ladder', { position: String(rank + 1), total: String(PRODUCT_STAGES.length), stage: t(stageKey(stage)) })
        : t('roadmap.unassessed')}
    >
      {PRODUCT_STAGES.map((rung, index) => (
        <span
          key={rung}
          title={t(stageKey(rung))}
          className={cn(
            'h-1.5 flex-1 rounded-full',
            index <= rank ? (rung === 'sunset' ? 'bg-muted' : 'bg-accent') : 'bg-active',
            target === rung && index > rank && 'ring-1 ring-inset ring-accent',
          )}
        />
      ))}
    </div>
  );
}

export function StageChip({ stage }: { stage: ProductStage | null }) {
  const t = useT();
  return <Chip tone={stage === 'available' || stage === 'pilot' ? 'on' : 'default'}>{t(stageKey(stage))}</Chip>;
}

export function HealthChip({ health }: { health: RoadmapHealth }) {
  const t = useT();
  return <Chip className={HEALTH_CLASS[health]}>{t(healthKey(health))}</Chip>;
}

/**
 * What sales may do, as two plain answers.
 *
 * Derived from the rung and never stored beside it — see `salesGuidance`.
 * Unassessed is its own sentence rather than two "no"s: "ask first" is not
 * the same answer as "do not", and a salesperson reading the second would
 * turn down a customer for a product that may well be ready.
 */
export function SalesAnswers({ guidance }: { guidance: SalesGuidance | null }) {
  const t = useT();
  if (!guidance) return <span className="text-label text-muted">{t('roadmap.askFirst')}</span>;
  return (
    <span className="flex flex-wrap gap-1.5">
      <Chip tone={guidance.demo === 'yes' ? 'on' : 'default'}>{t(`roadmap.demo.${guidance.demo}` as TranslationKey)}</Chip>
      <Chip tone={guidance.sell === 'yes' ? 'on' : 'default'}>{t(`roadmap.sell.${guidance.sell}` as TranslationKey)}</Chip>
    </span>
  );
}

/** Each signal as the sentence it is. The colour is never the only thing saying it. */
export function Signals({ entry }: { entry: RoadmapEntry }) {
  const t = useT();
  if (!entry.signals.length) return null;
  const say = (signal: RoadmapSignal): string => {
    switch (signal) {
      case 'late':
        return t('roadmap.signal.late', {
          stage: t(stageKey(entry.target?.stage ?? 'available')),
          date: shortDate(entry.target?.date ?? null),
        });
      case 'milestone_overdue':
        return t('roadmap.signal.milestone_overdue', { count: entry.overdue.length, name: entry.overdue[0]?.name ?? '' });
      default:
        return t(`roadmap.signal.${signal}` as TranslationKey);
    }
  };
  return (
    <ul className="grid gap-1.5">
      {entry.signals.map((signal) => <li key={signal} className={noticeWarn}>{say(signal)}</li>)}
    </ul>
  );
}

/** The target as a sentence: the rung and the day, or the rung alone. */
export function targetLine(t: ReturnType<typeof useT>, entry: Pick<RoadmapEntry, 'target'>): string {
  if (!entry.target) return t('roadmap.noTarget');
  const stage = t(stageKey(entry.target.stage));
  return entry.target.date
    ? t('roadmap.targetLine', { stage, date: shortDate(entry.target.date) })
    : t('roadmap.targetNoDate', { stage });
}

/**
 * How much of the work under a product is done, as a bar and a sentence.
 *
 * The bar is the same for everybody. Where some of the linked work is in a
 * project this reader cannot open, it reads the server's count over all of it
 * (`sharedWorkOf`) and says how much it could not show — a number, never which.
 * Where they can see everything it reads their own mirror, which is the same
 * figure and moves the moment a task is closed here, offline included.
 * Overdue is always this reader's own: whether a date has passed is a question
 * about tasks, and the tasks they cannot see are not theirs to be told about.
 */
export function WorkLine({ entry }: { entry: RoadmapEntry }) {
  const t = useT();
  const { overdue } = entry.work;
  const counted = entry.hidden > 0 && entry.shared ? entry.shared : entry.work;
  if (!counted.total) return <span className="text-label text-muted">{t('roadmap.noWork')}</span>;
  return (
    <div className="grid gap-1">
      <Progress value={counted.done} total={counted.total} />
      <span className="text-label text-muted">
        {t('roadmap.workDone', { count: counted.total, done: String(counted.done), total: String(counted.total) })}
        {entry.hidden > 0 && <> · {t('roadmap.workHidden', { count: entry.hidden })}</>}
        {overdue > 0 && <> · <span className="text-warn">{t('roadmap.workOverdue', { count: overdue })}</span></>}
      </span>
    </div>
  );
}

/** The next milestone, or the sentence saying there is none ahead. */
export function NextLine({ item }: { item: RoadmapItem | null }) {
  const t = useT();
  if (!item) return <span className="text-label text-muted">{t('roadmap.noNext')}</span>;
  return (
    <span className="text-label text-soft">
      {t('roadmap.nextLine', { name: item.name, date: shortDate(item.end) })}
    </span>
  );
}

/**
 * Whether this person may take a product off the roadmap or put it back:
 * whoever answers for it, and whoever runs the workspace.
 *
 * The client's half of `guardRoadmapHide` on the server, which is the half that
 * refuses. Asked here so the button is not offered to somebody it would fail
 * for; a product with no owner is the admins'.
 */
export function useMayHide(product: Pick<Product, 'owner_id'>): boolean {
  const canWrite = useCanWrite();
  const runs = useRunsWorkspace();
  const me = useMe();
  return canWrite && (runs || (!!product.owner_id && product.owner_id === me));
}

/**
 * Why it is off the roadmap, when, and the way back — all in one box.
 *
 * Here rather than beside the product's tab, so the roadmap screen's own list
 * of what is hidden and the tab show a product the same way — and the tab
 * already imports from this file, which the other direction would knot.
 */
export function HiddenNotice({ product, hidden, compact }: {
  product: Product;
  hidden: NonNullable<ReturnType<typeof hiddenOf>>;
  compact?: boolean;
}) {
  const t = useT();
  const toast = useToast();
  const mayHide = useMayHide(product);
  return (
    <div className={cn('grid gap-1.5 rounded border border-line bg-raised p-3', compact && 'p-2.5')}>
      <div className="flex flex-wrap items-center gap-2">
        {compact && <Link className="font-semibold leading-6 text-fg hover:text-accent" to={roadmapHref(product)}>{product.name}</Link>}
        <Chip>{t(`roadmap.hidden.${hidden.reason}` as TranslationKey)}</Chip>
        {!compact && <span className="text-body">{t('roadmap.hiddenNotice')}</span>}
        {/* Said, because "done" chosen by a timer and "done" chosen by the
            owner are read differently — the first may only mean nobody looked. */}
        {hidden.auto && <span className="text-label text-muted">{t('roadmap.hiddenAuto')}</span>}
        {hidden.since && <span className="text-label text-muted">{t('roadmap.since', { date: shortDate(hidden.since) })}</span>}
        <span className="flex-1" />
        {mayHide && (
          <Button
            size="sm"
            onClick={() => {
              update('product', product.id, { roadmap_hidden: null });
              toast(t('roadmap.unhiddenDone', { name: product.name }));
            }}
          >
            {t('roadmap.unhide')}
          </Button>
        )}
      </div>
      {hidden.note && <p className="whitespace-pre-wrap text-label text-soft">{hidden.note}</p>}
    </div>
  );
}

/* ---------------------------------------------------------------- the card */

/**
 * One product, as much of it as somebody deciding whether to mention it needs —
 * or as much of that as their view asks for (`fields`). The name, the light and
 * the ladder always show: they are what makes it a card about a product rather
 * than a line of text.
 */
export function Card({ entry, fields = ROADMAP_CARD_FIELDS }: { entry: RoadmapEntry; fields?: readonly RoadmapCardField[] }) {
  const t = useT();
  const { product } = entry;
  const show = (field: RoadmapCardField) => fields.includes(field);
  return (
    // `grid-cols-1`, which is `minmax(0, 1fr)`. Without it the card's one
    // column was `auto`, sized to the least its rows would take — and a name
    // that truncates takes its whole length, since `truncate` cannot wrap. The
    // card kept its border at the screen's width while the name, the ladder and
    // the line beside the sales chips ran 139px past it on a 340px phone: a
    // topic called "Exclusive Leistungen auf Anfrage, per Telefon" on the first
    // real instance. The dashboard's tiles had the same fault, 127px of it.
    <article className="grid grid-cols-1 gap-2.5 rounded border border-line bg-raised p-3.5">
      <div className="flex items-center gap-2">
        {/* `leading-6` is the 24px a target needs (WCAG 2.2 AA); the name was a
            20px line, and `check:a11y` measured every card's at that. It wraps
            rather than truncates: a card is where somebody in sales reads what
            a thing is called, and "Exclusive Leistungen auf…" is not that.
            `wrap-anywhere` lets a compound with no space in it break too. */}
        <Link className="min-w-0 flex-1 font-semibold leading-6 text-fg wrap-anywhere hover:text-accent" to={roadmapHref(product)}>
          {product.name}
        </Link>
        {product.code && <span className="text-caption text-muted">{product.code}</span>}
        {isTopic(product) && <Chip>{t('roadmap.topic')}</Chip>}
        <HealthChip health={entry.health} />
      </div>
      <StageLadder stage={entry.stage} target={entry.target?.stage} />
      {/* "Since" here rather than in the row above, which does not wrap: the
          name, the code and the light already fill it on a phone, and a fourth
          thing pushed the card 30px past the edge of a 340px screen. */}
      {(show('sales') || show('target')) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {show('sales') && <SalesAnswers guidance={entry.guidance} />}
          {show('target') && (
            <span className="text-label text-muted">
              {entry.stage && product.stage_changed_at && `${t('roadmap.since', { date: shortDate(product.stage_changed_at) })} · `}
              {targetLine(t, entry)}
            </span>
          )}
        </div>
      )}
      {show('audience') && product.audience && <p className="text-label text-soft">{t('roadmap.forWhom', { audience: product.audience })}</p>}
      {show('work') && <WorkLine entry={entry} />}
      {show('next') && <NextLine item={entry.next} />}
      {show('signals') && <Signals entry={entry} />}
    </article>
  );
}

/* ------------------------------------------------------------ the timeline */

/** The first day of the quarter `day` falls in. */
const quarterStart = (day: string): string => {
  const [year, month] = day.split('-').map(Number);
  return `${year}-${String(Math.floor((month! - 1) / 3) * 3 + 1).padStart(2, '0')}-01`;
};
const addMonths = (day: string, months: number): string => {
  const [year, month] = day.split('-').map(Number);
  const index = (year! * 12) + (month! - 1) + months;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}-01`;
};
const dayNumber = (day: string): number => Date.parse(`${day}T00:00:00Z`) / 86_400_000;

/** How many quarters the timeline will draw at most. Two years is a roadmap; more is a wish list. */
const MAX_QUARTERS = 8;

/**
 * The products on a calendar of quarters.
 *
 * It starts at the quarter today is in — a roadmap is read forwards, and what
 * finished last year is the catalogue's business — and runs to the quarter the
 * furthest date falls in, at most two years out. A bar is everything linked to
 * the product, start to finish; a diamond is a milestone; a flag is the
 * target. Things outside the window are clipped to its edge rather than
 * dropped, so a product whose work began last year still shows that it has.
 */
export function Timeline({ entries, sections }: {
  entries: RoadmapEntry[];
  /**
   * The same products under headings, when the view groups them. One scale for
   * all of them, drawn once: a timeline per group would put "Q3" in a
   * different place in each, and the point of a timeline is that a column is
   * the same quarter all the way down.
   */
  sections?: { key: string; heading: string; entries: RoadmapEntry[] }[];
}) {
  const t = useT();
  const now = today();
  const dated = entries.filter((entry) => entry.span.end);
  if (!dated.length) return <p className="text-label text-muted">{t('roadmap.timelineEmpty')}</p>;

  const from = quarterStart(now);
  const furthest = dated.map((entry) => entry.span.end!).sort().at(-1)!;
  const quarters: string[] = [];
  for (let day = from; quarters.length < MAX_QUARTERS && (quarters.length === 0 || day <= furthest); day = addMonths(day, 3)) {
    quarters.push(day);
  }
  const to = addMonths(quarters.at(-1)!, 3);
  const length = dayNumber(to) - dayNumber(from);
  const at = (day: string) => Math.min(100, Math.max(0, ((dayNumber(day) - dayNumber(from)) / length) * 100));
  const label = (day: string) => `Q${Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1} ${day.slice(0, 4)}`;
  const undated = entries.length - dated.length;

  return (
    <div className="overflow-x-auto rounded border border-line bg-raised">
      <div className="min-w-[640px]">
        <div className="grid grid-cols-[200px_1fr] border-b border-line">
          <span className="px-3 py-2 text-label text-muted">{t('roadmap.productColumn')}</span>
          <div className="relative flex">
            {quarters.map((quarter) => (
              <span key={quarter} className="flex-1 border-l border-line px-2 py-2 text-label text-muted">{label(quarter)}</span>
            ))}
          </div>
        </div>
        {(sections ?? [{ key: 'all', heading: '', entries }]).map((section) => {
          const rows = section.entries.filter((entry) => entry.span.end);
          if (!rows.length) return null;
          return (
            <div key={section.key} role="rowgroup" aria-label={section.heading || undefined}>
              {section.heading && (
                <div className="border-b border-line bg-bg px-3 py-1.5 text-label font-semibold text-soft">
                  {section.heading} <span className="font-normal text-muted">· {rows.length}</span>
                </div>
              )}
              {rows.map((entry) => timelineRow(entry))}
            </div>
          );
        })}
      </div>
      {undated > 0 && <p className="px-3 py-2 text-label text-muted">{t('roadmap.undated', { count: undated })}</p>}
    </div>
  );

  function timelineRow(entry: RoadmapEntry) {
    const start = entry.span.start ?? entry.span.end!;
    const left = at(start);
    const width = Math.max(1, at(entry.span.end!) - left);
    const milestones = entry.items.filter((item) => (item.kind === 'module' || item.kind === 'project') && item.end);
    return (
      <div key={entry.product.id} className="grid grid-cols-[200px_1fr] border-b border-line last:border-b-0">
        {/* The rung under the name rather than beside it: beside it, the
            two shared one narrow column and the name — the thing the row
            is read by — was the one that got cut. */}
        <Link
          className="flex min-w-0 flex-col justify-center px-3 py-1.5 text-fg hover:text-accent"
          to={roadmapHref(entry.product)}
        >
          <span className="truncate text-body">{entry.product.name}</span>
          <span className="truncate text-caption text-muted">
            {isTopic(entry.product) ? `${t('roadmap.topic')} · ${t(stageKey(entry.stage))}` : t(stageKey(entry.stage))}
          </span>
        </Link>
        <div className="relative h-12">
          {quarters.map((quarter) => (
            <span key={quarter} aria-hidden="true" className="absolute inset-y-0 border-l border-line" style={{ insetInlineStart: `${at(quarter)}%` }} />
          ))}
          <span aria-hidden="true" className="absolute inset-y-0 border-l-2 border-accent" style={{ insetInlineStart: `${at(now)}%` }} />
          <span
            className={cn('absolute top-[18px] h-3 rounded-full', entry.health === 'late' ? 'bg-danger/40' : 'bg-accent/30')}
            style={{ insetInlineStart: `${left}%`, width: `${width}%` }}
            title={`${shortDate(start)} – ${shortDate(entry.span.end)}`}
          />
          {milestones.map((item) => (
            <span
              key={`${item.kind}.${item.id}`}
              className={cn(
                'absolute top-4 size-3.5 -translate-x-1/2 rotate-45 rounded-xs border-2',
                item.finished ? 'border-ok bg-ok' : item.end! < now ? 'border-danger bg-raised' : 'border-accent bg-raised',
              )}
              style={{ insetInlineStart: `${at(item.end!)}%` }}
              title={`${item.name} · ${shortDate(item.end)}`}
              role="img"
              aria-label={`${item.name} · ${shortDate(item.end)}`}
            />
          ))}
          {entry.target?.date && (
            <span
              className="absolute top-1 -translate-x-1/2 text-caption"
              style={{ insetInlineStart: `${at(entry.target.date)}%` }}
              title={targetLine(t, entry)}
              role="img"
              aria-label={targetLine(t, entry)}
            >
              🏁
            </span>
          )}
        </div>
      </div>
    );
  }
}
