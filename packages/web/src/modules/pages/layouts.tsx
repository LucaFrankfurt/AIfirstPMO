/**
 * How a page shows what is under it: as chapters of itself, or as the
 * landing page of a space.
 *
 * Chapters exist because of a split made for a model. A knowledge base's long
 * pages were cut into "Customers", "Customers: Customer profile and
 * appointments", "Customers: Reminders, blocking and deleting" so that a
 * support model reads three small pages instead of one long one — and the wiki
 * then showed them as three loose siblings, twenty-nine such titles on the
 * first real instance. A page marked `chapters` reads its sub-pages after its
 * own text, one after another with a list of them at the top, and the tree
 * shows them as a count. Each stays a page: linked on its own, edited on its
 * own, and read on its own by the model, which is where the split pays.
 *
 * A space is a top of the wiki — "Knowledge base", "Internal" — with a landing
 * page drawn from what is under it: its sections with how much each holds,
 * what changed lately, and what needs looking after. Forty-six pages sat at the
 * top level of the first real instance; a handful of spaces is a map of it.
 */
import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { comparePages, isPageLayout, type Page, type PageLayout } from '@kolibri/shared';
import { useT } from '../../kernel/i18n/i18n';
import { update } from '../../kernel/sync/mutations';
import { useCanWrite } from '../../kernel/identity/session';
import { useConfirm } from '../../kernel/design-system/ui/sheet';
import { Button } from '../../kernel/design-system/ui/button';
import { isPublicKnowledge } from './public-knowledge';
import { byId, list, useQuery } from '../../kernel/sync/store';
import { Icon } from '../../kernel/design-system/ui/icon';
import { SectionHeading } from '../../kernel/design-system/ui/section';
import { relativeTime } from '../../kernel/design-system/format';
import { useMinute } from '../../kernel/design-system/minute';
import type { MenuItem } from '../../kernel/design-system/ui/menu-button';
import { Markdown } from './Markdown';
import { HtmlView } from './Html';
import { descendantsOf } from './page-tree';
import { tidyPages } from './tidy';

/** The page's layout, read defensively: rows synced before the field have none, and an unknown word is none. */
export const layoutOf = (page: Pick<Page, 'layout'> | undefined): PageLayout | null =>
  isPageLayout(page?.layout) ? page!.layout! : null;

/** Whether a page is read as a chapter of the page above it. */
export const isChapter = (page: Pick<Page, 'parent_id'>): boolean =>
  !!page.parent_id && layoutOf(byId('page', page.parent_id)) === 'chapters';

function layoutItem(page: Page, layout: PageLayout, label: string, icon: string): MenuItem {
  const on = layoutOf(page) === layout;
  return {
    id: `layout-${layout}`,
    label,
    icon: <Icon name={icon} size={14} />,
    hint: on ? '✓' : undefined,
    onSelect: () => update('page', page.id, { layout: on ? null : layout }),
  };
}

export const chaptersItem = (page: Page, t: ReturnType<typeof useT>): MenuItem =>
  layoutItem(page, 'chapters', t('page.layoutChapters'), 'list');
export const spaceItem = (page: Page, t: ReturnType<typeof useT>): MenuItem =>
  layoutItem(page, 'space', t('page.layoutSpace'), 'folder');

/** The sub-pages of a `chapters` page, read after its text, with a list of them first. */
export function ChapterFlow({ chapters }: { chapters: Page[] }) {
  const t = useT();
  if (!chapters.length) return null;
  return (
    <section className="mt-7">
      <nav className="chapter-nav" aria-label={t('page.chapters')}>
        <span className="text-label text-muted">{t('page.chapters')}</span>
        <ol>
          {chapters.map((chapter, at) => (
            <li key={chapter.id}><a href={`#chapter-${chapter.id}`}>{at + 1}. {chapter.title || t('common.untitled')}</a></li>
          ))}
        </ol>
      </nav>
      {chapters.map((chapter, at) => (
        <article key={chapter.id} id={`chapter-${chapter.id}`} className="chapter">
          <h2 className="chapter-title">
            <span className="text-muted">{at + 1}.</span> {chapter.title || t('common.untitled')}
            {/* Edited where it lives: a chapter is still a page of its own. */}
            <Link to={`/pages/${chapter.id}`} className="chapter-open" aria-label={t('page.chapterOpen', { title: chapter.title || t('common.untitled') })}>
              <Icon name="pencil" size={13} />
            </Link>
          </h2>
          {!chapter.content?.trim()
            ? <p className="text-muted text-label">{t('page.chapterEmpty')}</p>
            : chapter.format === 'html' ? <HtmlView source={chapter.content} asPage /> : <Markdown source={chapter.content} asPage />}
        </article>
      ))}
    </section>
  );
}

/** On a chapter, the way back to the page it is read in. */
export function ChapterOfNotice({ page }: { page: Page }) {
  const t = useT();
  const parent = page.parent_id ? byId('page', page.parent_id) : undefined;
  if (!parent || layoutOf(parent) !== 'chapters') return null;
  return (
    <p className="text-label text-muted mb-2.5">
      <Icon name="list" size={12} /> {t('page.chapterOf')}{' '}
      <Link to={`/pages/${parent.id}#chapter-${page.id}`} className="underline">{parent.title || t('common.untitled')}</Link>
    </p>
  );
}

/** A space's landing page: its sections, what changed in it lately, and what needs looking after. */
export function SpaceOverview({ page }: { page: Page }) {
  useMinute(); // re-reads the ages below once a minute — `design-system/minute.ts`
  const t = useT();
  const canWrite = useCanWrite();
  const { confirm, dialog } = useConfirm();
  const wiki = useQuery(
    () => list('page', (one) => one.workspace_id === page.workspace_id && !one.archived && !one.is_template) as Page[],
    [page.workspace_id],
  );
  const view = useMemo(() => {
    const sections = wiki.filter((one) => one.parent_id === page.id).sort(comparePages);
    const inside = descendantsOf(wiki, page.id);
    const recent = [...inside].sort((a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0)).slice(0, 6);
    const findings = tidyPages(inside, { all: wiki });
    return {
      sections: sections.map((section) => ({ section, count: descendantsOf(wiki, section.id).length })),
      recent,
      care: inside.filter((one) => (findings.byPage.get(one.id) ?? []).length > 0).length,
      total: inside.length,
      // A private page is never read by a support model, so it is not offered to be marked.
      unmarked: inside.filter((one) => one.access !== 'private' && !isPublicKnowledge(one)),
      marked: inside.filter((one) => isPublicKnowledge(one)).length,
    };
  }, [wiki, page.id]);

  return (
    <section className="mt-7">
      <div className="flex items-baseline gap-2 mb-2">
        <SectionHeading tight>{t('page.spaceSections')}</SectionHeading>
        <span className="text-label text-muted">{t('page.spaceTotal', { count: view.total })}</span>
        <span className="flex-1 min-w-0" />
        {view.care > 0 && <Link to="/pages/tidy" className="text-label text-warn">{t('page.spaceCare', { count: view.care })}</Link>}
      </div>
      {/* Marked page by page, as always — here at once, and only when asked:
          a space does not make what is in it public by being one. A planning
          page with proposed prices, read to a visitor as the prices, is why
          the mark is on the page. */}
      {(view.marked > 0 || view.unmarked.length > 0) && (
        <p className="flex flex-wrap items-center gap-2 text-label text-muted" style={{ marginTop: 0 }}>
          <span>{t('page.spaceKnowledge', { marked: view.marked, total: view.marked + view.unmarked.length })}</span>
          {canWrite && view.unmarked.length > 0 && (
            <Button
              variant="ghost" size="sm"
              onClick={async () => {
                const names = view.unmarked.slice(0, 8).map((one) => `„${one.title || t('common.untitled')}“`).join(', ');
                if (!(await confirm(t('page.spaceMarkConfirm', { count: view.unmarked.length, names }), t('page.spaceMark', { count: view.unmarked.length })))) return;
                for (const one of view.unmarked) update('page', one.id, { public_knowledge: 1 });
              }}
            >
              <Icon name="globe" size={13} /> {t('page.spaceMark', { count: view.unmarked.length })}
            </Button>
          )}
        </p>
      )}
      {dialog}
      <div className="space-grid">
        {view.sections.map(({ section, count }) => (
          <Link key={section.id} to={`/pages/${section.id}`} className="space-card">
            <span className="space-card-title">{section.icon ?? '📄'} {section.title || t('common.untitled')}</span>
            <span className="text-label text-muted">
              {layoutOf(section) === 'chapters' ? t('page.chapterCount', { count }) : t('page.spacePages', { count })}
            </span>
          </Link>
        ))}
      </div>
      {view.recent.length > 0 && (
        <>
          <SectionHeading tight>{t('page.spaceRecent')}</SectionHeading>
          {view.recent.map((one) => (
            <Link key={one.id} to={`/pages/${one.id}`} className="task-row" style={{ width: '100%' }}>
              <span>{one.icon ?? '📄'}</span>
              <span className="flex-1 min-w-0 truncate">{one.title || t('common.untitled')}</span>
              <span className="text-caption text-muted">{relativeTime(one.updated_at)}</span>
            </Link>
          ))}
        </>
      )}
    </section>
  );
}
