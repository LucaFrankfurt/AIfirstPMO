/**
 * Every file in the workspace, on one screen: what it is, where it hangs, who
 * put it there, and whether anything still shows it.
 *
 * A file always belonged to one thing — a page, a task, a decision — and could
 * only be found by opening that thing. There was no list of them, the search
 * does not know their names, and "the price list somebody attached in spring"
 * was a hunt through pages. This is the list. Like the knowledge base it is a
 * view, not a place: the rows are the attachments the device already has,
 * filtered, and a file stays where it hangs.
 *
 * *Not shown in its text* is the one judgement here, and it is asked only
 * where it can be answered: a page or a task whose own text never mentions the
 * file's address. An image pasted into a page and later cut out of it is still
 * attached, and still listed under the page's Files — this is where it shows.
 */
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { attachmentSubject, matchesTerms, parseTerms, pathOf, type Attachment } from '@kolibri/shared';
import { Header, Trail } from '../../../kernel/design-system/chrome';
import { useT, currentLocale, type TranslationKey } from '../../../kernel/i18n/i18n';
import { relativeTime } from '../../../kernel/design-system/format';
import { byId, list, useQuery } from '../../../kernel/sync/store';
import { fileSrc } from '../../../kernel/sync/server';
import { useMemberMap, useSession } from '../../../kernel/identity/session';
import { Input } from '../../../kernel/design-system/ui/field';
import { Empty } from '../../../kernel/design-system/ui/empty';
import { Icon } from '../../../kernel/design-system/ui/icon';
import { Segmented, SegmentedItem } from '../../../kernel/design-system/ui/segmented';
import { useMinute } from '../../../kernel/design-system/minute';
import { pageBody } from '../../../kernel/design-system/ui/page';

type Kind = 'all' | 'image' | 'pdf' | 'other';
const KINDS: { kind: Kind; label: TranslationKey }[] = [
  { kind: 'all', label: 'files.kindAll' },
  { kind: 'image', label: 'files.kindImage' },
  { kind: 'pdf', label: 'files.kindPdf' },
  { kind: 'other', label: 'files.kindOther' },
];
const kindOf = (file: Attachment): Kind =>
  file.mime?.startsWith('image/') ? 'image' : file.mime === 'application/pdf' || /\.pdf$/i.test(file.name) ? 'pdf' : 'other';

/** Where a file hangs, as a link a person can follow — or as words where the thing has no screen of its own. */
interface Place { label: string; where: string; to: string | null; text: string | null }

function placeOf(file: Attachment, untitled: string): Place | null {
  const subject = attachmentSubject(file);
  if (!subject) return null;
  const pageLookup = (id: string) => byId('page', id);
  switch (subject.kind) {
    case 'page': {
      const page = byId('page', subject.id);
      return page ? { label: page.title || untitled, where: pathOf(page.id, pageLookup, untitled), to: `/pages/${page.id}`, text: page.content ?? '' } : null;
    }
    case 'task': {
      const task = byId('task', subject.id);
      return task ? { label: `${task.identifier} ${task.title}`, where: byId('project', task.project_id)?.name ?? '', to: `/t/${task.id}`, text: task.description ?? '' } : null;
    }
    case 'comment': {
      const comment = byId('comment', subject.id);
      const task = comment?.task_id ? byId('task', comment.task_id) : undefined;
      const page = comment?.page_id ? byId('page', comment.page_id) : undefined;
      if (task) return { label: `${task.identifier} ${task.title}`, where: '', to: `/t/${task.id}`, text: comment?.body ?? '' };
      if (page) return { label: page.title || untitled, where: pathOf(page.id, pageLookup, untitled), to: `/pages/${page.id}`, text: comment?.body ?? '' };
      return null;
    }
    default: {
      const routes: Partial<Record<string, string>> = {
        project: 'projects', decision: 'decisions', cycle: 'cycles', module: 'modules',
        kpi: 'kpis', budget: 'budgets', product: 'products', incident: 'incidents',
      };
      const row = byId(subject.kind as never, subject.id) as Record<string, any> | undefined;
      if (!row) return null;
      const route = routes[subject.kind];
      return { label: String(row.title ?? row.name ?? row.summary ?? untitled), where: '', to: route ? `/${route}/${row.id}` : null, text: null };
    }
  }
}

const size = (bytes: number | null | undefined): string => {
  const value = Math.max(0, Number(bytes) || 0);
  const locale = currentLocale();
  return value < 1024 * 1024
    ? `${Math.max(1, Math.round(value / 1024)).toLocaleString(locale)} KB`
    : `${(value / 1024 / 1024).toLocaleString(locale, { maximumFractionDigits: 1 })} MB`;
};

export function PagesFiles() {
  useMinute(); // re-reads the ages below once a minute — `design-system/minute.ts`
  const t = useT();
  const { workspaceId } = useSession();
  const members = useMemberMap();
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<Kind>('all');
  const [unshown, setUnshown] = useState(false);

  const files = useQuery(
    () => list('attachment', (row) => row.workspace_id === workspaceId).sort((a, b) => b.created_at - a.created_at),
    [workspaceId],
  );
  const placed = useMemo(() => files.map((file) => {
    const place = placeOf(file, t('common.untitled'));
    // The address as a page or a task writes it: the stored url, or its path on this server.
    const shown = place?.text == null ? null : place.text.includes(file.url) || place.text.includes(encodeURI(file.url));
    return { file, place, shown };
  }), [files]);
  const shownRows = useMemo(() => {
    const terms = parseTerms(query);
    return placed.filter(({ file, place, shown }) =>
      (kind === 'all' || kindOf(file) === kind)
      && (!unshown || shown === false)
      && (!terms.length || matchesTerms(`${file.name} ${place?.label ?? ''} ${place?.where ?? ''}`, terms)));
  }, [placed, query, kind, unshown]);
  const total = files.reduce((sum, file) => sum + (Number(file.size) || 0), 0);
  const notShown = placed.filter((row) => row.shown === false).length;

  return (
    <>
      <Header title={t('files.title')} />
      <div className={pageBody}>
        <Trail parts={[{ to: '/pages', label: t('page.listTitle'), icon: <Icon name="page" size={13} /> }]} />
        <p className="text-muted text-body" style={{ marginTop: 0 }}>
          {t('files.intro', { count: files.length, size: size(total) })}
        </p>
        {!files.length ? (
          <Empty icon="attach" title={t('files.empty')} hint={t('files.emptyHint')} />
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2 mb-3">
              <Input
                style={{ maxWidth: 260 }}
                placeholder={t('files.filter')} aria-label={t('files.filter')}
                value={query} onChange={(event) => setQuery(event.target.value)}
              />
              <Segmented aria-label={t('files.kind')}>
                {KINDS.map((one) => (
                  <SegmentedItem key={one.kind} pressed={kind === one.kind} onClick={() => setKind(one.kind)}>{t(one.label)}</SegmentedItem>
                ))}
              </Segmented>
              <label className="flex items-center gap-1.5 text-label">
                <input type="checkbox" checked={unshown} onChange={(event) => setUnshown(event.target.checked)} />
                {t('files.notShown', { count: notShown })}
              </label>
            </div>
            {!shownRows.length && <p className="text-muted text-label">{t('page.filterNone')}</p>}
            {shownRows.map(({ file, place, shown }) => (
              <div key={file.id} className="files-row">
                {kindOf(file) === 'image'
                  ? <img className="files-thumb" src={fileSrc(file.thumb_url || file.url)} alt="" loading="lazy" />
                  : <span className="files-thumb files-icon">{kindOf(file) === 'pdf' ? 'PDF' : (file.name.split('.').pop() ?? '').slice(0, 4).toUpperCase() || '·'}</span>}
                <span className="min-w-0 flex-1">
                  <a className="block truncate" href={fileSrc(file.url)} target="_blank" rel="noreferrer">{file.name}</a>
                  <span className="block truncate text-label text-muted">
                    {place
                      ? <>{place.to ? <Link to={place.to}>{place.label}</Link> : place.label}{place.where ? ` · ${place.where}` : ''}</>
                      : t('files.nowhere')}
                    {shown === false && <span className="text-warn"> · {t('files.notInText')}</span>}
                  </span>
                </span>
                <span className="text-caption text-muted text-right hide-sm" style={{ whiteSpace: 'nowrap' }}>
                  {size(file.size)}<br />
                  {members.get(file.uploaded_by ?? '')?.name ?? ''}{members.get(file.uploaded_by ?? '') ? ' · ' : ''}{relativeTime(file.created_at)}
                </span>
              </div>
            ))}
          </>
        )}
      </div>
    </>
  );
}
