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
import {
  addOwner, assignedLines, assignLines, handleFor, matchesTerms, ownableLines, parseTerms, removeOwner,
} from '@kolibri/shared';
import { useProjectPeople } from '../../kernel/identity/project-people';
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
  /**
   * In the page body's own coordinates: the middle of what was picked, and its
   * bottom edge. The list hangs below the lines rather than over them, so the
   * chips it adds appear in view while people are ticked on.
   */
  x: number;
  y: number;
}

export function LineOwnerPicker({ request, source, projectId, onWrite, onClose }: {
  request: OwnerRequest;
  /** Where the page is: in a private project, only its people can hold a line of it. */
  projectId: string | null | undefined;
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

  const { people: here } = useProjectPeople(projectId);
  /**
   * How many of the lines each person holds, and whether anybody holds any —
   * handles nobody answers to included, since "remove all" takes those too.
   * Counted over the lines that can be owned, so a selection that ran over a
   * blank line still reads as "all of them" once everybody has the rest.
   */
  const lines = useMemo(() => ownableLines(source, request.lines), [source, request.lines]);
  const holding = useMemo(() => {
    const count = new Map<string, number>();
    let marked = false;
    for (const entry of assignedLines(source, members)) {
      if (!lines.includes(entry.line)) continue;
      if (entry.handles.length) marked = true;
      for (const id of entry.people) count.set(id, (count.get(id) ?? 0) + 1);
    }
    return { count, marked };
  }, [source, members, lines]);
  // Whoever holds one of these lines and has left the project since stays in the list, to be taken off.
  const people = useMemo(
    () => members.filter((one) => here.includes(one) || holding.count.has(one.id)).sort((a, b) => Number(b.id === me) - Number(a.id === me)),
    [members, here, holding, me],
  );

  const terms = useMemo(() => parseTerms(query), [query]);
  const shown = people.filter((person) => matchesTerms(`${person.name ?? ''} ${person.email ?? ''}`, terms));

  /**
   * On, or off — and the picker stays open, because a finding two people fix
   * is two presses, not two trips through a selection.
   *
   * Somebody holding every one of the lines loses them all; anybody else gets
   * the ones they are missing. Nobody else on a line is touched either way.
   */
  const toggle = (person: (typeof people)[number]) => {
    if (lines.length && (holding.count.get(person.id) ?? 0) === lines.length) {
      onWrite(removeOwner(source, lines, person.id, members));
    } else {
      const handle = handleFor(person, members);
      // Somebody with neither a usable name nor an address: there is nothing to
      // write that would come back as them. Said, rather than written wrong.
      if (!handle) {
        toast(t('assign.noHandle', { name: person.name ?? person.email ?? '' }));
        return;
      }
      onWrite(addOwner(source, lines, handle, members));
    }
    setQuery('');
  };
  const clear = () => {
    onWrite(assignLines(source, lines, null));
    toast(t('assign.cleared', { count: lines.length }));
    onClose();
  };

  return (
    <Popover open onOpenChange={(open) => { if (!open) onClose(); }}>
      <PopoverAnchor asChild>
        <span className="line-owner-anchor" style={{ insetInlineStart: request.x, top: request.y }} />
      </PopoverAnchor>
      <PopoverContent className="line-owner" side="bottom" align="center">
        <p className="line-owner-title">{t('assign.title', { count: request.lines.length })}</p>
        <Input
          autoFocus inputSize="sm" value={query} placeholder={t('assign.search')} aria-label={t('assign.search')}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && shown[0]) {
              event.preventDefault();
              toggle(shown[0]);
            }
          }}
        />
        <div
          className="line-owner-list" role="listbox" aria-multiselectable="true"
          aria-label={t('assign.title', { count: request.lines.length })}
        >
          {shown.map((person) => {
            const held = holding.count.get(person.id) ?? 0;
            const all = lines.length > 0 && held === lines.length;
            return (
              <button
                key={person.id} type="button" role="option" aria-selected={all}
                className={all ? 'active' : ''}
                onClick={() => toggle(person)}
              >
                <Avatar user={person} size={20} />
                {/* The address under the name: a display name is whatever its
                    owner typed — "elvirsin", "Worker" — and the address is
                    what says who that is. */}
                <span className="line-owner-who">
                  <span className="truncate">{person.name || person.email}{person.id === me && <span className="text-muted"> · {t('assign.me')}</span>}</span>
                  {person.email && person.name && <span className="line-owner-email">{person.email}</span>}
                </span>
                {all ? <Icon name="check" size={13} /> : held > 0 ? <Icon name="minus" size={13} /> : null}
              </button>
            );
          })}
          {!shown.length && <p className="line-owner-empty">{t('assign.nobody')}</p>}
        </div>
        <div className="line-owner-foot">
          {holding.marked && (
            <button type="button" className="line-owner-clear" onClick={clear}>
              <Icon name="close" size={13} /> {t('assign.remove')}
            </button>
          )}
          <button type="button" className="line-owner-done" onClick={onClose}>{t('action.done')}</button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
