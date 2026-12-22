/**
 * The estate: what runs, what it will run, and how you get from one to the
 * other.
 *
 * Four tabs, and the second is the one the feature exists for. **Landscape**
 * takes two dates and answers what goes, what arrives and what the difference
 * costs — because a landscape here is a date rather than a document, so
 * "current" and "future" are the same screen asked twice rather than two lists
 * somebody has to keep in step by hand. See `landscape.ts`.
 */
import { useMemo, useState } from 'react';
import {
  compareLandscapes, costOfLandscape, landscapeOn, livenessOn, moveProgress, noticeBy, noticeDue,
  type Component, type Move, type Vendor,
} from '@kolibri/shared';
import { useSearchParams } from 'react-router-dom';
import { Header } from '../../../kernel/design-system/chrome';
import {
  ComponentCost, ComponentForm, Cost, Delta, Lifecycles, MoveForm, VendorForm,
  envKey, kindKey, moveStatusKey, useComponentRows, useVendorMap, vendorKindKey,
} from '../landscape';
import { Stat } from '../../../kernel/design-system/ui/stat';
import { Empty } from '../../../kernel/design-system/ui/empty';
import { Icon } from '../../../kernel/design-system/ui/icon';
import { useConfirm } from '../../../kernel/design-system/ui/sheet';
import { Button } from '../../../kernel/design-system/ui/button';
import { Chip } from '../../../kernel/design-system/ui/chip';
import { Select } from '../../../kernel/design-system/ui/field';
import { SectionHeading } from '../../../kernel/design-system/ui/section';
import { shortDate, today } from '../../../kernel/design-system/format';
import { useT, type TranslationKey } from '../../../kernel/i18n/i18n';
import { remove } from '../../../kernel/sync/mutations';
import { list, useQuery } from '../../../kernel/sync/store';
import { useTabStrip } from '../../../kernel/design-system/tab-strip';
import { TabButton, TabList } from '../../../kernel/design-system/ui/tabs';
import { useCanWrite, useFeature } from '../../../kernel/identity/session';
import { pageBody } from '../../../kernel/design-system/ui/page';
import { statHint, statLabel, statRow, statTile, statValue } from '../../../kernel/design-system/ui/stat';
import { cn } from '../../../kernel/design-system/cn';
import { DataTable, Td, Th, Tr, cellLink, rowOpen } from '../../../kernel/design-system/ui/data-table';
import { DateField } from '../../../kernel/design-system/ui/date-field';

const TABS = ['register', 'landscape', 'moves', 'vendors'] as const;
type Tab = (typeof TABS)[number];
const TAB_KEY: Record<Tab, TranslationKey> = {
  register: 'estate.tabRegister',
  landscape: 'estate.tabLandscape',
  moves: 'estate.tabMoves',
  vendors: 'estate.tabVendors',
};

/** Six months out — far enough that a plan has happened, near enough to be real. */
const defaultFuture = (): string => {
  const date = new Date();
  date.setUTCMonth(date.getUTCMonth() + 6);
  return date.toISOString().slice(0, 10);
};

export function Infrastructure() {
  const t = useT();
  const enabled = useFeature('infrastructure');
  const [params, setParams] = useSearchParams();
  const asked = params.get('tab');
  const [tab, setTab] = useState<Tab>(TABS.includes(asked as Tab) ? asked as Tab : 'register');
  const strip = useTabStrip(tab);

  if (!enabled) {
    return (
      <>
        <Header title={t('estate.title')} />
        <Empty icon="offline" title={t('estate.offTitle')} hint={t('estate.offHint')} />
      </>
    );
  }

  return (
    <>
      <Header
        title={t('estate.title')}
        tabs={(
          <TabList ref={strip} className="tabs">
            {TABS.map((name) => (
              <TabButton
                key={name}
                active={tab === name}
                onClick={() => {
                  setTab(name);
                  setParams(name === 'register' ? {} : { tab: name }, { replace: true });
                }}
              >
                {t(TAB_KEY[name])}
              </TabButton>
            ))}
          </TabList>
        )}
      />
      {tab === 'register' && <Register />}
      {tab === 'landscape' && <Landscape />}
      {tab === 'moves' && <Moves />}
      {tab === 'vendors' && <Vendors />}
    </>
  );
}

/* --------------------------------------------------------------- register */

function Register() {
  const t = useT();
  const canWrite = useCanWrite();
  const { confirm, dialog } = useConfirm();
  const vendors = useVendorMap();
  const [editing, setEditing] = useState<Component | 'new' | null>(null);
  const [environment, setEnvironment] = useState('');
  const [showRetired, setShowRetired] = useState(false);

  const all = useQuery(() => list('component'), []);
  const filtered = useMemo(() => all
    .filter((row) => (environment ? row.environment === environment : true))
    // Retired components are kept and hidden by default: they are the answer to
    // "what used to run here", which somebody asks about twice a year.
    .filter((row) => (showRetired ? true : row.status !== 'retired')),
  [all, environment, showRetired]);
  const rows = useComponentRows(filtered);
  const cost = useMemo(() => costOfLandscape(landscapeOn(all, today())), [all]);

  return (
    <div className={pageBody}>
      <div className={statRow}>
        <Stat label={t('estate.running')} value={String(landscapeOn(all, today()).length)} hint={t('estate.runningHint')} />
        <div className={statTile}>
          <span className={statLabel}>{t('estate.annualRunRate')}</span>
          <strong className={statValue}><Cost of={cost.annual} compact /></strong>
          {cost.unpriced > 0 && <span className={statHint}>{t('estate.unpriced', { count: cost.unpriced })}</span>}
        </div>
        <div className={statTile}>
          <span className={statLabel}>{t('estate.bought')}</span>
          <strong className={statValue}><Cost of={cost.oneOff} compact /></strong>
          <span className={statHint}>{t('estate.oneOffHint')}</span>
        </div>
      </div>

      <div className="week-bar flex-wrap">
        <Select className="w-auto" aria-label={t('estate.environment')} value={environment} onChange={(event) => setEnvironment(event.target.value)}>
          <option value="">{t('estate.allEnvironments')}</option>
          {['production', 'staging', 'development', 'shared'].map((env) => (
            <option key={env} value={env}>{t(envKey(env))}</option>
          ))}
        </Select>
        <label className="target-field">
          <span className="select-box"><input type="checkbox" checked={showRetired} onChange={(event) => setShowRetired(event.target.checked)} /></span>
          {t('estate.showRetired')}
        </label>
        <div className="flex-1 min-w-0" />
        {canWrite && (
          <Button variant="primary" size="sm" onClick={() => setEditing('new')}>
            <Icon name="plus" size={14} /> {t('estate.addComponent')}
          </Button>
        )}
      </div>

      {!rows.length ? (
        <Empty icon="server" title={t('estate.emptyTitle')} hint={t('estate.emptyHint')} />
      ) : (
        <div className="table-wrap">
          <DataTable>
            <thead>
              <tr>
                <Th>{t('estate.name')}</Th>
                <Th>{t('estate.kindLabel')}</Th>
                <Th>{t('estate.environment')}</Th>
                <Th>{t('estate.vendor')}</Th>
                <Th>{t('estate.statusLabel')}</Th>
                <Th>{t('estate.window')}</Th>
                <Th numeric>{t('estate.cost')}</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {rows.map(({ component, depth }) => (
                <Tr key={component.id} onClick={() => canWrite && setEditing(component)}>
                  <Td lead>
                    {/* Depth as padding rather than as a separate column: an
                        instance is a thing on a machine, not a different kind
                        of row. */}
                    <span style={{ paddingInlineStart: depth * 18 }}>
                      {depth > 0 && <span className="tree-branch" aria-hidden>└ </span>}
                      {canWrite ? <button type="button" className={cn(rowOpen, cellLink)}>{component.name}</button> : component.name}
                    </span>
                    {component.reference && <span className="row-sub" style={{ paddingInlineStart: depth * 18 }}>{component.reference}</span>}
                  </Td>
                  <Td>{t(kindKey(component.kind))}</Td>
                  <Td>{t(envKey(component.environment))}</Td>
                  <Td>{vendors.get(component.vendor_id ?? '')?.name ?? <span className="text-muted">—</span>}</Td>
                  <Td><Lifecycles status={component.status} /></Td>
                  <Td className="text-label text-muted">
                    {component.live_from ? shortDate(component.live_from) : '—'}
                    {component.live_until ? ` → ${shortDate(component.live_until)}` : ''}
                  </Td>
                  <Td numeric>
                    <ComponentCost component={component} />
                    {component.line_id && <span className="row-sub">{t('estate.budgeted')}</span>}
                  </Td>
                  <Td>
                    {canWrite && (
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t('action.delete')}
                        onClick={async (event) => {
                          event.stopPropagation();
                          if (await confirm(t('estate.deleteComponent', { name: component.name }))) {
                            remove('component', component.id);
                          }
                        }}
                      >
                        <Icon name="trash" size={14} />
                      </Button>
                    )}
                  </Td>
                </Tr>
              ))}
            </tbody>
          </DataTable>
        </div>
      )}

      {editing && <ComponentForm component={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {dialog}
    </div>
  );
}

/* -------------------------------------------------------------- landscape */

/**
 * Two dates, and everything that follows from them.
 *
 * The screen the feature exists for. Nothing here is stored: pick a day and the
 * estate as of that day falls out of the rows already in the register, so the
 * future never goes stale and nobody has to remember to move a component from
 * one list to another when the day arrives.
 */
function Landscape() {
  const t = useT();
  const vendors = useVendorMap();
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(defaultFuture());
  const components = useQuery(() => list('component'), []);
  const diff = useMemo(() => compareLandscapes(components, from, to), [components, from, to]);

  const brief = (rows: Component[], tone: string) => (
    <ul className={`landscape-list ${tone}`}>
      {rows.map((component) => (
        <li key={component.id}>
          <span className="flex-1 min-w-0 truncate">{component.name}</span>
          <span className="text-label text-muted">{t(kindKey(component.kind))}</span>
          <span className="text-label text-muted">{vendors.get(component.vendor_id ?? '')?.name ?? ''}</span>
          <ComponentCost component={component} />
        </li>
      ))}
    </ul>
  );

  return (
    <div className={pageBody}>
      <div className="week-bar flex-wrap">
        <label className="target-field">
          {t('estate.from')}
          <DateField className="w-auto" value={from} onChange={(value) => setFrom(value ?? today())} />
        </label>
        <label className="target-field">
          {t('estate.to')}
          <DateField className="w-auto" value={to} onChange={(value) => setTo(value ?? today())} />
        </label>
        <div className="flex-1 min-w-0" />
        <Button size="sm" onClick={() => { setFrom(today()); setTo(defaultFuture()); }}>{t('estate.reset')}</Button>
      </div>

      <div className={statRow}>
        <div className={statTile}>
          <span className={statLabel}>{t('estate.costNow')}</span>
          <strong className={statValue}><Cost of={diff.costFrom.annual} compact /></strong>
          <span className={statHint}>{t('estate.componentCount', { count: diff.costFrom.components })}</span>
        </div>
        <div className={statTile}>
          <span className={statLabel}>{t('estate.costThen')}</span>
          <strong className={statValue}><Cost of={diff.costTo.annual} compact /></strong>
          <span className={statHint}>{t('estate.componentCount', { count: diff.costTo.components })}</span>
        </div>
        <div className={statTile}>
          <span className={statLabel}>{t('estate.difference')}</span>
          <strong className={statValue}><Delta of={diff.annualDelta} /></strong>
          <span className={statHint}>{t('estate.perYearHint')}</span>
        </div>
      </div>

      {/* Said rather than left to be discovered. A planned component with no
          start date is in neither answer, and a screen that quietly left it out
          of both would stop describing the plan. */}
      {diff.undated.length > 0 && (
        <div className="notice-strip">
          <Icon name="help" size={14} />
          <span>{t('estate.undatedCount', { count: diff.undated.length })}</span>
          <span className="text-label text-muted truncate">
            {diff.undated.map((component) => component.name).join(', ')}
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="rounded border border-line bg-raised p-3.5">
          <SectionHeading tight>{t('estate.leaving', { count: diff.leaving.length })}</SectionHeading>
          {diff.leaving.length ? brief(diff.leaving, 'leaving') : <p className="text-body text-muted">{t('estate.nothingLeaves')}</p>}
        </div>
        <div className="rounded border border-line bg-raised p-3.5">
          <SectionHeading tight>{t('estate.arriving', { count: diff.arriving.length })}</SectionHeading>
          {diff.arriving.length ? brief(diff.arriving, 'arriving') : <p className="text-body text-muted">{t('estate.nothingArrives')}</p>}
        </div>
      </div>

      <p className="mt-3 text-label text-muted">{t('estate.stayingCount', { count: diff.staying.length })}</p>
      <p className="text-label text-muted">{t('estate.landscapeHint')}</p>
    </div>
  );
}

/* ------------------------------------------------------------------ moves */

function Moves() {
  const t = useT();
  const canWrite = useCanWrite();
  const { confirm, dialog } = useConfirm();
  const [editing, setEditing] = useState<Move | 'new' | null>(null);
  const components = useQuery(() => list('component'), []);
  const moves = useQuery(() => list('move'), []);
  const byId = useMemo(() => new Map(components.map((row) => [row.id, row.name])), [components]);
  const day = today();

  const sorted = useMemo(
    () => [...moves].sort((a, b) => (a.target_date ?? '9999').localeCompare(b.target_date ?? '9999')),
    [moves],
  );

  return (
    <div className={pageBody}>
      <p className="text-label text-muted">{t('estate.movesHint')}</p>
      {canWrite && (
        <div className="mb-3 flex justify-end">
          <Button variant="primary" size="sm" onClick={() => setEditing('new')}>
            <Icon name="plus" size={14} /> {t('estate.addMove')}
          </Button>
        </div>
      )}

      {!sorted.length ? (
        <Empty icon="search" title={t('estate.noMoves')} hint={t('estate.noMovesHint')} />
      ) : (
        <div className="scenario-list">
          {sorted.map((move) => {
            const progress = moveProgress(move, components, day);
            return (
              <div className="move-card" key={move.id}>
                <div className="move-head">
                  <strong className="flex-1 min-w-0 truncate">{move.name}</strong>
                  <Chip>{t(moveStatusKey(move.status))}</Chip>
                  {move.target_date && <span className="text-label text-muted">{shortDate(move.target_date)}</span>}
                  {canWrite && (
                    <>
                      <Button variant="ghost" size="icon" aria-label={t('action.edit')} onClick={() => setEditing(move)}>
                        <Icon name="pencil" size={14} />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t('action.delete')}
                        onClick={async () => {
                          if (await confirm(t('estate.deleteMove', { name: move.name }))) remove('move', move.id);
                        }}
                      >
                        <Icon name="trash" size={14} />
                      </Button>
                    </>
                  )}
                </div>
                {move.description && <p className="move-desc">{move.description}</p>}
                <div className="move-lists">
                  {move.leaving.length > 0 && (
                    <span className="move-side">
                      <b>{t('estate.retires')}</b> {move.leaving.map((id) => byId.get(id) ?? id).join(', ')}
                    </span>
                  )}
                  {move.arriving.length > 0 && (
                    <span className="move-side">
                      <b>{t('estate.bringsIn')}</b> {move.arriving.map((id) => byId.get(id) ?? id).join(', ')}
                    </span>
                  )}
                </div>
                {progress.done !== null && (
                  <div className="move-progress">
                    <span className="bar-track">
                      {/* Nothing at all at zero. `.bar-fill` carries a 2px
                          minimum so a small share stays visible, which on a
                          move nobody has started draws a stub that says some
                          of it is done. */}
                      {progress.done > 0 && (
                        <span className="bar-fill" style={{ width: `${progress.done * 100}%`, background: 'var(--chart-2)' }} />
                      )}
                    </span>
                    <span className="text-label text-muted">
                      {t('estate.moveDone', { done: progress.retired + progress.arrived, total: progress.retiring + progress.arriving })}
                    </span>
                  </div>
                )}
                {/* The register against the claim. A move marked done with a
                    server still running is the discrepancy this exists to find
                    — a plan nobody executed reads exactly like one that was. */}
                {progress.disagrees && (
                  <p className="move-warning">
                    <Icon name="help" size={13} /> {t('estate.moveDisagrees')}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}

      {editing && <MoveForm move={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {dialog}
    </div>
  );
}

/* ---------------------------------------------------------------- vendors */

function Vendors() {
  const t = useT();
  const canWrite = useCanWrite();
  const { confirm, dialog } = useConfirm();
  const [editing, setEditing] = useState<Vendor | 'new' | null>(null);
  const vendors = useQuery(() => list('vendor', (row) => !row.archived), []);
  const components = useQuery(() => list('component'), []);
  const day = today();
  const due = useMemo(() => noticeDue(vendors, day, 90), [vendors, day]);

  return (
    <div className={pageBody}>
      {/* Notice periods, first, because this is the one thing in the register
          with a deadline on it — and the date somebody misses is this one
          rather than the contract's end. */}
      {due.length > 0 && (
        <div className="notice-strip warn">
          <Icon name="bell" size={14} />
          <span>{t('estate.noticeDue', { count: due.length })}</span>
          <span className="text-label truncate">
            {due.map((row) => `${row.vendor.name} — ${shortDate(row.by)}`).join(' · ')}
          </span>
        </div>
      )}

      {canWrite && (
        <div className="mb-3 flex justify-end">
          <Button variant="primary" size="sm" onClick={() => setEditing('new')}>
            <Icon name="plus" size={14} /> {t('estate.addVendor')}
          </Button>
        </div>
      )}

      {!vendors.length ? (
        <Empty icon="tag" title={t('estate.noVendors')} hint={t('estate.noVendorsHint')} />
      ) : (
        <div className="table-wrap">
          <DataTable>
            <thead>
              <tr>
                <Th>{t('estate.vendor')}</Th>
                <Th>{t('estate.kindLabel')}</Th>
                <Th numeric>{t('estate.components')}</Th>
                <Th numeric>{t('estate.annualRunRate')}</Th>
                <Th>{t('estate.contractEnd')}</Th>
                <Th>{t('estate.noticeByColumn')}</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {vendors.map((vendor) => {
                const theirs = landscapeOn(components.filter((row) => row.vendor_id === vendor.id), day);
                const cost = costOfLandscape(theirs);
                const notice = noticeBy(vendor);
                return (
                  <Tr key={vendor.id} onClick={() => canWrite && setEditing(vendor)}>
                    <Td lead>
                      {canWrite ? <button type="button" className={rowOpen}>{vendor.name}</button> : vendor.name}
                      {vendor.contact && <span className="row-sub">{vendor.contact}</span>}
                    </Td>
                    <Td>{t(vendorKindKey(vendor.kind))}</Td>
                    <Td numeric>{theirs.length}</Td>
                    <Td numeric><Cost of={cost.annual} /></Td>
                    <Td>{vendor.contract_end ? shortDate(vendor.contract_end) : <span className="text-muted">—</span>}</Td>
                    <Td>{notice && vendor.notice_days ? shortDate(notice) : <span className="text-muted">—</span>}</Td>
                    <Td>
                      {canWrite && (
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={t('action.delete')}
                          onClick={async (event) => {
                            event.stopPropagation();
                            if (await confirm(t('estate.deleteVendor', { name: vendor.name }))) {
                              remove('vendor', vendor.id);
                            }
                          }}
                        >
                          <Icon name="trash" size={14} />
                        </Button>
                      )}
                    </Td>
                  </Tr>
                );
              })}
            </tbody>
          </DataTable>
        </div>
      )}

      {editing && <VendorForm vendor={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {dialog}
    </div>
  );
}

/** Whether a component is in any landscape at all. Used by the register's rows. */
export const inALandscape = (component: Component, day: string): boolean =>
  livenessOn(component, day) !== 'undated';
