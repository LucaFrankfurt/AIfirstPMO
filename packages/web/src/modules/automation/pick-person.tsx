/**
 * One person out of the team, from the keyboard: type a few letters, Enter.
 *
 * The list stands open under the box rather than in a menu. A button is
 * pressed on ten tasks in a row, and a select asked for four keys each time —
 * open it, find the name, close it, submit — where this asks for one name and
 * one Enter.
 */
import { useMemo, useState } from 'react';
import { matchesTerms, parseTerms } from '@kolibri/shared';
import { useProjectPeople } from '../../kernel/identity/project-people';
import { useMe } from '../../kernel/identity/session';
import { useT } from '../../kernel/i18n/i18n';
import { cn } from '../../kernel/design-system/cn';
import { Avatar } from '../../kernel/design-system/ui/avatar';
import { Input } from '../../kernel/design-system/ui/field';
import { Icon } from '../../kernel/design-system/ui/icon';
import type { Typed } from './meant';

/** One row of the list, and what is around all of them, in pixels: `h-9` and `p-1` with the line above. */
const ROW = 36;
const AROUND = 9;
/** `max-h-52`. */
const MOST = 208;

export function PickPerson({ id, label, first, projects, value, onChange, onTyped, onEnter }: {
  id: string; label: string; first: boolean; value: string; onChange: (id: string) => void;
  /** The projects of the tasks it is pressed on: whoever is named has to be able to open them. */
  projects: string[];
  /** Said as somebody types, because a name typed and not taken is an answer too, to whoever submits. */
  onTyped: (typed: Typed) => void;
  /** Enter on a name: chosen, and on to whatever comes next. */
  onEnter: (id: string) => void;
}) {
  const t = useT();
  const me = useMe();
  const { people: members, invite } = useProjectPeople(projects);
  const [query, setQuery] = useState('');
  // Oneself first: "who takes it" is answered with "I do" more often than with any other name.
  const found = (text: string) => {
    const terms = parseTerms(text);
    return [...members].sort((a, b) => Number(b.id === me) - Number(a.id === me)).filter((member) => !terms.length || matchesTerms(member.name, terms));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const people = useMemo(() => found(query), [members, me, query]);
  const [at, setAt] = useState(-1);
  const active = query.trim() && at < 0 ? 0 : at;
  const move = (by: number) => setAt((now) => Math.max(0, Math.min(people.length - 1, (now < 0 && by > 0 ? -1 : now) + by)));
  return (
    <div className="rounded border border-line-strong bg-raised">
      <Input
        id={id} autoFocus={first} role="combobox" autoComplete="off" className="border-transparent"
        aria-expanded="true" aria-controls={`${id}-list`} aria-activedescendant={people[active] ? `${id}-${people[active].id}` : undefined}
        placeholder={t('rule.press.find')} value={query}
        onChange={(event) => {
          const text = event.target.value;
          setQuery(text);
          setAt(-1);
          onTyped({ text, ids: found(text).map((member) => member.id) });
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') { event.preventDefault(); move(1); }
          if (event.key === 'ArrowUp') { event.preventDefault(); move(-1); }
          if (event.key === 'Enter' && people[active]) { event.preventDefault(); onEnter(people[active].id); }
        }}
      />
      {/* As high as it opened, however few are left: the sheet is centred, and a list that shrank moved the box out from under the typing. */}
      <div
        id={`${id}-list`} role="listbox" aria-label={label} className="max-h-52 overflow-auto border-t border-line p-1"
        style={{ minHeight: Math.min(MOST, members.length * ROW + AROUND) }}
      >
        {people.map((member, index) => (
          // Out of the tab order: the box above is where the keyboard is, and it says which one is meant.
          <button
            type="button" tabIndex={-1} key={member.id} id={`${id}-${member.id}`} role="option" aria-selected={member.id === value}
            className={cn('flex h-9 w-full cursor-pointer items-center gap-2 rounded-sm px-2 text-start text-body', index === active && 'bg-hover', member.id === value && 'bg-accent-soft font-medium')}
            onMouseEnter={() => setAt(index)} onClick={() => onChange(member.id === value ? '' : member.id)}
          >
            <Avatar user={member} size={18} />
            <span className="min-w-0 flex-1 truncate">{member.name}{member.id === me ? ` (${t('rule.press.you')})` : ''}</span>
            {member.id === value && <Icon name="check" size={14} />}
          </button>
        ))}
        {!people.length && <div className="px-2 py-2 text-label text-muted">{t('common.nothingHere')}</div>}
      </div>
      {/* After the list and not in it: it is no answer to the question. */}
      {invite.map((row) => (
        <button
          type="button" key={row.id} onClick={row.onSelect}
          className="flex h-9 w-full cursor-pointer items-center gap-2 border-t border-line px-3 text-start text-body text-soft hover:bg-hover"
        >
          {row.icon} {row.label}
        </button>
      ))}
    </div>
  );
}
