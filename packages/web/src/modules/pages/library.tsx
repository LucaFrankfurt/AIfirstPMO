/**
 * The wiki as a library: spaces on the left, what is in the chosen one in the
 * middle — pages and the files on them, filtered by their labels — and the
 * chosen page's card on the right.
 *
 * The tree carried everything, and the first real knowledge base outgrew it:
 * 180 pages, 46 at the top, "Features" with 28 children, four levels deep,
 * and the tree beside a page only from 1400px. A library answers "where is
 * it?" by place and by property rather than by unfolding: a space is a page
 * marked so (`layouts.tsx`), and a property is a label whose name says its
 * group — `Audience: Owner`, `Industry: Gastro` — so filtering by audience
 * needs no new field, works offline, and is the label people already set.
 *
 * Shown on `/pages` once a workspace has a space; until then the tree is the
 * wiki, as it always was. Either can be chosen on a device (`LIBRARY_KEY`).
 */
import { useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { attachmentSubject, comparePages, labelFacet, matchesTerms, parseTerms, pathOf, type Attachment, type Page } from '@kolibri/shared';
import { Header } from '../../kernel/design-system/chrome';
import { useT } from '../../kernel/i18n/i18n';
import { byId, list, useQuery } from '../../kernel/sync/store';
import { fileSrc } from '../../kernel/sync/server';
import { useCanWrite, useMe, useSession } from '../../kernel/identity/session';
import { useToast } from '../../kernel/design-system/ui/toast';
import { addFileEntries } from './file-entry';
import { Button } from '../../kernel/design-system/ui/button';
import { Input } from '../../kernel/design-system/ui/field';
import { Icon } from '../../kernel/design-system/ui/icon';
import { relativeTime } from '../../kernel/design-system/format';
import { useMinute } from '../../kernel/design-system/minute';
import { useBacklinks } from './page-links';
import { descendantsOf } from './page-tree';
import { layoutOf } from './layouts';
import { PageStatusChip } from './status';
import { useKnowledgeCoverage, type Coverage } from './coverage';
import { isPublicKnowledge } from './public-knowledge';

/** Which way this device shows the wiki: `library` or `tree`. A device's choice, like a fold. */
export const LIBRARY_KEY = 'kolibri.pages-view';

export function readPagesView(): 'library' | 'tree' | null {
  try {
    const kept = localStorage.getItem(LIBRARY_KEY);
    return kept === 'library' || kept === 'tree' ? kept : null;
  } catch {
    return null;
  }
}

export function keepPagesView(view: 'library' | 'tree'): void {
  try { localStorage.setItem(LIBRARY_KEY, view); } catch { /* storage refused: the default stands */ }
}

interface Facets { groups: { group: string; values: { id: string; value: string }[] }[] }

function facetsOf(pages: Page[]): Facets {
  const groups = new Map<string, Map<string, string>>();
  for (const page of pages) {
    for (const id of page.labels ?? []) {
      const label = byId('label', id);
      if (!label) continue;
      const { group, value } = labelFacet(String(label.name ?? ''));
      const values = groups.get(group) ?? new Map<string, string>();
      values.set(id, value);
      groups.set(group, values);
    }
  }
  return {
    groups: [...groups].sort(([a], [b]) => (a ? (b ? a.localeCompare(b) : -1) : 1))
      .map(([group, values]) => ({ group, values: [...values].map(([id, value]) => ({ id, value })).sort((a, b) => a.value.localeCompare(b.value)) })),
  };
}

/** A page passes when it has, in every group something is picked in, one of the picked values. */
function passes(page: Page, picked: Set<string>, facets: Facets): boolean {
  const has = new Set(page.labels ?? []);
  return facets.groups.every(({ values }) => {
    const wanted = values.filter((one) => picked.has(one.id));
    return !wanted.length || wanted.some((one) => has.has(one.id));
  });
}

export function Library({ onTree }: { onTree: () => void }) {
  useMinute(); // re-reads the ages below once a minute — `design-system/minute.ts`
  const t = useT();
  const navigate = useNavigate();
  const { workspaceId } = useSession();
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const coverage = useKnowledgeCoverage(workspaceId);
  const canWrite = useCanWrite();
  const me = useMe();
  const toast = useToast();
  const picker = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState(false);

  const wiki = useQuery(
    () => list('page', (page) => page.workspace_id === workspaceId && !page.archived && !page.is_template) as Page[],
    [workspaceId],
  );
  const files = useQuery(() => list('attachment', (row) => row.workspace_id === workspaceId), [workspaceId]);
  const lookup = (id: string) => byId('page', id);
  const untitled = t('common.untitled');

  const spaces = useMemo(() => wiki.filter((page) => !page.parent_id && layoutOf(page) === 'space').sort(comparePages), [wiki]);
  const loose = useMemo(() => wiki.filter((page) => !page.parent_id && layoutOf(page) !== 'space').sort(comparePages), [wiki]);
  const at = params.get('in') ?? spaces[0]?.id ?? '';
  const place = at ? byId('page', at) : undefined;
  // The space the place is in, so it stays marked while a section of it is open.
  const spaceOf = useMemo(() => {
    const seen = new Set<string>();
    let id: string | null = at || null;
    while (id && !seen.has(id)) {
      seen.add(id);
      const parent: string | null = byId('page', id)?.parent_id ?? null;
      if (!parent) return id;
      id = parent;
    }
    return null;
  }, [at, wiki]);
  const sections = useMemo(() => wiki.filter((page) => page.parent_id === at).sort(comparePages), [wiki, at]);
  const selected = params.get('page');

  /** Everything under the place, chapters folded into the page they are read in. */
  const inside = useMemo(() => {
    if (!at) return loose;
    const all = descendantsOf(wiki, at);
    return all.filter((page) => !page.parent_id || layoutOf(byId('page', page.parent_id)) !== 'chapters');
  }, [wiki, at, loose]);
  const facets = useMemo(() => facetsOf(inside), [inside]);
  const shown = useMemo(() => {
    const terms = parseTerms(query);
    return inside
      .filter((page) => passes(page, picked, facets) && (!terms.length || matchesTerms(`${page.title} ${pathOf(page.id, lookup, untitled)}`, terms)))
      .sort((a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0));
  }, [inside, picked, facets, query]);
  const shownFiles = useMemo(() => {
    const ids = new Set(inside.map((page) => page.id));
    const terms = parseTerms(query);
    return files.filter((file) => {
      const subject = attachmentSubject(file);
      // A file that is an entry of its own is listed once, as its page.
      return subject?.kind === 'page' && ids.has(subject.id) && byId('page', subject.id)?.title !== file.name
        && (!terms.length || matchesTerms(file.name, terms));
    });
  }, [files, inside, query]);

  const go = (next: Record<string, string | null>) => {
    const out = new URLSearchParams(params);
    for (const [key, value] of Object.entries(next)) {
      if (value) out.set(key, value);
      else out.delete(key);
    }
    setParams(out, { replace: true });
  };
  const toggle = (id: string) => setPicked((now) => {
    const next = new Set(now);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const relative = (page: Page) => {
    const full = pathOf(page.id, lookup, untitled);
    const base = place ? [pathOf(place.id, lookup, untitled), place.title || untitled].filter(Boolean).join(' › ') : '';
    return base && full.startsWith(base) ? full.slice(base.length).replace(/^ › /, '') : full;
  };

  return (
    <>
      <Header title={t('library.title')}>
        <Button variant="secondary" size="sm" onClick={() => { keepPagesView('tree'); onTree(); }}>
          <Icon name="hierarchy" size={14} /> <span className="hide-sm">{t('library.tree')}</span>
        </Button>
        <Button variant="secondary" size="sm" onClick={() => navigate('/pages/files')}>
          <Icon name="attach" size={14} /> <span className="hide-sm">{t('files.title')}</span>
        </Button>
        {/* A file as an entry of the place that is open, beside its pages. */}
        {canWrite && (
          <>
            <Button variant="primary" size="sm" disabled={adding} onClick={() => picker.current?.click()}>
              <Icon name="plus" size={14} /> <span className="hide-sm">{adding ? t('attachment.uploading') : t('library.addFile')}</span>
            </Button>
            <input
              ref={picker} type="file" hidden multiple
              onChange={async (event) => {
                const picked = [...(event.target.files ?? [])];
                event.target.value = '';
                if (!picked.length || !me) return;
                setAdding(true);
                try {
                  const made = await addFileEntries(picked, at || null, me, workspaceId);
                  toast(t('library.filesAdded', { count: made.length }));
                } catch (error) {
                  toast(error instanceof Error ? t('editor.uploadFailedReason', { reason: error.message }) : t('editor.uploadFailed'));
                } finally {
                  setAdding(false);
                }
              }}
            />
          </>
        )}
      </Header>
      <div className="library">
        <nav className="library-nav" aria-label={t('library.spaces')}>
          <span className="library-head">{t('library.spaces')}</span>
          {spaces.map((space) => (
            <button key={space.id} type="button" className={`library-place${space.id === spaceOf ? ' on' : ''}`} onClick={() => go({ in: space.id, page: null })}>
              <span className="truncate">{space.icon ?? '📁'} {space.title || untitled}</span>
              <span className="text-caption text-muted">{descendantsOf(wiki, space.id).length}</span>
            </button>
          ))}
          {place && sections.length > 0 && <span className="library-head">{place.title || untitled}</span>}
          {place && sections.map((section) => (
            <button key={section.id} type="button" className={`library-place sub${section.id === at ? ' on' : ''}`} onClick={() => go({ in: section.id, page: null })}>
              <span className="truncate">{section.title || untitled}</span>
              <span className="text-caption text-muted">{descendantsOf(wiki, section.id).length}</span>
            </button>
          ))}
          <span className="library-head">{t('library.elsewhere')}</span>
          <button type="button" className={`library-place${!at ? ' on' : ''}`} onClick={() => go({ in: '', page: null })}>
            <span className="truncate">{t('library.topLevel')}</span>
            <span className="text-caption text-muted">{loose.length}</span>
          </button>
          <Link className="library-place" to="/pages/knowledge"><span className="truncate">{t('page.publicKnowledge')}</span></Link>
          <Link className="library-place" to="/pages/tidy"><span className="truncate">{t('page.tidy')}</span></Link>
        </nav>

        <section className="library-list">
          <div className="text-caption text-muted truncate">{place ? [pathOf(place.id, lookup, untitled), place.title || untitled].filter(Boolean).join(' › ') : t('library.topLevel')}</div>
          <div className="flex flex-wrap items-center gap-2 my-2">
            {place && <Link to={`/pages/${place.id}`} className="text-headline font-semibold truncate">{place.title || untitled}</Link>}
            <span className="text-label text-muted">{t('library.count', { pages: shown.length, files: shownFiles.length })}</span>
          </div>
          <Input
            placeholder={t('library.filter')} aria-label={t('library.filter')}
            value={query} onChange={(event) => setQuery(event.target.value)} style={{ maxWidth: 320 }}
          />
          {facets.groups.map(({ group, values }) => (
            <div key={group || '-'} className="library-facets">
              <span className="text-caption text-muted">{group || t('library.labels')}</span>
              {values.map((one) => (
                <button key={one.id} type="button" className={`library-chip${picked.has(one.id) ? ' on' : ''}`} aria-pressed={picked.has(one.id)} onClick={() => toggle(one.id)}>
                  {one.value}
                </button>
              ))}
            </div>
          ))}
          <div className="mt-2">
            {shown.map((page) => {
              const chapters = layoutOf(page) === 'chapters' ? wiki.filter((one) => one.parent_id === page.id).sort(comparePages) : [];
              return (
                <button
                  key={page.id} type="button"
                  className={`library-row${selected === page.id ? ' on' : ''}`}
                  onClick={() => (window.matchMedia?.('(min-width: 1100px)').matches ? go({ page: page.id }) : navigate(`/pages/${page.id}`))}
                  onDoubleClick={() => navigate(`/pages/${page.id}`)}
                >
                  <span className="library-icon">{page.icon ?? '📄'}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{page.title || untitled}</span>
                    <span className="block truncate text-caption text-muted">
                      {[relative(page), (page.labels ?? []).map((id) => labelFacet(String(byId('label', id)?.name ?? '')).value).filter(Boolean).join(', ')].filter(Boolean).join(' · ')}
                    </span>
                    {chapters.length > 0 && (
                      <span className="library-chapters">{chapters.map((one) => <span key={one.id}>{one.title || untitled}</span>)}</span>
                    )}
                  </span>
                  <span className="text-caption text-muted hide-sm">{relativeTime(page.updated_at)}</span>
                </button>
              );
            })}
            {shownFiles.map((file) => (
              <a key={file.id} className="library-row" href={fileSrc(file.url)} target="_blank" rel="noreferrer">
                <span className="library-icon"><Icon name="attach" size={14} /></span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{file.name}</span>
                  <span className="block truncate text-caption text-muted">{fileWhere(file, lookup, untitled)}</span>
                </span>
                <span className="text-caption text-muted hide-sm">{relativeTime(file.created_at)}</span>
              </a>
            ))}
            {!shown.length && !shownFiles.length && <p className="text-label text-muted">{t('page.filterNone')}</p>}
          </div>
        </section>

        <aside className="library-card" aria-label={t('library.details')}>
          {selected && byId('page', selected) ? <PageCard page={byId('page', selected) as Page} wiki={wiki} files={files} coverage={coverage} /> : (
            <p className="text-label text-muted">{t('library.pick')}</p>
          )}
        </aside>
      </div>
    </>
  );
}

const fileWhere = (file: Attachment, lookup: (id: string) => Page | undefined, untitled: string): string => {
  const subject = attachmentSubject(file);
  if (subject?.kind !== 'page') return '';
  const page = lookup(subject.id);
  return page ? [pathOf(page.id, lookup, untitled), page.title || untitled].filter(Boolean).join(' › ') : '';
};

/** The right-hand card: what a page is, what it holds, and what it is tied to. */
function PageCard({ page, wiki, files, coverage }: { page: Page; wiki: Page[]; files: Attachment[]; coverage: Coverage | null }) {
  const t = useT();
  const untitled = t('common.untitled');
  const backlinks = useBacklinks(page.id);
  const chapters = layoutOf(page) === 'chapters' ? wiki.filter((one) => one.parent_id === page.id).sort(comparePages) : [];
  const own = files.filter((file) => {
    const subject = attachmentSubject(file);
    return subject?.kind === 'page' && subject.id === page.id;
  });
  const grouped = new Map<string, string[]>();
  for (const id of page.labels ?? []) {
    const { group, value } = labelFacet(String(byId('label', id)?.name ?? ''));
    if (!value) continue;
    grouped.set(group, [...(grouped.get(group) ?? []), value]);
  }
  return (
    <div className="flex flex-col gap-3">
      <div>
        <div className="text-caption text-muted">{pathOf(page.id, (id) => byId('page', id), untitled)}</div>
        <Link to={`/pages/${page.id}`} className="text-title font-semibold">{page.icon ?? '📄'} {page.title || untitled}</Link>
        <div className="flex flex-wrap items-center gap-1.5 mt-1"><PageStatusChip page={page} /></div>
      </div>
      {grouped.size > 0 && (
        <dl className="library-props">
          {[...grouped].map(([group, values]) => (
            <div key={group || '-'}><dt>{group || t('library.labels')}</dt><dd>{values.join(', ')}</dd></div>
          ))}
        </dl>
      )}
      {coverage && isPublicKnowledge(page) && (
        <div>
          <div className="text-caption text-muted mb-1">{t('library.assistant', { days: coverage.days })}</div>
          <div className={`text-label${coverage.sources[page.id] ? '' : ' text-muted'}`}>
            {coverage.sources[page.id]
              ? t('library.sourceOf', { count: coverage.sources[page.id] })
              : t('library.neverSource')}
          </div>
        </div>
      )}
      {chapters.length > 0 && (
        <div>
          <div className="text-caption text-muted mb-1">{t('page.chapters')}</div>
          {chapters.map((one, at) => <Link key={one.id} to={`/pages/${page.id}#chapter-${one.id}`} className="block truncate text-label">{at + 1}. {one.title || untitled}</Link>)}
        </div>
      )}
      {backlinks.length > 0 && (
        <div>
          <div className="text-caption text-muted mb-1">{t('library.linkedFrom', { count: backlinks.length })}</div>
          {backlinks.slice(0, 6).map((link) => <Link key={link.page.id} to={`/pages/${link.page.id}`} className="block truncate text-label">{link.page.title || untitled}</Link>)}
        </div>
      )}
      {own.length > 0 && (
        <div>
          <div className="text-caption text-muted mb-1">{t('attachment.files')}</div>
          {own.map((file) => <a key={file.id} href={fileSrc(file.url)} target="_blank" rel="noreferrer" className="block truncate text-label">{file.name}</a>)}
        </div>
      )}
      <Link to={`/pages/${page.id}`} className="text-label">{t('library.open')} →</Link>
    </div>
  );
}
