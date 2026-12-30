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
import { Link, useNavigate } from 'react-router-dom';
import { isSuperseded, matchesTerms, parseTerms, type Page } from '@kolibri/shared';
import { Header, Trail } from '../../../kernel/design-system/chrome';
import { useT } from '../../../kernel/i18n/i18n';
import { cn } from '../../../kernel/design-system/cn';
import { relativeTime } from '../../../kernel/design-system/format';
import { api } from '../../../kernel/sync/api';
import { createPage } from '../../../kernel/sync/mutations';
import { list, useQuery } from '../../../kernel/sync/store';
import { pull } from '../../../kernel/sync/sync';
import { useCanWrite, useMe, useSession } from '../../../kernel/identity/session';
import { Button } from '../../../kernel/design-system/ui/button';
import { Input } from '../../../kernel/design-system/ui/field';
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
  const coverage = useKnowledgeCoverage(workspaceId);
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
      .sort((a, b) => (a.title || '').localeCompare(b.title || ''));
  }, [wiki, query]);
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
        {!marked ? (
          <Empty
            icon="globe" title={t('page.knowledgeEmpty')} hint={t('page.knowledgeEmptyHint')}
            action={canWrite ? <Button variant="primary" onClick={write}>{t('page.knowledgeNew')}</Button> : undefined}
          />
        ) : (
          <>
            <Input
              className="mb-3" style={{ maxWidth: 280 }}
              placeholder={t('page.filterTree')} aria-label={t('page.filterTree')}
              value={query} onChange={(event) => setQuery(event.target.value)}
            />
            {coverage && (
              <p className="text-label text-muted" style={{ marginTop: 0 }}>
                {t('page.knowledgeCoverage', { answers: coverage.answers, days: coverage.days, never: articles.filter((page) => !coverage.sources[page.id]).length })}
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
                    <span className="flex-1 min-w-0 truncate" style={replaced ? { textDecoration: 'line-through' } : undefined}>
                      {page.title || t('common.untitled')}
                    </span>
                    {replaced && <span className="sr-only">{t('page.replacedMark')}</span>}
                    {trail.length > 0 && (
                      <span className="tidy-where hide-sm">{trail.map((parent) => parent.title || t('common.untitled')).join(' › ')}</span>
                    )}
                    {coverage && (
                      <span className={`text-caption ${coverage.sources[page.id] ? 'text-muted' : 'text-warn'}`} title={t('library.assistant', { days: coverage.days })}>
                        {coverage.sources[page.id] ? `${coverage.sources[page.id]}×` : '0×'}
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
