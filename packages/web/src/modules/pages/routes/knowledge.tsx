/**
 * The public knowledge base: the pages written for people outside the
 * workspace, gathered on one screen.
 *
 * A view, not a place. The articles stay wherever they sit in the wiki — under
 * a product, beside the handbook — and a page joins or leaves this list by its
 * mark (`public_knowledge`), set from its own menu. So there is nothing here to
 * move or keep in step: it is the same rows, filtered, with the path to each
 * one beside it so a reader can see where an article lives.
 *
 * A replaced article is listed faint rather than left out: the support
 * assistant already skips it, and this is the screen where somebody notices
 * it is still marked and takes the mark off.
 */
import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { isSuperseded, matchesTerms, parseTerms, type Page, type Widget } from '@kolibri/shared';
import { Header, Trail } from '../../../kernel/design-system/chrome';
import { currentLocale, useT } from '../../../kernel/i18n/i18n';
import { cn } from '../../../kernel/design-system/cn';
import { relativeTime } from '../../../kernel/design-system/format';
import { api } from '../../../kernel/sync/api';
import { createPage } from '../../../kernel/sync/mutations';
import { byId, list, useQuery } from '../../../kernel/sync/store';
import { pull } from '../../../kernel/sync/sync';
import { useCanWrite, useMe, useSession } from '../../../kernel/identity/session';
import { Button } from '../../../kernel/design-system/ui/button';
import { Chip } from '../../../kernel/design-system/ui/chip';
import { Input, Select } from '../../../kernel/design-system/ui/field';
import { navItem } from '../../../kernel/design-system/ui/nav';
import { Empty } from '../../../kernel/design-system/ui/empty';
import { Icon } from '../../../kernel/design-system/ui/icon';
import { useAction } from '../../../kernel/design-system/ui/toast';
import { useMinute } from '../../../kernel/design-system/minute';
import { trailsOf } from '../page-tree';
import { isPublicKnowledge } from '../public-knowledge';
import { PageStatusChip, usePageStatuses } from '../status';
import { pageBody } from '../../../kernel/design-system/ui/page';
import { SectionHeading } from '../../../kernel/design-system/ui/section';
import { useKnowledgeCoverage, type Coverage } from '../coverage';
import { useWidgetKnowledge, type WidgetKnowledge } from '../widget-knowledge';
import { assistantOf, rulesOf } from '../widget-rules';

/** One widget that reads from here: how much, by which rules, and the way to the whole picture. */
function WidgetCard({ widget, reads }: { widget: Widget; reads: WidgetKnowledge }) {
  const t = useT();
  const locale = currentLocale();
  const unread = reads.pages.filter((page) => page.skipped).length;
  const off = assistantOf(widget) === 'off';
  const rules = rulesOf(widget, t, locale).filter((rule) => rule.id !== 'rule:kolibri' && !rule.faint)
    .map((rule) => (rule.note ? `${rule.label} (${rule.note})` : rule.label));
  return (
    <Link to={`/pages/knowledge/${widget.id}`} className="block rounded border border-line bg-raised px-3.5 py-3 text-label text-soft no-underline hover:border-line-strong hover:bg-hover">
      <span className="flex items-center gap-2">
        <strong className="min-w-0 flex-1 truncate text-body text-fg">{widget.name || t('widgets.unnamed')}</strong>
        <Chip tone={widget.enabled ? 'on' : 'default'}>{t(widget.enabled ? 'widgets.live' : 'widgets.paused')}</Chip>
        <Icon name="chevronRight" size={14} className="flex-none text-muted" />
      </span>
      <span className="block">
        {t(off ? 'page.widgetOff' : 'page.widgetPages', { count: reads.pages.length - unread })}
        {!off && unread > 0 && <span className="text-warn">{` · ${t('page.widgetUnread', { count: unread })}`}</span>}
      </span>
      <span className="block text-muted">{t('page.widgetRules', { rules: rules.join(', ') || t('page.widgetNoRules') })}</span>
    </Link>
  );
}

/**
 * How the conversations the assistant answered first came out, each of them in
 * one of the four — what each means is settled on the server (`outcomes` in
 * `modules/support/coverage.ts`). Nothing where there was none: four zeros say
 * that something is wrong, not that nobody asked.
 */
function Outcomes({ coverage: { days, outcomes } }: { coverage: Coverage }) {
  const t = useT();
  if (!outcomes?.conversations) return null;
  const { conversations, unrecorded } = outcomes;
  return (
    <div className="mb-4 text-label text-muted">
      <p className="m-0">{t('page.outcomes', { count: conversations, days })}</p>
      <ul className="m-0 flex list-none flex-wrap gap-x-5 p-0">
        {([
          ['page.outcomeSolved', outcomes.solved], ['page.outcomeHanded', outcomes.handed],
          ['page.outcomeGivenUp', outcomes.given_up], ['page.outcomeNoSignal', outcomes.no_signal],
        ] as const).map(([key, many]) => (
          <li key={key}>
            <span className="font-medium text-fg">{many}</span> {t(key, { share: Math.round((100 * many) / conversations) })}
          </li>
        ))}
      </ul>
      {unrecorded > 0 && <p className="m-0">{t('page.outcomeUnrecorded', { closed: unrecorded })}</p>}
    </div>
  );
}

export function PagesKnowledge() {
  useMinute(); // re-reads the ages below once a minute — `design-system/minute.ts`
  const t = useT();
  const navigate = useNavigate();
  const me = useMe();
  const { workspaceId } = useSession();
  const canWrite = useCanWrite();
  const statuses = usePageStatuses();
  const [query, setQuery] = useState('');
  // How often each article carried a support answer, and what visitors asked
  // that none of them answered — the two things this screen could not say.
  // Again with each new reading of the widgets, but for the first, which comes
  // at the same time: else one widget's count could stand above everybody's.
  const { read, failed, round } = useWidgetKnowledge(workspaceId);
  const coverage = useKnowledgeCoverage(workspaceId, Math.max(1, round));
  // The widget the list is narrowed to, or `none` for the pages no widget reads. In the address, so that it is there on the way back from a page.
  const [params, setParams] = useSearchParams();
  const widgets = useQuery(
    () => (read?.widgets ?? []).flatMap((reads) => {
      const widget = byId('widget', reads.widget_id);
      return widget ? [{ widget, reads }] : [];
    }),
    [read],
  );
  // An assistant that is off reads nothing, whatever it has been given.
  const readers = useMemo(() => {
    const by = new Map<string, Widget[]>();
    for (const { widget, reads } of widgets) {
      if (assistantOf(widget) === 'off') continue;
      for (const page of reads.pages) if (!page.skipped) by.set(page.id, [...(by.get(page.id) ?? []), widget]);
    }
    return by;
  }, [widgets]);
  const reading = widgets.filter(({ widget }) => assistantOf(widget) !== 'off');
  // One that is not to be chosen any more — switched off, deleted, another workspace's — narrows nothing.
  const wanted = params.get('widget') ?? '';
  const reader = reading.some(({ widget }) => widget.id === wanted) || (wanted === 'none' && reading.length > 0) ? wanted : '';
  /** Which widgets read it, in as few words as say it; every one of them is one word. */
  const readBy = (id: string): string => {
    const by = readers.get(id) ?? [];
    if (!by.length) return t('page.readNone');
    if (by.length > 1 && by.length === reading.length) return t('page.readAll');
    return by.map((widget) => widget.name || t('widgets.unnamed')).join(', ');
  };
  // Narrowed to one widget, the counts are that widget's too.
  const only = reading.find(({ widget }) => widget.id === reader);
  const chosen = only?.reads;
  // Nobody counts what is only suggested: a page without a number is not one without a use.
  const counts = !(only && assistantOf(only.widget) === 'suggest');
  const answers = chosen?.answers ?? coverage?.answers ?? 0;
  const usedOf = (id: string): number => (chosen ? chosen.pages.find((page) => page.id === id)?.used ?? 0 : coverage?.sources[id] ?? 0);
  const drafting = useAction();
  /** Which question an article is being written for: that row says so, for as long as it takes. */
  const [writing, setWriting] = useState<Coverage['unanswered'][number] | null>(null);

  // The whole wiki, for the paths: an article's parent need not be an article.
  const wiki = useQuery(
    () => list('page', (page) => page.workspace_id === workspaceId && !page.archived && !page.is_template) as Page[],
    [workspaceId],
  );
  const trails = useMemo(() => trailsOf(wiki), [wiki]);
  const articles = useMemo(() => {
    const terms = parseTerms(query);
    return wiki
      .filter((page) => isPublicKnowledge(page) && (!terms.length || matchesTerms(page.title || '', terms)))
      .filter((page) => !reader || (reader === 'none' ? !readers.has(page.id) : !!readers.get(page.id)?.some((widget) => widget.id === reader)))
      .sort((a, b) => (a.title || '').localeCompare(b.title || ''));
  }, [wiki, query, reader, readers]);
  const marked = useMemo(() => wiki.some(isPublicKnowledge), [wiki]);

  const write = () => navigate(`/pages/${createPage({ title: t('common.untitled'), public_knowledge: 1 }, me)}`);

  const draft = async (one: Coverage['unanswered'][number]) => {
    setWriting(one);
    await drafting.run(async () => {
      const { page } = await api.post<{ page: { id: string } }>(`/api/conversations/${one.conversation_id}/article`, { question: one.question });
      // Made on the server: the device has to have it before it can be opened.
      await pull();
      navigate(`/pages/${page.id}`);
    });
    setWriting(null);
  };

  return (
    <>
      <Header title={t('page.publicKnowledge')}>
        <Button variant="secondary" size="sm" onClick={() => navigate('/pages')}>
          <Icon name="page" size={14} /> <span className="hide-sm">{t('page.listTitle')}</span>
        </Button>
        {canWrite && (
          <Button variant="primary" size="sm" onClick={write}>
            <Icon name="plus" size={14} /> <span className="hide-sm">{t('page.knowledgeNew')}</span>
          </Button>
        )}
      </Header>
      <div className={pageBody}>
        <Trail parts={[{ to: '/pages', label: t('page.listTitle'), icon: <Icon name="page" size={13} /> }]} />
        <p className="text-muted text-body" style={{ marginTop: 0 }}>{t('page.knowledgeIntro')}</p>
        {coverage && <Outcomes coverage={coverage} />}
        {failed && <p className="text-label text-muted">{t('page.widgetsOffline')}</p>}
        {widgets.length > 0 && (
          <section className="mb-4">
            <SectionHeading tight>{t('page.widgets')}</SectionHeading>
            <p className="mt-0 mb-2 text-label text-muted">{t('page.widgetsHint')}</p>
            {reading.length > 0 && read && !read.model && <p className="mt-0 mb-2 text-label text-warn">{t('widgets.assistantNeeds')}</p>}
            <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))] gap-2.5">
              {widgets.map(({ widget, reads }) => <WidgetCard key={widget.id} widget={widget} reads={reads} />)}
            </div>
          </section>
        )}
        {!!read?.closed && <p className="mt-0 mb-4 text-label text-muted">{t('page.widgetsClosed', { count: read.closed })}</p>}
        {!marked ? (
          <Empty
            icon="globe" title={t('page.knowledgeEmpty')} hint={t('page.knowledgeEmptyHint')}
            action={canWrite ? <Button variant="primary" onClick={write}>{t('page.knowledgeNew')}</Button> : undefined}
          />
        ) : (
          <>
            <div className="mb-3 flex flex-wrap gap-2">
              <Input
                style={{ maxWidth: 280 }}
                placeholder={t('page.filterTree')} aria-label={t('page.filterTree')}
                value={query} onChange={(event) => setQuery(event.target.value)}
              />
              {reading.length > 0 && (
                <Select className="w-auto max-w-full" aria-label={t('page.readFilter')} value={reader} onChange={(event) => setParams(event.target.value ? { widget: event.target.value } : {}, { replace: true })}>
                  <option value="">{t('page.readAny')}</option>
                  {reading.map(({ widget }) => <option key={widget.id} value={widget.id}>{widget.name || t('widgets.unnamed')}</option>)}
                  <option value="none">{t('page.readNone')}</option>
                </Select>
              )}
            </div>
            {coverage && (
              <p className="text-label text-muted" style={{ marginTop: 0 }}>
                {!counts ? t('page.widgetDrafts') : t('page.knowledgeCoverage', { answers, days: coverage.days, never: articles.filter((page) => !usedOf(page.id)).length })}
                {counts && ` ${t('page.flowUsed', { days: coverage.days })}`}
              </p>
            )}
            {!articles.length && <p className="text-muted text-label">{t('page.filterNone')}</p>}
            {articles.map((page) => {
              const replaced = isSuperseded(page, statuses);
              const trail = trails.get(page.id) ?? [];
              return (
                <Link key={page.id} to={`/pages/${page.id}`} className="page-row" style={replaced ? { opacity: 0.55 } : undefined}>
                  <span className={cn(navItem(), 'page-row-main')}>
                    <span style={{ width: 16 }}>{page.icon ?? '📄'}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate" style={replaced ? { textDecoration: 'line-through' } : undefined}>
                        {page.title || t('common.untitled')}
                      </span>
                      {/* On a phone under the title: there is no column for it, and it is what the list is read for. */}
                      {reading.length > 0 && (
                        <span className={cn('only-sm w-full text-caption', readers.has(page.id) ? 'text-muted' : 'text-warn')}><span className="min-w-0 truncate">{readBy(page.id)}</span></span>
                      )}
                    </span>
                    {replaced && <span className="sr-only">{t('page.replacedMark')}</span>}
                    {trail.length > 0 && (
                      <span className={cn('tidy-where hide-sm', reading.length > 0 && 'knowledge-where')}>{trail.map((parent) => parent.title || t('common.untitled')).join(' › ')}</span>
                    )}
                    {reading.length > 0 && (
                      <span className={cn('hide-sm max-w-[30%] flex-none truncate text-caption', readers.has(page.id) ? 'text-muted' : 'text-warn')} title={`${t('page.readFilter')}: ${readBy(page.id)}`}>
                        {readBy(page.id)}
                      </span>
                    )}
                    {coverage && counts && (
                      // No warning in a zero: most pages of a wiki have not been asked for yet, and there is nothing to do about it.
                      <span className="text-caption text-muted" title={t('library.assistant', { days: coverage.days })}>
                        {`${usedOf(page.id)}×`}
                      </span>
                    )}
                    <PageStatusChip page={page} dot />
                    <span className="text-caption text-muted hide-sm">{t('page.updated', { time: relativeTime(page.updated_at) })}</span>
                  </span>
                </Link>
              );
            })}
          </>
        )}
        {coverage && coverage.unanswered.length > 0 && (
          <section className="mt-7">
            <SectionHeading tight>{t('page.knowledgeUnanswered')}</SectionHeading>
            <p className="text-label text-muted" style={{ marginTop: 0 }}>{t('page.knowledgeUnansweredHint')}</p>
            {coverage.unanswered.slice(0, 15).map((one) => (
              <div key={`${one.conversation_id}:${one.question}`} className="page-row">
                <Link to={`/support/${one.conversation_id}`} className={cn(navItem(), 'page-row-main')}>
                  <Icon name="chat" size={14} />
                  <span className="flex-1 min-w-0 truncate">{one.question}</span>
                  <span className="text-caption text-muted">{relativeTime(one.at)}</span>
                </Link>
                {canWrite && coverage.can_draft && (
                  <Button
                    variant="ghost" size="sm" disabled={drafting.busy}
                    title={t('page.draftArticleHint')} aria-label={t(writing === one ? 'page.draftingArticle' : 'page.draftArticle')}
                    onClick={() => void draft(one)}
                  >
                    <Icon name="sparkle" size={13} />
                    {writing === one ? t('page.draftingArticle') : <span className="hide-sm">{t('page.draftArticle')}</span>}
                  </Button>
                )}
              </div>
            ))}
          </section>
        )}
      </div>
    </>
  );
}
