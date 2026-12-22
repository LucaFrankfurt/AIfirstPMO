/**
 * One product's place on the roadmap: where it stands, what sales may do with
 * it, and the work that is part of it — with the two sheets that change them.
 *
 * The figures come from `useRoadmap`, the same pass the roadmap screen draws
 * from, so a product reads the same here as in its lane.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  PRODUCT_LINK_KINDS, PRODUCT_STAGES, ROADMAP_HIDE_REASONS, hiddenOf, isProductStage, productLinkId,
  type Activity, type Product, type ProductLinkKind, type ProductStage, type RoadmapHideReason, type RoadmapItem,
} from '@kolibri/shared';
import {
  HealthChip, HiddenNotice, NextLine, SalesAnswers, Signals, StageChip, StageLadder, WorkLine, kindKey, linkedIds,
  stageHintKey, stageKey, targetLine, useMayHide, useRoadmap,
} from './roadmap';
import { useT, type TranslationKey } from '../../kernel/i18n/i18n';
import { byId, list, useQuery } from '../../kernel/sync/store';
import { create, remove, update } from '../../kernel/sync/mutations';
import { useSaveChanges } from '../../kernel/design-system/row-form';
import { useCanWrite, useMe, useMemberMap } from '../../kernel/identity/session';
import { Button } from '../../kernel/design-system/ui/button';
import { Chip } from '../../kernel/design-system/ui/chip';
import { Icon } from '../../kernel/design-system/ui/icon';
import { Input, Select, Textarea, formField, formRow } from '../../kernel/design-system/ui/field';
import { MenuButton } from '../../kernel/design-system/ui/menu-button';
import { SectionHeading } from '../../kernel/design-system/ui/section';
import { Segmented, SegmentedItem } from '../../kernel/design-system/ui/segmented';
import { Sheet, useConfirm, useDirty } from '../../kernel/design-system/ui/sheet';
import { noticeWarn } from '../../kernel/design-system/ui/notice';
import { useToast } from '../../kernel/design-system/ui/toast';
import { exactTime, shortDate, today } from '../../kernel/design-system/format';
import { api } from '../../kernel/sync/api';
import { cn } from '../../kernel/design-system/cn';
import { DateField } from '../../kernel/design-system/ui/date-field';

/** Where each kind of work opens. A task opens over the screen it was found on. */
const hrefOf = (kind: ProductLinkKind, id: string): string => ({
  project: `/projects/${id}`,
  module: `/modules/${id}`,
  cycle: `/cycles/${id}`,
  task: `/t/${id}`,
  page: `/pages/${id}`,
})[kind];

/**
 * `actions` is whatever else belongs in the row of buttons: converting a topic,
 * or turning a bare product back into one. Handed in by whoever renders this —
 * the route for a product, the topic's own screen for a topic — so this file
 * does not have to know about either, and nothing imports in a circle.
 */
export function ProductRoadmap({ product, actions }: { product: Product; actions?: ReactNode }) {
  const t = useT();
  const canWrite = useCanWrite();
  const entries = useRoadmap();
  const entry = entries.find((row) => row.product.id === product.id);
  const [editing, setEditing] = useState(false);
  const [linking, setLinking] = useState(false);
  const [hiding, setHiding] = useState(false);
  const hidden = hiddenOf(product);
  const mayHide = useMayHide(product);

  if (!entry) return null;
  const byKind = PRODUCT_LINK_KINDS
    .map((kind) => ({ kind, items: entry.items.filter((item) => item.kind === kind) }))
    .filter((group) => group.items.length);

  return (
    <div className="grid gap-3.5">
      {/* Said rather than hidden: the roadmap leaves retired and archived
          products out, and a reader who arrives here from a link should not
          have to wonder why the product is missing from it. */}
      {/* Taken off on purpose, with a reason: said first, with the way back
          beside it, because a product that vanished from the roadmap is the
          question somebody arrives here with. */}
      {hidden && <HiddenNotice product={product} hidden={hidden} />}
      {!hidden && (product.status === 'retired' || !!product.archived) && <p className={noticeWarn}>{t('roadmap.notOnRoadmap')}</p>}

      <div className="grid gap-2.5 rounded border border-line bg-raised p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <StageChip stage={entry.stage} />
          {/* Since when, stamped by the server on the day the rung moved —
              the question sales asks right after "is it a pilot". */}
          {entry.stage && product.stage_changed_at && (
            <span className="text-label text-muted">{t('roadmap.since', { date: shortDate(product.stage_changed_at) })}</span>
          )}
          <HealthChip health={entry.health} />
          <span className="flex-1" />
          <span className="text-label text-muted">{targetLine(t, entry)}</span>
        </div>
        <StageLadder stage={entry.stage} target={entry.target?.stage} />
        <p className="text-label text-muted">{t(stageHintKey(entry.stage))}</p>
      </div>

      <Signals entry={entry} />

      <div className="grid gap-3.5 md:grid-cols-2">
        <div>
          <SectionHeading tight>{t('roadmap.sales')}</SectionHeading>
          <SalesAnswers guidance={entry.guidance} />
          <dl className="mt-3 grid gap-2">
            <div>
              <dt className="text-label text-muted">{t('roadmap.audience')}</dt>
              <dd className="text-body">{product.audience || '—'}</dd>
            </div>
            <div>
              <dt className="text-label text-muted">{t('roadmap.limitations')}</dt>
              {/* Kept as typed: a list of edges is usually a list, and the line
                  breaks are the structure somebody gave it. */}
              <dd className="whitespace-pre-wrap text-body">{product.limitations || '—'}</dd>
            </div>
          </dl>
        </div>
        <div>
          <SectionHeading tight>{t('roadmap.work')}</SectionHeading>
          <div className="grid gap-2">
            <WorkLine entry={entry} />
            <NextLine item={entry.next} />
          </div>
        </div>
      </div>

      {canWrite && (
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setEditing(true)}>{t('roadmap.edit')}</Button>
          <Button onClick={() => setLinking(true)}><Icon name="link" size={13} /> {t('roadmap.link')}</Button>
          <WatchButton product={product} />
          {actions}
          {!hidden && mayHide && <Button onClick={() => setHiding(true)}>{t('roadmap.hide')}</Button>}
        </div>
      )}

      <div>
        <SectionHeading>{t('roadmap.links')}</SectionHeading>
        <p className="mb-2 text-label text-muted">{t('roadmap.linksHint')}</p>
        {!byKind.length && <p className="text-label text-muted">{t('roadmap.noLinks')}</p>}
        {byKind.map((group) => (
          <div key={group.kind} className="mb-3">
            <h3 className="mb-1 text-label font-semibold text-soft">{t(`roadmap.kinds.${group.kind}` as TranslationKey)}</h3>
            <ul className="grid gap-1">
              {group.items.map((item) => <LinkedRow key={`${item.kind}.${item.id}`} product={product} item={item} />)}
            </ul>
          </div>
        ))}
        {entry.unresolved > 0 && <p className="text-label text-muted">{t('roadmap.unresolved', { count: entry.unresolved })}</p>}
      </div>

      <ProductHistory product={product} />

      <Link className="inline-flex min-h-6 w-fit items-center text-label text-accent" to="/roadmap">{t('roadmap.allRoadmap')}</Link>

      {editing && <RoadmapForm product={product} onClose={() => setEditing(false)} />}
      {hiding && <HideSheet product={product} onClose={() => setHiding(false)} />}
      {linking && <LinkPicker product={product} linked={linkedIds(entry)} onClose={() => setLinking(false)} />}
    </div>
  );
}

/**
 * Asking to be told when it changes rung — the day it becomes a pilot.
 *
 * Its owner hears anyway; this is for everybody else, sales first. A list on
 * the product rather than a row per person, the same call a page's watchers
 * made: it is changed one name at a time by the person it names.
 */
function WatchButton({ product }: { product: Product }) {
  const t = useT();
  const toast = useToast();
  const me = useMe();
  const watchers = product.watchers ?? [];
  const watching = watchers.includes(me);
  return (
    <Button
      aria-pressed={watching}
      title={t('roadmap.watchHint')}
      onClick={() => {
        update('product', product.id, { watchers: watching ? watchers.filter((id) => id !== me) : [...watchers, me] });
        toast(t(watching ? 'roadmap.unwatched' : 'roadmap.watched', { name: product.name }));
      }}
    >
      <Icon name="bell" size={13} /> {t(watching ? 'roadmap.unwatch' : 'roadmap.watch')}
    </Button>
  );
}

/**
 * Taking a product off the roadmap, and saying why.
 *
 * A reason is required and a note is not, because the reason is what the next
 * reader needs first — "done" and "out of scope" send a salesperson in opposite
 * directions — and the note is for what the reason cannot say. The sheet says
 * what does not happen, because the fear is that it disappears: it stays in
 * the catalogue, keeps its links and its history, and comes back with a click.
 */
function HideSheet({ product, onClose }: { product: Product; onClose: () => void }) {
  const t = useT();
  const toast = useToast();
  const [reason, setReason] = useState<RoadmapHideReason>('done');
  const [note, setNote] = useState('');
  return (
    <Sheet
      title={t('roadmap.hideTitle', { name: product.name })}
      onClose={onClose}
      footer={(
        <Button
          variant="primary"
          onClick={() => {
            update('product', product.id, { roadmap_hidden: reason, roadmap_hidden_note: note.trim() || null });
            toast(t('roadmap.hiddenDone', { name: product.name }));
            onClose();
          }}
        >
          {t('roadmap.hide')}
        </Button>
      )}
    >
      <p className="text-label text-muted">{t('roadmap.hideHint')}</p>
      <div className={formField}>
        <label htmlFor="rm-hide-reason">{t('roadmap.hideReason')}</label>
        <Select id="rm-hide-reason" value={reason} onChange={(event) => setReason(event.target.value as RoadmapHideReason)}>
          {ROADMAP_HIDE_REASONS.map((each) => <option key={each} value={each}>{t(`roadmap.hidden.${each}` as TranslationKey)}</option>)}
        </Select>
      </div>
      <div className={formField}>
        <label htmlFor="rm-hide-note">{t('roadmap.hideNote')}</label>
        <Textarea id="rm-hide-note" rows={3} value={note} placeholder={t('roadmap.hideNotePlaceholder')}
          onChange={(event) => setNote(event.target.value)} />
      </div>
    </Sheet>
  );
}

/** The lines of a product's trail that mean something on a roadmap. */
const HISTORY_FIELDS = new Set(['stage', 'target_stage', 'target_date', 'kind', 'status', 'roadmap_hidden']);

/**
 * Where it has stood, and when it moved — read from the activity trail.
 *
 * History rather than state, so it is fetched rather than mirrored, the way a
 * task's activity tab is; the "since" beside the rung is the part that has to
 * work offline, and that one is on the product itself. Fetched again when one
 * of the fields it shows changes, so a rung moved on this screen appears in
 * its trail without a reload.
 */
function ProductHistory({ product }: { product: Product }) {
  const t = useT();
  const members = useMemberMap();
  const [rows, setRows] = useState<Activity[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    api.productActivity(product.id)
      .then((found) => { if (live) { setRows(found as Activity[]); setFailed(false); } })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [product.id, product.stage, product.target_stage, product.target_date, product.kind, product.status, product.roadmap_hidden]);

  const stage = (value: string | null) => t(stageKey(isProductStage(value) ? value : null));
  const say = (row: Activity): string | null => {
    if (row.verb === 'created' || row.verb === 'deleted' || row.verb === 'restored') {
      return t(`roadmap.history.${row.verb}` as TranslationKey);
    }
    switch (row.field) {
      case 'stage':
        return t('roadmap.history.stage', { from: stage(row.old_value), to: stage(row.new_value) });
      case 'target_stage':
        return t('roadmap.history.target_stage', {
          from: row.old_value ? stage(row.old_value) : '—', to: row.new_value ? stage(row.new_value) : '—',
        });
      case 'target_date':
        return t('roadmap.history.target_date', {
          from: row.old_value ? shortDate(row.old_value) : '—', to: row.new_value ? shortDate(row.new_value) : '—',
        });
      case 'status':
        return t('roadmap.history.status', {
          from: t(`product.status.${row.old_value ?? 'draft'}` as TranslationKey),
          to: t(`product.status.${row.new_value ?? 'draft'}` as TranslationKey),
        });
      case 'kind':
        if (row.new_value === 'topic') return t('roadmap.history.toTopic');
        if (row.old_value === 'topic') return t('roadmap.history.toProduct');
        return null;
      case 'roadmap_hidden':
        return row.new_value
          ? t('roadmap.history.hidden', { reason: t(`roadmap.hidden.${(ROADMAP_HIDE_REASONS as readonly string[]).includes(row.new_value) ? row.new_value : 'other'}` as TranslationKey) })
          : t('roadmap.history.shown');
      default:
        return null;
    }
  };
  const lines = (rows ?? [])
    .filter((row) => row.verb !== 'updated' || HISTORY_FIELDS.has(String(row.field)))
    .map((row) => ({ row, text: say(row) }))
    .filter((line): line is { row: Activity; text: string } => !!line.text);

  return (
    <div>
      <SectionHeading>{t('roadmap.history')}</SectionHeading>
      <p className="mb-2 text-label text-muted">{t('roadmap.historyHint')}</p>
      {failed && <p className="text-label text-muted">{t('roadmap.historyOffline')}</p>}
      {!failed && rows && !lines.length && <p className="text-label text-muted">{t('roadmap.historyEmpty')}</p>}
      {lines.length > 0 && (
        <ul className="grid gap-1.5">
          {lines.map(({ row, text }) => (
            <li key={row.id} className="flex flex-wrap items-baseline gap-x-2 text-body">
              <span className="text-label text-muted">{exactTime(row.created_at)}</span>
              {/* The workspace's rule writes as `system` (`roadmap-rule.ts` on the
                  server): said as itself, not as "someone", which would read
                  as a colleague who has since left. */}
              <span className="text-label text-soft">
                {row.actor_id === 'system' ? t('roadmap.history.automatic') : members.get(String(row.actor_id))?.name ?? t('common.someone')}
              </span>
              <span>{text}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** One linked thing: what it is, how far along, when, and the way to take it off. */
function LinkedRow({ product, item }: { product: Product; item: RoadmapItem }) {
  const t = useT();
  const canWrite = useCanWrite();
  const toast = useToast();
  const { confirm, dialog } = useConfirm();
  // A cycle that ran out is over, not late — carrying work over is what cycles do.
  const late = !item.finished && !!item.end && item.kind !== 'cycle' && item.end < today();
  return (
    <li className="flex items-center gap-2 rounded-sm px-2 py-1.5 hover:bg-hover">
      <Link className="min-w-0 flex-1 truncate text-body leading-6 text-fg hover:text-accent" to={hrefOf(item.kind, item.id)}>{item.name}</Link>
      {item.kind !== 'page' && item.kind !== 'task' && (
        <span className="text-caption text-muted">{t('roadmap.itemDone', { done: String(item.done), total: String(item.total) })}</span>
      )}
      {item.finished && <Chip className="health-healthy">{t('roadmap.finished')}</Chip>}
      {late && <Chip className="health-over">{t('roadmap.overdue')}</Chip>}
      {item.end && <span className="text-caption text-muted">{shortDate(item.end)}</span>}
      {canWrite && (
        <MenuButton
          variant="ghost" size="iconSm"
          label={t('common.moreActions')}
          items={[{
            id: 'unlink',
            label: t('roadmap.unlink'),
            danger: true,
            onSelect: async () => {
              if (!(await confirm(t('roadmap.unlinkHint', { name: item.name }), t('roadmap.unlink')))) return;
              remove('productLink', productLinkId(product.id, item.kind, item.id));
              toast(t('roadmap.unlinked'));
            },
          }]}
        >
          <Icon name="dots" size={14} />
        </MenuButton>
      )}
      {dialog}
    </li>
  );
}

/**
 * Where a product stands, said by a person.
 *
 * Its own sheet rather than a section of the product form, because the people
 * who keep it current are not the people who keep the prices current — and a
 * form that opens on currencies and churn rates is a form delivery closes
 * again. The ladder's meaning is printed under the choice, so the rung is
 * picked by what it allows rather than by what its name sounds like.
 */
export function RoadmapForm({ product, onClose }: { product: Product; onClose: () => void }) {
  const t = useT();
  const toast = useToast();
  const saveChanges = useSaveChanges('product', product);
  const [form, setForm] = useState({
    stage: (isProductStage(product.stage) ? product.stage : '') as ProductStage | '',
    target_stage: (isProductStage(product.target_stage) ? product.target_stage
      : product.target_date ? 'available' : '') as ProductStage | '',
    target_date: product.target_date ?? '',
    audience: product.audience ?? '',
    limitations: product.limitations ?? '',
  });
  const dirty = useDirty(form);

  return (
    <Sheet
      title={t('roadmap.editTitle', { name: product.name })}
      onClose={onClose}
      dirty={dirty}
      footer={(
        <Button
          variant="primary"
          onClick={() => {
            saveChanges({
              stage: form.stage || null,
              // No target is no target: a date left behind with no rung would
              // still read as "available by", which nobody chose.
              target_stage: form.target_stage || null,
              target_date: form.target_stage ? (form.target_date || null) : null,
              audience: form.audience.trim() || null,
              limitations: form.limitations.trim() || null,
            });
            toast(t('roadmap.saved'));
            onClose();
          }}
        >
          {t('action.save')}
        </Button>
      )}
    >
      <div className={formField}>
        <label htmlFor="rm-stage">{t('roadmap.stageLabel')}</label>
        <Select id="rm-stage" value={form.stage} onChange={(event) => setForm({ ...form, stage: event.target.value as ProductStage | '' })}>
          <option value="">{t('roadmap.unassessed')}</option>
          {PRODUCT_STAGES.map((stage) => <option key={stage} value={stage}>{t(stageKey(stage))}</option>)}
        </Select>
        <span className="text-label text-muted">{t(stageHintKey(form.stage || null))}</span>
      </div>
      <div className={formRow}>
        <div className={cn(formField, 'min-w-0 flex-1')}>
          <label htmlFor="rm-target">{t('roadmap.targetStage')}</label>
          <Select id="rm-target" value={form.target_stage} onChange={(event) => setForm({ ...form, target_stage: event.target.value as ProductStage | '' })}>
            <option value="">{t('roadmap.noTarget')}</option>
            {PRODUCT_STAGES.map((stage) => <option key={stage} value={stage}>{t(stageKey(stage))}</option>)}
          </Select>
        </div>
        <div className={cn(formField, 'min-w-0 flex-1')}>
          <label htmlFor="rm-date">{t('roadmap.targetDate')}</label>
          <DateField
            id="rm-date" value={form.target_date} disabled={!form.target_stage}
            onChange={(value) => setForm({ ...form, target_date: value ?? '' })}
          />
        </div>
      </div>
      <div className={formField}>
        <label htmlFor="rm-audience">{t('roadmap.audience')}</label>
        <Input id="rm-audience" value={form.audience} placeholder={t('roadmap.audiencePlaceholder')}
          onChange={(event) => setForm({ ...form, audience: event.target.value })} />
      </div>
      <div className={formField}>
        <label htmlFor="rm-limits">{t('roadmap.limitations')}</label>
        <Textarea id="rm-limits" rows={4} value={form.limitations}
          onChange={(event) => setForm({ ...form, limitations: event.target.value })} />
        <span className="text-label text-muted">{t('roadmap.limitationsHint')}</span>
      </div>
    </Sheet>
  );
}

/** How many candidates the picker lists at once. A search narrows the rest. */
const SHOWN = 40;

/**
 * Choosing work to link: one kind at a time, searchable, and what is already
 * linked left out.
 *
 * It stays open after a link, because linking is rarely one thing — a
 * product's milestones come in threes — and a sheet that closes after each
 * one is a sheet opened six times. What it offers is what this device holds,
 * which is what this person may see; the server asks the same question again.
 */
function LinkPicker({ product, linked, onClose }: { product: Product; linked: Set<string>; onClose: () => void }) {
  const t = useT();
  const toast = useToast();
  const [kind, setKind] = useState<ProductLinkKind>('module');
  const [query, setQuery] = useState('');

  const candidates = useQuery(() => {
    switch (kind) {
      case 'project':
        return list('project', (row) => !row.archived)
          .map((row) => ({ id: row.id, name: row.name, hint: row.key }));
      case 'module':
        return list('module').map((row) => ({
          id: row.id, name: row.name,
          hint: [byId('project', row.project_id)?.name ?? t('module.shared'), row.target_date ? shortDate(row.target_date) : ''].filter(Boolean).join(' · '),
        }));
      case 'cycle':
        return list('cycle').map((row) => ({
          id: row.id, name: row.name,
          hint: [row.start_date, row.end_date].filter(Boolean).map((day) => shortDate(day)).join(' – '),
        }));
      case 'task':
        return list('task', (row) => !row.archived)
          .sort((a, b) => b.updated_at - a.updated_at)
          .map((row) => ({ id: row.id, name: `${row.identifier} ${row.title}`, hint: byId('project', row.project_id)?.name ?? '' }));
      case 'page':
        return list('page', (row) => !row.is_template)
          .map((row) => ({ id: row.id, name: row.title || t('common.untitled'), hint: '' }));
    }
  }, [kind]);

  const shown = useMemo(() => {
    const wanted = query.trim().toLowerCase();
    return candidates
      .filter((row) => !linked.has(productLinkId(product.id, kind, row.id)))
      .filter((row) => !wanted || row.name.toLowerCase().includes(wanted) || row.hint.toLowerCase().includes(wanted));
  }, [candidates, linked, query, kind, product.id]);

  return (
    <Sheet title={t('roadmap.linkTitle', { name: product.name })} onClose={onClose}>
      <Segmented aria-label={t('roadmap.linkKind')} className="flex-wrap">
        {PRODUCT_LINK_KINDS.map((each) => (
          <SegmentedItem key={each} pressed={kind === each} onClick={() => { setKind(each); setQuery(''); }}>
            {t(kindKey(each))}
          </SegmentedItem>
        ))}
      </Segmented>
      <div className={cn(formField, 'mt-3')}>
        <label htmlFor="rm-search">{t('roadmap.linkSearch')}</label>
        <Input id="rm-search" value={query} autoFocus onChange={(event) => setQuery(event.target.value)} />
      </div>
      {!shown.length && <p className="text-label text-muted">{t('roadmap.linkNone')}</p>}
      <ul className="grid gap-1">
        {shown.slice(0, SHOWN).map((row) => (
          <li key={row.id}>
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-sm px-2 py-2 text-start hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
              onClick={() => {
                create('productLink', { product_id: product.id, subject_kind: kind, subject_id: row.id }, productLinkId(product.id, kind, row.id));
                toast(t('roadmap.linked', { name: row.name }));
              }}
            >
              <Icon name="plus" size={13} />
              <span className="min-w-0 flex-1 truncate text-body">{row.name}</span>
              {row.hint && <span className="truncate text-caption text-muted">{row.hint}</span>}
            </button>
          </li>
        ))}
      </ul>
      {shown.length > SHOWN && <p className="mt-2 text-label text-muted">{t('roadmap.linkMore', { count: shown.length - SHOWN })}</p>}
    </Sheet>
  );
}
