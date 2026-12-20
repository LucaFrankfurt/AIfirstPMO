/**
 * Giving lines of a page to somebody.
 *
 * Opened two ways, and they are the same question: from a selection ("these
 * lines — whose are they?") and from the chip already on a line ("this line —
 * whose is it now?"). The answer is a rewrite of the text through `assignLines`
 * and the page's `rewrite`, which is the CRDT edit a ticked checkbox makes: it
 * merges with whatever somebody else is typing, and it works on a train.
 *
 * The people offered are the workspace's members, the list a task's assignee
 * picker offers, with the reader first: "mine" is the most common answer to
 * "whose is this finding".
 */
import { useMemo, useState } from 'react';
import { assignedLines, assignLines, handleFor, matchesTerms, parseTerms } from '@kolibri/shared';
import { useMe, useMembers } from '../../kernel/identity/session';
import { useT } from '../../kernel/i18n/i18n';
import { Avatar } from '../../kernel/design-system/ui/avatar';
import { Icon } from '../../kernel/design-system/ui/icon';
import { Input } from '../../kernel/design-system/ui/field';
import { Popover, PopoverAnchor, PopoverContent } from '../../kernel/design-system/ui/popover';
import { useToast } from '../../kernel/design-system/ui/toast';

/** Which lines are being given away, and where on the page to ask. */
export interface OwnerRequest {
  lines: number[];
  /** In the page body's own coordinates, as the selection bubble is placed. */
  x: number;
  y: number;
}

export function LineOwnerPicker({ request, source, onWrite, onClose }: {
  request: OwnerRequest;
  /** The page's text as it is now — what the rewrite is made against. */
  source: string;
  onWrite: (next: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const toast = useToast();
  const me = useMe();
  const members = useMembers();
  const [query, setQuery] = useState('');

  const people = useMemo(
    () => [...members].sort((a, b) => Number(b.id === me) - Number(a.id === me)),
    [members, me],
  );
  /** Who has these lines now, and whether anybody does — handles nobody answers to included. */
  const holding = useMemo(() => {
    const ids = new Set<string>();
    let marked = false;
    for (const entry of assignedLines(source, members)) {
      if (!request.lines.includes(entry.line)) continue;
      marked = true;
      for (const id of entry.people) ids.add(id);
    }
    return { ids, marked };
  }, [source, members, request.lines]);

  const terms = useMemo(() => parseTerms(query), [query]);
  const shown = people.filter((person) => matchesTerms(`${person.name ?? ''} ${person.email ?? ''}`, terms));

  const give = (person: (typeof people)[number]) => {
    const handle = handleFor(person, members);
    // Somebody with neither a usable name nor an address: there is nothing to
    // write that would come back as them. Said, rather than written wrong.
    if (!handle) {
      toast(t('assign.noHandle', { name: person.name ?? person.email ?? '' }));
      return;
    }
    onWrite(assignLines(source, request.lines, handle));
    toast(t('assign.done', { count: request.lines.length, name: person.name ?? handle }));
    onClose();
  };
  const clear = () => {
    onWrite(assignLines(source, request.lines, null));
    toast(t('assign.cleared', { count: request.lines.length }));
    onClose();
  };

  return (
    <Popover open onOpenChange={(open) => { if (!open) onClose(); }}>
      <PopoverAnchor asChild>
        <span className="line-owner-anchor" style={{ insetInlineStart: request.x, top: request.y }} />
      </PopoverAnchor>
      <PopoverContent className="line-owner" side="top" align="center">
        <p className="line-owner-title">{t('assign.title', { count: request.lines.length })}</p>
        <Input
          autoFocus inputSize="sm" value={query} placeholder={t('assign.search')} aria-label={t('assign.search')}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && shown[0]) {
              event.preventDefault();
              give(shown[0]);
            }
          }}
        />
        <div className="line-owner-list" role="listbox" aria-label={t('assign.title', { count: request.lines.length })}>
          {shown.map((person) => (
            <button
              key={person.id} type="button" role="option" aria-selected={holding.ids.has(person.id)}
              className={holding.ids.has(person.id) ? 'active' : ''}
              onClick={() => give(person)}
            >
              <Avatar user={person} size={20} />
              <span className="flex-1 min-w-0 truncate">{person.name ?? person.email}</span>
              {person.id === me && <span className="text-muted">{t('assign.me')}</span>}
              {holding.ids.has(person.id) && <Icon name="check" size={13} />}
            </button>
          ))}
          {!shown.length && <p className="line-owner-empty">{t('assign.nobody')}</p>}
        </div>
        {holding.marked && (
          <button type="button" className="line-owner-clear" onClick={clear}>
            <Icon name="close" size={13} /> {t('assign.remove')}
          </button>
        )}
      </PopoverContent>
    </Popover>
  );
}
