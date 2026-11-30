/**
 * The mark a page carries when it is written for people outside the workspace.
 *
 * Shown where the page is read, in the tree, and above the editor, because the
 * person the mark is for is the next one to type into the page: a sentence
 * written for colleagues on a page a support assistant reads is a sentence a
 * visitor is told. Which widgets read it is said beside it, read from the
 * widgets this person can see.
 */
import { useState } from 'react';
import type { Page } from '@kolibri/shared';
import { Icon } from '../../kernel/design-system/ui/icon';
import { Chip } from '../../kernel/design-system/ui/chip';
import { Input, Label } from '../../kernel/design-system/ui/field';
import { Popover, PopoverContent, PopoverTrigger } from '../../kernel/design-system/ui/popover';
import { useT } from '../../kernel/i18n/i18n';
import { update } from '../../kernel/sync/mutations';
import { list, useQuery } from '../../kernel/sync/store';

type Marked = Pick<Page, 'id' | 'public_knowledge'> & Partial<Pick<Page, 'public_url'>>;

/** Read defensively: a page synced before the column existed has none. */
export const isPublicKnowledge = (page: Partial<Marked>): boolean => Number(page.public_knowledge) === 1;

/**
 * The widgets whose assistant reads this page, by name: the ones that name it,
 * and the ones that name a page above it and read the pages under theirs.
 * Without the second, a page reached through a knowledge base's top page said
 * no widget read it — the one thing the chip is there to say.
 */
function useReaders(pageId: string): string[] {
  return useQuery(() => {
    const parents = new Map(list('page').map((page) => [page.id, page.parent_id ?? null]));
    const above = new Set<string>();
    for (let at = parents.get(pageId) ?? null; at && !above.has(at); at = parents.get(at) ?? null) above.add(at);
    return list('widget', (widget) => Array.isArray(widget.knowledge) && (widget.knowledge.includes(pageId)
      // Read defensively: a widget synced before the column existed has none.
      || (Number(widget.knowledge_subpages ?? 0) === 1 && widget.knowledge.some((id) => above.has(id)))))
      .map((widget) => widget.name);
  }, [pageId]);
}

/** An address a visitor's browser may be sent to: `https:` or `http:`, whole. The server keeps the same rule. */
const isWebAddress = (value: string): boolean => {
  try {
    return ['https:', 'http:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
};

/**
 * Beside the status and the labels, where the things somebody sets already
 * live — and, pressed, where the page's public address is set: where a visitor
 * can read it themselves, which is what a support answer's source links to.
 */
export function PublicKnowledgeChip({ page }: { page: Marked }) {
  const t = useT();
  const readers = useReaders(page.id);
  const [address, setAddress] = useState(page.public_url ?? '');
  if (!isPublicKnowledge(page)) return null;
  const typed = address.trim();
  const valid = !typed || isWebAddress(typed);
  const save = () => {
    if (valid && (typed || null) !== (page.public_url ?? null)) update('page', page.id, { public_url: typed || null });
  };
  return (
    <Popover onOpenChange={(open) => { if (open) setAddress(page.public_url ?? ''); else save(); }}>
      <PopoverTrigger asChild>
        <button type="button" className="rounded-full" title={t('page.publicKnowledgeHint')}>
          <Chip>
            <Icon name="globe" size={12} />
            {t('page.publicKnowledge')}
            {page.public_url && <Icon name="link" size={12} />}
            {readers.length > 0 && <span className="text-muted">· {readers.join(', ')}</span>}
          </Chip>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-3">
        <Label label={t('page.publicUrl')} hint={t('page.publicUrlHint')}>
          <Input
            type="url"
            value={address}
            placeholder="https://help.example.com/…"
            onChange={(event) => setAddress(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') save(); }}
          />
        </Label>
        {!valid && <p className="m-0 mt-1 text-label text-warn">{t('page.publicUrlInvalid')}</p>}
      </PopoverContent>
    </Popover>
  );
}

/** In a tree row: the globe alone, named for a screen reader. */
export function PublicKnowledgeMark({ page }: { page: Marked }) {
  const t = useT();
  if (!isPublicKnowledge(page)) return null;
  return (
    <span role="img" className="text-muted inline-flex" title={t('page.publicKnowledge')} aria-label={t('page.publicKnowledge')}>
      <Icon name="globe" size={12} />
    </span>
  );
}

/** Above the editor, while somebody is writing into it. */
export function PublicKnowledgeNotice({ page }: { page: Marked }) {
  const t = useT();
  if (!isPublicKnowledge(page)) return null;
  return (
    <p className="m-0 mb-2 flex items-center gap-1.5 text-label text-muted">
      <Icon name="globe" size={13} />
      {t('page.publicKnowledgeEditing')}
    </p>
  );
}
