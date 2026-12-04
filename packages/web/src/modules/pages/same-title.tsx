/**
 * Another page has this title — said where the title is, as it is typed.
 *
 * Nothing forbids two pages one title, and nothing should: two projects may
 * each have their own "Notes". But a `[[link]]` names a title, and it reaches
 * the oldest page that has it (`pageResolver`), so the second one is a page no
 * link can reach — or, the other way round, the page that silently draws every
 * link away from the one meant. On the first real instance three empty pages,
 * made from links before the real ones existed, drew 43 links away from the
 * knowledge base, and only the tidying screen could have said so. Now the page
 * says it itself, with where the other one hangs.
 */
import { Link } from 'react-router-dom';
import { pageResolver, pathOf, sameTitle } from '@kolibri/shared';
import { Icon } from '../../kernel/design-system/ui/icon';
import { useT } from '../../kernel/i18n/i18n';
import { byId, list, useQuery } from '../../kernel/sync/store';

export function SameTitleNotice({ pageId, workspaceId, title }: { pageId: string; workspaceId: string; title: string }) {
  const t = useT();
  const found = useQuery(() => {
    if (!title.trim()) return null;
    const pages = list('page', (page) => page.workspace_id === workspaceId && !page.is_template);
    const others = sameTitle(pages, title, pageId);
    if (!others.length) return null;
    const self = byId('page', pageId);
    // The title as it is about to be: a rename has not reached the row yet.
    const linked = pageResolver(self ? [...others, { ...self, title }] : others)(title);
    return { others, reachesHere: linked?.id === pageId };
  }, [pageId, workspaceId, title]);
  if (!found) return null;

  return (
    <div className="flex items-start gap-2 text-label text-warn mb-2.5" role="status">
      <Icon name="alert" size={13} className="mt-0.5 flex-none" />
      <span className="min-w-0">
        {t(found.reachesHere ? 'page.sameTitleHere' : 'page.sameTitleElsewhere', { count: found.others.length })}{' '}
        {found.others.map((other, at) => (
          <span key={other.id}>
            {at > 0 && ', '}
            <Link to={`/pages/${other.id}`} className="underline">
              {pathOf(other.id, (id) => byId('page', id), t('common.untitled')) || t('page.bulkTopLevel')}
            </Link>
          </span>
        ))}
      </span>
    </div>
  );
}
