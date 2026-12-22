/**
 * The two ways to start a conversation: a channel of your own, or a person.
 *
 * Asked for from the list and from the screen's header, and shown by the shell.
 * The list may be standing in a panel that closes the moment something else
 * takes the focus, and a dialog that belonged to it would close with it.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useNavigate } from 'react-router-dom';
import { directChannelId, normaliseChannelName } from '@kolibri/shared';
import { api } from '../../kernel/sync/api';
import { create } from '../../kernel/sync/mutations';
import { byId, list, useQuery } from '../../kernel/sync/store';
import { useT } from '../../kernel/i18n/i18n';
import { useMe, useMemberMap } from '../../kernel/identity/session';
import { cn } from '../../kernel/design-system/cn';
import { Avatar } from '../../kernel/design-system/ui/avatar';
import { Button } from '../../kernel/design-system/ui/button';
import { Input, checkRow, formField } from '../../kernel/design-system/ui/field';
import { Icon } from '../../kernel/design-system/ui/icon';
import { navItem } from '../../kernel/design-system/ui/nav';
import { Sheet } from '../../kernel/design-system/ui/sheet';
import { useToast } from '../../kernel/design-system/ui/toast';

type Asked = 'channel' | 'person' | null;

let asked: Asked = null;
const waiting = new Set<() => void>();
const ask = (what: Asked) => { asked = what; waiting.forEach((tell) => tell()); };
const listen = (tell: () => void) => { waiting.add(tell); return () => { waiting.delete(tell); }; };

export const startChannel = () => ask('channel');
export const findPerson = () => ask('person');

export function ChatSheets() {
  const me = useMe();
  const navigate = useNavigate();
  const open = useSyncExternalStore(listen, () => asked);
  const close = () => ask(null);
  if (open === 'channel') return <NewChannel me={me} onClose={close} onCreated={(id) => navigate(`/chat/${id}`)} />;
  if (open === 'person') return <FindPerson me={me} onClose={close} onPick={(them) => navigate(`/chat/${openDirect(me, them)}`)} />;
  return null;
}

/**
 * Open the direct conversation with somebody.
 *
 * The id is derived, so this is the same operation as finding it: if the row
 * is already there — because they wrote first, or because this device has done
 * this before — nothing is created.
 */
export function openDirect(me: string, them: string): string {
  const id = directChannelId(me, them);
  // No workspace, deliberately: the other person may not be in the one that is
  // open, and may be in none of the same ones. The server enforces this too —
  // it is here so the row this device shows before the round trip is the row
  // that comes back. See `crossWorkspace` in the entity registry.
  if (!byId('channel', id)) {
    create('channel', { id, kind: 'direct', is_private: 1, members: [me, them], workspace_id: null }, id);
  }
  return id;
}

/* ------------------------------------------------------------- new channel */

function NewChannel({ me, onClose, onCreated }: { me: string; onClose: () => void; onCreated: (id: string) => void }) {
  const t = useT();
  const toast = useToast();
  const colleagues = useMemberMap();
  const [name, setName] = useState('');
  const [topic, setTopic] = useState('');
  const [isPrivate, setPrivate] = useState(false);
  const [invited, setInvited] = useState<string[]>([]);
  const tidy = useMemo(() => normaliseChannelName(name), [name]);
  const taken = useQuery(
    () => list('channel', (channel) => channel.name === tidy && !channel.deleted_at)[0],
    [tidy],
  );

  const others = useMemo(
    () => [...colleagues.values()].filter((member) => member.id !== me),
    [colleagues, me],
  );

  return (
    <Sheet
      title={t('chat.newTitle')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button variant="primary"
            disabled={!tidy || !!taken}
            onClick={() => {
              const id = create('channel', {
                name: tidy,
                topic: topic.trim() || null,
                is_private: isPrivate ? 1 : 0,
                // Whoever opened it is in it; the server settles this too, and
                // sending it means the row this device draws before the round
                // trip is the row that comes back.
                ...(isPrivate ? { members: [me, ...invited] } : {}),
              });
              toast(t('chat.created', { name: `#${tidy}` }));
              onCreated(id);
              onClose();
            }}
          >
            {t('chat.create')}
          </Button>
        </>
      }
    >
        <div className={formField}>
          <label htmlFor="new-channel-name">{t('chat.name')}</label>
          <Input
            id="new-channel-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            autoFocus
            placeholder="design-review"
          />
        </div>
        {/* Shown before it is saved, because "#Design Review" quietly becoming
            "#design-review" afterwards is a surprise. */}
        {tidy && tidy !== name && <p className="text-muted text-label">{t('chat.willBeCalled', { name: `#${tidy}` })}</p>}
        {/* A collision with an archived channel used to read as a collision
            with nothing: the name is taken by a room that is not in the list
            and cannot be found from here. Saying which it is turns a dead end
            into a decision. */}
        {taken && (
          <p className="m-0 text-label" style={{ color: 'var(--warn)' }}>
            {taken.archived_at ? t('chat.nameTakenArchived') : t('chat.nameTaken')}
          </p>
        )}
        <div className={formField}>
          <label htmlFor="new-channel-topic">{t('chat.topic')}</label>
          <Input
            id="new-channel-topic"
            value={topic}
            onChange={(event) => setTopic(event.target.value)}
            placeholder={t('chat.topicHint')}
          />
        </div>
        <label className={checkRow}>
          <input type="checkbox" checked={isPrivate} onChange={(event) => setPrivate(event.target.checked)} />
          <span>
            <strong>{t('chat.private')}</strong>
            <span className="text-label text-muted">{t('chat.privateHint')}</span>
          </span>
        </label>

        {/* Three or more people is a private channel with a name — a sound
            model, reached until now by making the channel, opening its
            settings and adding people one at a time, each with its own toast.
            The same choice belongs where the channel is being made. */}
        {isPrivate && !!others.length && (
          <>
            <h3 className="text-title" style={{ margin: '14px 0 6px' }}>{t('chat.whoElse')}</h3>
            {others.map((member) => {
              const picked = invited.includes(member.id);
              return (
                <button
                  key={member.id}
                  className={cn(navItem({ active: picked }))}
                  aria-pressed={picked}
                  onClick={() => setInvited(picked
                    ? invited.filter((id) => id !== member.id)
                    : [...invited, member.id])}
                >
                  <Avatar user={member} size={22} />
                  <span className="flex-1 min-w-0 truncate">{member.name}</span>
                  <Icon name={picked ? 'check' : 'plus'} size={13} />
                </button>
              );
            })}
          </>
        )}
    </Sheet>
  );
}

/**
 * Find somebody to write to, in any workspace you share with them.
 *
 * The list beside this one is the open workspace's members; this one also
 * reaches the people in your other workspaces, and nobody outside them.
 *
 * So the search asks the server rather than the synced cache. Everybody's
 * account is not workspace data and is deliberately not synced to every device
 * — this is a way to find one person, not a copy of the address book.
 */
function FindPerson({ me, onClose, onPick }: { me: string; onClose: () => void; onPick: (userId: string) => void }) {
  const t = useT();
  const [query, setQuery] = useState('');
  const [people, setPeople] = useState<{ id: string; name: string; email: string; avatar_url?: string | null }[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    // A short wait, so typing a name is one request rather than eight.
    const timer = setTimeout(() => {
      api.get<typeof people>(`/api/people?q=${encodeURIComponent(query.trim())}`)
        .then((found) => {
          if (cancelled) return;
          setPeople(found.filter((person) => person.id !== me));
          // A search that has recovered stops apologising for the one before.
          setError('');
        })
        .catch((err) => {
          if (!cancelled) setError(err instanceof Error ? err.message : t('common.somethingWentWrong'));
        });
    }, query ? 200 : 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, me, t]);

  return (
    <Sheet title={t('chat.findTitle')} onClose={onClose}>
      <div className={formField}>
        <label htmlFor="find-person">{t('chat.findLabel')}</label>
        <Input
          id="find-person"
          value={query}
          autoFocus
          placeholder={t('chat.findPlaceholder')}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      {error && <p className="text-label text-danger">{error}</p>}
      {!error && people.length === 0 && <p className="text-label text-muted">{t('chat.findNobody')}</p>}
      {people.map((person) => (
        <button
          key={person.id}
          className={navItem()}
          onClick={() => {
            onPick(person.id);
            onClose();
          }}
        >
          <Avatar user={person} size={22} />
          <span className="flex-1 min-w-0 truncate">{person.name}</span>
          <span className="text-muted truncate text-caption">{person.email}</span>
        </button>
      ))}
    </Sheet>
  );
}
