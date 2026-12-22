/**
 * The conversations, and the people to start one with.
 *
 * One list with two places to stand. In the Talk area's panel, which is where a
 * list of places belongs — it was a second column beside that panel, so a chat
 * on a laptop was three columns of navigation-sized things before the first
 * message. And on the chat's own screen where no panel stands: a phone, a
 * tablet, or a window whose panel is folded away.
 */
import { useMemo } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  channelTitle, directChannelId, excerpt, messageOrder, readStateId, unreadCount, type Channel, type Message,
} from '@kolibri/shared';
import { byId, list, listBy, useQuery } from '../../kernel/sync/store';
import { useT } from '../../kernel/i18n/i18n';
import { useCanWrite, useMe, useMemberMap, usePeople } from '../../kernel/identity/session';
import { cn } from '../../kernel/design-system/cn';
import { briefWhen } from '../../kernel/design-system/format';
import { Avatar } from '../../kernel/design-system/ui/avatar';
import { Button } from '../../kernel/design-system/ui/button';
import { Icon } from '../../kernel/design-system/ui/icon';
import { navCount, navItem } from '../../kernel/design-system/ui/nav';
import { findPerson, openDirect, startChannel } from './chat-sheets';
import { useOnline, useOnlineIds } from './presence';

/**
 * Here or not.
 *
 * Presence is shown as a dot or as nothing, never as green against red: the
 * absent state is an absence, so the one reader in twelve who cannot separate
 * the two hues is reading a shape rather than a colour. The word is on the
 * tooltip and in the accessible name either way.
 */
export function PresenceDot({ userId, className }: { userId: string; className?: string }) {
  const t = useT();
  const online = useOnline(userId);
  if (!online) return null;
  return (
    <span
      className={cn('inline-block h-[7px] w-[7px] shrink-0 rounded-full bg-ok', className)}
      title={t('presence.online')}
      aria-label={t('presence.online')}
      role="img"
    />
  );
}

/** The other half of a direct conversation, or nothing for a channel. */
export const partnerOf = (channel: Channel, me: string): string | undefined =>
  (channel.kind === 'direct' ? (channel.members ?? []).find((id) => id !== me) : undefined);

/**
 * Conversations this device knows about, newest activity first — each with the
 * last thing said in it.
 *
 * The last message, not just its time: a list of bare names cannot answer the
 * question people open it with, which is what happened while they were away.
 * It costs nothing extra — the walk to find the newest was already here.
 */
function useConversations(me: string) {
  return useQuery(() => {
    const channels = list('channel', (channel) => !channel.deleted_at && !channel.archived_at);
    const last = new Map<string, Message>();
    for (const message of list('message', (message) => !message.deleted_at)) {
      const held = last.get(message.channel_id);
      if (!held || messageOrder(held, message) < 0) last.set(message.channel_id, message);
    }
    const when = (channel: Channel) => last.get(channel.id)?.created_at ?? channel.created_at;
    return channels
      // A direct conversation with nothing in it yet is a row somebody's
      // device made on the way to typing; it is not a conversation until
      // there is something in it.
      .filter((channel) => channel.kind !== 'direct' || last.has(channel.id))
      // The id breaks activity-time ties, so two devices agree on the order.
      .sort((a, b) => when(b) - when(a) || (a.id < b.id ? -1 : 1))
      .map((channel) => ({ channel, last: last.get(channel.id) }));
  }, [me]);
}

/** How many messages in this conversation this person has not seen. */
function useUnread(channelId: string, me: string): number {
  return useQuery(() => {
    const marker = byId('channelRead', readStateId(channelId, me));
    if (marker?.notify === 'none') return 0;
    return unreadCount(
      listBy('message', 'channel_id', channelId),
      marker?.last_read_at ?? 0,
      me,
    );
  }, [channelId, me]);
}

/**
 * How many of the people you have not written to are listed.
 *
 * Whoever is here now comes first, and the search under them reaches everybody.
 * All of them was a list as long as the company, in a panel that has the
 * conversations to show.
 */
const NEARBY = 8;

export function ChatList() {
  const t = useT();
  const me = useMe();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  // Two different lists, deliberately. Names are looked up in everybody this
  // device knows, because a conversation can be with somebody in none of your
  // workspaces. The shortcut below is the workspace's people — the ones you
  // work with — and somebody outside it is reached through the search.
  const members = usePeople();
  const colleagues = useMemberMap();
  const canWrite = useCanWrite();
  const conversations = useConversations(me);
  const nameOf = (userId: string) => members.get(userId)?.name;
  const here = useOnlineIds();
  const archived = useQuery(
    () => list('channel', (channel) => !!channel.archived_at && !channel.deleted_at).length,
    [],
  );

  /**
   * People to start with, which is not the same as people.
   *
   * Anybody you are already talking to has a row above with the last thing
   * said in it; repeating them here as a bare name is the same person twice,
   * offering less. What is left is the shortcut this section is for — somebody
   * you work with and have not written to — sorted so the ones who are here
   * now come first, since "can I ask them right now" is the question this
   * list gets asked.
   */
  const others = useMemo(() => {
    const talking = new Set(conversations.map(({ channel }) => partnerOf(channel, me)).filter(Boolean));
    return [...colleagues.values()]
      .filter((member) => member.id !== me && !talking.has(member.id))
      .sort((a, b) => Number(here.has(b.id)) - Number(here.has(a.id))
        || (a.name ?? '').localeCompare(b.name ?? ''));
  }, [colleagues, me, conversations, here]);

  return (
    <div className="chat-list flex flex-col gap-0.5">
      <div className="nav-section">
        {t('chat.conversations')}
        {canWrite && (
          <Button variant="ghost" size="iconSm" title={t('chat.new')} onClick={startChannel}>
            <Icon name="plus" size={15} />
          </Button>
        )}
      </div>

      {/* "Start a channel, or write to somebody below" is only useful advice
          while there is somebody below. Alone, the hint further down says the
          true thing instead, and two hints where one is wrong is worse. */}
      {conversations.length === 0 && (colleagues.size > 1 || !canWrite) && (
        <p className="m-0 px-2.5 text-label text-muted">{t('chat.noneYet')}</p>
      )}

      {conversations.map(({ channel, last }) => (
        <ConversationRow key={channel.id} channel={channel} last={last} me={me} title={channelTitle(channel, me, nameOf)} />
      ))}

      {/* Starting a conversation is a write, and a guest has none. A list of
          people that refuses on click is worse than no list. */}
      {canWrite && <div className="nav-section">{t('chat.people')}</div>}
      {/* Alone in this workspace — the usual state on a fresh instance,
          because signing up a second time makes a second workspace rather
          than joining the first. It is no longer a dead end: a direct
          conversation does not need a workspace in common. Asked of the
          workspace rather than of the list below, which is also empty when
          you are simply already talking to everybody in it. */}
      {canWrite && colleagues.size <= 1 && (
        <p className="m-0 px-2.5 text-label text-muted">{t('chat.aloneHint')}</p>
      )}
      {canWrite && others.slice(0, NEARBY).map((member) => (
        <button
          key={member.id} type="button"
          className={cn(navItem({ active: pathname === `/chat/${directChannelId(me, member.id)}` }), 'chat-person')}
          onClick={() => navigate(`/chat/${openDirect(me, member.id)}`)}
        >
          <Avatar user={member} size={20} />
          <span className="flex-1 min-w-0 truncate">{member.name}</span>
          <PresenceDot userId={member.id} />
        </button>
      ))}
      {canWrite && (
        <button type="button" className={cn(navItem(), 'chat-find')} onClick={findPerson}>
          <Icon name="search" size={16} />
          <span className="flex-1 min-w-0 truncate">{t('chat.findPerson')}</span>
        </button>
      )}

      {/* Archiving hid a channel from this list and said nothing about where
          it went, which made it a one-way door out of the only screen that
          mentions it. It has always been restorable from Settings → Data;
          this is the sign pointing there. */}
      {archived > 0 && (
        <Link className={navItem()} to="/settings?tab=data&show=archived">
          <Icon name="archive" size={15} />
          <span className="flex-1 min-w-0 truncate">{t('chat.archivedChannels', { count: archived })}</span>
        </Link>
      )}
    </div>
  );
}

function ConversationRow({ channel, last, me, title }: {
  channel: Channel;
  last?: Message;
  me: string;
  title: string;
}) {
  const t = useT();
  const members = usePeople();
  const unread = useUnread(channel.id, me);
  // Only a direct conversation has a dot: a channel is not a person, and
  // "somebody in here is online" is not a fact anybody acts on.
  const partner = partnerOf(channel, me);

  // Who said it, where that is not already obvious. A direct conversation is
  // named after the other person, so their name on every line is noise — but
  // "You:" is worth saying in both, because whether the last word was yours
  // decides whether the row is waiting for you.
  const author = last?.author_id === me
    ? t('chat.youSaid')
    : channel.kind === 'direct' ? undefined : members.get(last?.author_id ?? '')?.name;
  const said = excerpt(last?.body ?? '', 60);

  return (
    <NavLink to={`/chat/${channel.id}`} className={cn(navItem(), 'chat-row', unread > 0 && 'unread')}>
      <Icon name={channel.kind === 'direct' ? 'chat' : 'hash'} size={15} />
      <span className="chat-row-body">
        <span className="chat-row-line">
          <span className="chat-row-title truncate">{title}</span>
          {partner && <PresenceDot userId={partner} />}
          <span className="chat-row-when">{briefWhen(last?.created_at)}</span>
        </span>
        {said && (
          <span className="chat-row-said truncate">
            {author ? `${author}: ` : ''}{said}
          </span>
        )}
      </span>
      {unread > 0 && <span className={navCount}>{unread}</span>}
    </NavLink>
  );
}
