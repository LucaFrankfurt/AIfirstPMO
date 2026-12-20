/**
 * The lines of pages that are yours: `{@you}` at the end of a finding.
 *
 * Read out of the pages this device already holds, the way every other list
 * in the app is — so it is there on a train, and a page this person may not
 * open is not in it, because such a page never reached this device. Nothing
 * is stored about it anywhere else: the page's text is the whole record.
 *
 * A checklist line that is ticked is finished and leaves the list; it is
 * counted beside the heading, so ticking one off reads as progress rather
 * than as the line vanishing. Any other line stays until its marker goes —
 * there is no state on a line of prose but who holds it.
 */
import { useNavigate } from 'react-router-dom';
import { assignedLines, type AssignedLine, type Page } from '@kolibri/shared';
import { list, useQuery } from '../../kernel/sync/store';
import { useMe, useMembers, useSession } from '../../kernel/identity/session';
import { useT } from '../../kernel/i18n/i18n';
import { Icon } from '../../kernel/design-system/ui/icon';

export interface MyLine extends AssignedLine {
  page: Page;
}

/** Every line that names the reader, on every markdown page of this workspace. */
export function useMyPageLines(): { open: MyLine[]; done: number } {
  const me = useMe();
  const members = useMembers();
  const { workspaceId } = useSession();
  return useQuery(() => {
    const mine = (list('page', (page) => page.workspace_id === workspaceId
      && !page.archived && !page.is_template
      // Coalesced, as everywhere: a page synced before the column existed is markdown.
      && (page.format ?? 'markdown') === 'markdown'
      && String(page.content ?? '').includes('{@')) as Page[])
      .flatMap((page) => assignedLines(page.content ?? '', members)
        .filter((line) => line.people.includes(me))
        .map((line) => ({ ...line, page })));
    return { open: mine.filter((line) => line.done !== true), done: mine.filter((line) => line.done === true).length };
  }, [workspaceId, me, members]);
}

export function MyPageLines({ lines }: { lines: { open: MyLine[]; done: number } }) {
  const t = useT();
  const navigate = useNavigate();
  if (!lines.open.length && !lines.done) return null;
  return (
    <section className="mt-[26px]">
      <h2 className="text-title mb-1.5">
        {t('myWork.pageLines')}
        {lines.done > 0 && <span className="text-label text-muted"> · {t('myWork.pageLinesDone', { count: lines.done })}</span>}
      </h2>
      {lines.open.map((line) => (
        <button
          key={`${line.page.id}:${line.line}`} type="button" className="task-row text-left" style={{ width: '100%' }}
          onClick={() => navigate(`/pages/${line.page.id}#L${line.line}`)}
        >
          {/* The page's mark, not a tick: everything listed here is still open,
              and a check in front of it read as the opposite. */}
          <Icon name="page" size={14} />
          <span className="flex-1 min-w-0 truncate">{line.text}</span>
          <span className="text-label text-muted truncate" style={{ maxWidth: '40%' }}>
            {line.page.icon ?? '📄'} {line.page.title}
          </span>
        </button>
      ))}
    </section>
  );
}
