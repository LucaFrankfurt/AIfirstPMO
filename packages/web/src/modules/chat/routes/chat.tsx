/**
 * Conversations.
 *
 * The messages are ordinary synced rows, which is most of why this file is
 * short: sending works offline because every write here works offline, and a
 * message appears on the other person's screen because the change stream
 * already tells their device that something moved. There is no socket, no
 * second protocol, and nothing here that has to be reconnected.
 *
 * The one exception is the presence dot and the typing line, and they keep the
 * exception honest: they are not rows, they never touch the sync cursor, and
 * they are delivered under their own event name on the same connection. See
 * `lib/presence.ts` on this side and `lib/presence.ts` on the server. A device
 * that ignores them entirely loses a dot and nothing else.
 */
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  canManageMembers,
  channelTitle,
  excerpt,
  matchesTerms,
  messageOrder,
  normaliseChannelName,
  parseTerms,
  readStateId,
  type Channel,
} from '@kolibri/shared';
import { now } from '../../../kernel/sync/clock';
import { useMinute } from '../../../kernel/design-system/minute';
import { create, remove, update } from '../../../kernel/sync/mutations';
import { list, byId, useQuery } from '../../../kernel/sync/store';
import { useT } from '../../../kernel/i18n/i18n';
import { isPendingRow, subscribeSync } from '../../../kernel/sync/sync';
import { setTyping, useTypists } from '../presence';
import { ChatList, partnerOf, PresenceDot } from '../chat-list';
import { startChannel } from '../chat-sheets';
import { useCanWrite, useMe, useMemberMap, usePeople, useSession } from '../../../kernel/identity/session';
import { Markdown, MarkdownEditor } from '../../pages/Markdown';
import { Composer, SEND_ON_ENTER, Thread, type ThreadLine } from '../../../kernel/design-system/conversation';
import { useThreadWords } from '../../../kernel/design-system/thread-words';
import { Button } from '../../../kernel/design-system/ui/button';
import { buttonVariants } from '../../../kernel/design-system/ui/button';
import { cn } from '../../../kernel/design-system/cn';
import { Input, formField } from '../../../kernel/design-system/ui/field';
import { Header, SyncPill } from '../../../kernel/design-system/chrome';
import { PanelStands, useMedia } from '../../../kernel/design-system/narrow';
import { navItem } from '../../../kernel/design-system/ui/nav';
import { Chip } from '../../../kernel/design-system/ui/chip';
import { Avatar } from '../../../kernel/design-system/ui/avatar';
import { Empty } from '../../../kernel/design-system/ui/empty';
import { Icon } from '../../../kernel/design-system/ui/icon';
import { MenuButton } from '../../../kernel/design-system/ui/menu-button';
import { Sheet, useConfirm } from '../../../kernel/design-system/ui/sheet';
import { useToast } from '../../../kernel/design-system/ui/toast';
import { Reactions, ReactionPicker } from '../../work/reactions';

/* --------------------------------------------------------------- the pieces */

/**
 * How big a button in the bar over a message is.
 *
 * Set at the call sites rather than in the stylesheet, because `cn` merges
 * Tailwind classes and so replaces the variant's own `size-8` — which a rule
 * in `@layer components` could never do. It matters that this is one number:
 * the trailing gutter that keeps message text out from under the bar is sized
 * against the bar's width, and the two have to agree.
 */
const ACTION_SIZE = 'size-[26px]';

/** How many messages a conversation draws at once, and grows by. */
const PAGE = 60;

/**
 * A mark on your own line while it is still on this device.
 *
 * The promise this whole app is built on — write it on a train, it sends
 * itself when the tunnel ends — was invisible: a message waiting in the
 * outbox looked exactly like one that had arrived, which leaves somebody
 * wondering precisely when they were told not to have to.
 */
function Unsent({ id }: { id: string }) {
  const t = useT();
  const waiting = useSyncExternalStore(
    subscribeSync,
    () => isPendingRow('message', id),
    () => false,
  );
  if (!waiting) return null;
  return (
    <span className="chat-unsent" title={t('chat.unsentHint')}>
      <Icon name="refresh" size={11} /> {t('chat.unsent')}
    </span>
  );
}

/**
 * Unsent words, kept per conversation.
 *
 * `Conversation` below is keyed by channel, so switching conversations drops
 * its state — that is the fix for a draft following you into the wrong room
 * and sitting one click from the wrong audience. This map is the other half:
 * what you were writing is waiting when you come back. A plain module map
 * rather than a row, because a draft is this device's business and nobody
 * else's.
 */
const drafts = new Map<string, string>();

/* ---------------------------------------------------------------- the screen */

export function Chat() {
  const t = useT();
  const me = useMe();
  const navigate = useNavigate();
  const { id } = useParams();
  const canWrite = useCanWrite();
  const current = useQuery(() => (id ? byId('channel', id) : undefined), [id]);
  const inPanel = useContext(PanelStands);
  // One thing on the screen: the conversation, or on a phone the list. Then its
  // name is the screen's, and there is one bar at the top instead of "Chat"
  // over "general".
  const alone = !useMedia('(min-width: 900px)') || inPanel;

  return (
    <>
    {(!current || !alone) && (
      <Header title={t('chat.title')}>
        {canWrite && (
          <Button variant="primary" size="sm" onClick={startChannel}>
            <Icon name="plus" size={13} /> {t('chat.new')}
          </Button>
        )}
      </Header>
    )}
    {/* One sliver of bottom padding at every width, because the composer is
        pinned to the bottom of a full-height column and a send button flush
        against the edge of the window reads as cut off even when every pixel of
        it is there.
        It used to step down from 80px on a phone, on the theory that it had to
        clear the tab bar. It does not: the bar is a sibling of the scrolling
        content and takes its own height out of the column. So all that padding
        ever did was hold the composer eighty pixels off the bar with nothing in
        between — on the screen with the least room to spare. */}
    <div className={cn('px-3 pb-2.5 pt-4 sm:px-6 chat', inPanel && 'chat-alone', current && alone && 'pt-0')}>
      {!inPanel && <aside className="chat-side" aria-label={t('chat.conversations')}><ChatList /></aside>}

      <section className="chat-main">
        {/* The key is load-bearing: without it React reuses one Conversation
            across channels, and its draft, reply target and edit state follow
            you into whichever room you open next — a paragraph meant for the
            team, one click from sending to a client. */}
        {current
          ? <Conversation key={current.id} channel={current} me={me} alone={alone} onBack={() => navigate('/chat')} />
          : <Empty icon="chat" title={t('chat.pickTitle')} hint={t('chat.pickHint')} guide="chat" />}
      </section>
    </div>
    </>
  );
}

/* ---------------------------------------------------------- one conversation */

function Conversation({ channel, me, alone, onBack }: {
  channel: Channel; me: string;
  /** Nothing else is on the screen, so this conversation's bar is the screen's. */
  alone: boolean;
  onBack: () => void;
}) {
  const t = useT();
  const words = useThreadWords();
  const members = usePeople();
  const { confirm, dialog } = useConfirm();
  const canWrite = useCanWrite();
  const [draft, setDraftState] = useState(() => drafts.get(channel.id) ?? '');
  const [editing, setEditing] = useState<string | null>(null);
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [managing, setManaging] = useState(false);
  /** The find-in-conversation box: null when it is not open. */
  const [needle, setNeedle] = useState<string | null>(null);
  /**
   * How far back this screen is drawing.
   *
   * The whole history used to be sorted and markdown-rendered on every visit,
   * which is nothing at thirty messages and visible at a few thousand — a
   * number an active channel reaches in weeks, and one this screen only
   * started being able to reach at all once the history could be scrolled.
   * Grows as somebody scrolls back into it.
   */
  const [reach, setReach] = useState(PAGE);
  const stream = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  /** Lines that arrived while the reader was up in the history. */
  const [waiting, setWaiting] = useState(0);
  /**
   * Whether the reader is at the newest line. Maintained on scroll rather
   * than measured when a message arrives, because by then the new message has
   * already grown the container and the answer would depend on how tall it
   * is. Starts true: a conversation opens at its newest line.
   */
  const stuck = useRef(true);
  /** How many lines the last layout pass had, so the next one knows the delta. */
  const counted = useRef(0);

  useMinute(); // re-reads the ages below once a minute — `design-system/minute.ts`

  const setDraft = (next: string) => {
    setDraftState(next);
    if (next) drafts.set(channel.id, next);
    else drafts.delete(channel.id);
  };

  const messages = useQuery(
    () => list('message', (message) => message.channel_id === channel.id && !message.deleted_at)
      .sort(messageOrder),
    [channel.id],
  );

  /**
   * What the stream is actually drawing.
   *
   * Searching and scrolling back are two different questions and this answers
   * whichever was asked: a search looks through the whole conversation and
   * shows what matches, and otherwise the newest `reach` messages are drawn
   * with everything older left undrawn until somebody goes looking for it.
   */
  const hunting = needle !== null && needle.trim().length > 0;
  const found = useMemo(() => {
    if (!hunting) return [];
    // Read the way every other search box in the app is read. It used to be one
    // `toLowerCase().includes()` over the body, which in a German conversation
    // means `grusse` does not find "Grüße" and two words have to have been
    // typed next to each other in that order to find anything at all — neither
    // of which is how anybody looks for something they remember saying.
    const terms = parseTerms(needle!);
    return terms.length ? messages.filter((message) => matchesTerms(String(message.body ?? ''), terms)) : [];
  }, [hunting, needle, messages]);
  const drawn = hunting ? found : messages.slice(Math.max(0, messages.length - reach));
  const older = !hunting && messages.length > drawn.length;

  const markerId = readStateId(channel.id, me);
  const marker = useQuery(() => byId('channelRead', markerId), [markerId]);
  const latest = messages.at(-1)?.created_at ?? 0;

  /**
   * Reading is what marks it read — and a tab in the background is not being
   * read. Without the check, a conversation left open behind another window
   * marks everything that arrives as seen: the badge never lights, the other
   * devices agree it was read, and nobody ever read a word. The heartbeat next
   * door has always asked this question; this had not.
   *
   * Written on a change rather than on every render, and only forwards: a
   * marker that went backwards would make a conversation somebody has just
   * read unread again on their other device.
   */
  useEffect(() => {
    if (!latest || latest <= (marker?.last_read_at ?? 0)) return;
    const mark = () => {
      if (document.visibilityState !== 'visible' || !document.hasFocus()) return;
      if (marker) update('channelRead', markerId, { last_read_at: latest });
      else create('channelRead', { id: markerId, channel_id: channel.id, last_read_at: latest, workspace_id: channel.workspace_id ?? null }, markerId);
    };
    mark();
    // Whatever arrived while the tab was away is caught up the moment it comes
    // back, rather than waiting for the next message to arrive.
    window.addEventListener('focus', mark);
    document.addEventListener('visibilitychange', mark);
    return () => {
      window.removeEventListener('focus', mark);
      document.removeEventListener('visibilitychange', mark);
    };
  }, [latest, marker, markerId, channel.id, channel.workspace_id]);

  const toBottom = () => {
    const el = stream.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    stuck.current = true;
    setWaiting(0);
  };

  // A new message moves the view only for a reader who is already at the
  // bottom — somebody scrolled up is reading, and dragging them down
  // mid-sentence is worse than the new message arriving a scroll away. They
  // are told it arrived instead, and one click catches them up. A layout
  // effect, so the first render is never painted at the top of the history.
  useLayoutEffect(() => {
    const el = stream.current;
    const arrived = messages.length - counted.current;
    counted.current = messages.length;
    if (el && stuck.current) {
      el.scrollTop = el.scrollHeight;
      setWaiting(0);
    } else if (arrived > 0) {
      setWaiting((held) => held + arrived);
    }
  }, [messages.length]);

  /**
   * Reaching further back must not move what is on screen.
   *
   * Drawing sixty older messages puts sixty messages' worth of height *above*
   * the reader, and the browser keeps `scrollTop` — so the line they were
   * reading jumps to the top and they have to find it again. The height the
   * stream had is recorded as the reach grows, and the scroll is moved by
   * however much it gained, which leaves the same line under the same eye.
   */
  const heldHeight = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = stream.current;
    if (!el || heldHeight.current === null) return;
    el.scrollTop += el.scrollHeight - heldHeight.current;
    heldHeight.current = null;
  }, [reach]);

  const reachBack = () => {
    const el = stream.current;
    if (!el || heldHeight.current !== null) return;
    heldHeight.current = el.scrollHeight;
    setReach((far) => far + PAGE);
  };

  const send = () => {
    const body = draft.trim();
    if (!body) return;
    create('message', {
      channel_id: channel.id,
      body,
      reply_to: replyTo,
      workspace_id: channel.workspace_id ?? null,
      // Said by whoever is typing. The server stamps this from the session
      // whatever arrives, so it cannot be claimed — it is here because until
      // the round trip finished the row had no author at all, and your own
      // message came up under a grey "?" as something *Someone* said. On a
      // train that is the whole conversation.
      author_id: me,
    });
    setDraft('');
    setReplyTo(null);
    setTyping(null);
  };

  // Choosing to reply is choosing to write, so the caret goes where the
  // writing happens. Without this the chip appeared above a box the cursor was
  // not in, and the next thing typed went wherever it had been.
  const startReply = (id: string) => {
    setReplyTo(id);
    composer.current?.focus();
  };

  /**
   * Go to a message, wherever it is.
   *
   * Two things can be in the way. It may be older than what is drawn, so the
   * reach is opened far enough to include it first; and it may be hidden
   * behind a search, so the search closes. Either way the scroll happens after
   * the render that puts it on screen, which is what `pending` is for.
   */
  const [pendingJump, setPendingJump] = useState<string | null>(null);

  const scrollToMessage = (id: string) => {
    const box = stream.current;
    const target = box?.querySelector<HTMLElement>(`[data-line="${id}"]`);
    if (!box || !target) return false;
    // Measured against the stream's own box rather than `offsetTop`, which is
    // relative to whichever ancestor happens to be positioned, and left a
    // third of the way down so the line lands with its context above it.
    box.scrollTop += target.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight / 3;
    stuck.current = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    target.classList.remove('found');
    // Reading the layout between the two flushes the class change, so the
    // animation restarts when the same message is jumped to twice.
    void target.offsetWidth;
    target.classList.add('found');
    return true;
  };

  const jumpTo = (id: string) => {
    const at = messages.findIndex((message) => message.id === id);
    if (at < 0) return;
    if (needle !== null) setNeedle(null);
    const needed = messages.length - at + 10;
    if (needed > reach) setReach(needed);
    // A message already drawn can be gone to now; anything else has to wait
    // for the render that draws it.
    if (needle === null && needed <= reach && scrollToMessage(id)) return;
    setPendingJump(id);
  };

  useLayoutEffect(() => {
    if (pendingJump && scrollToMessage(pendingJump)) setPendingJump(null);
  }, [pendingJump, reach, needle]);

  // Switching conversations, or closing this one, stops the line over there.
  useEffect(() => () => setTyping(null), [channel.id]);

  const title = channelTitle(channel, me, (id) => members.get(id)?.name);
  const partner = partnerOf(channel, me);
  const Name = alone ? 'h1' : 'h2';

  return (
    <>
      <header className={cn('chat-header flex items-center gap-2', alone && 'as-header')}>
        {/* On a phone the conversation is the whole screen, so this is the
            only way back to the list. Hidden from 900px up — the width at
            which the list appears beside it, not the generic 700px helper,
            which would leave a band with neither the list nor the way back.
            A utility rather than a stylesheet rule: the button's own
            `inline-flex` utility beats anything `@layer components` says. */}
        <Button variant="ghost" size="iconSm" className="min-[900px]:hidden" aria-label={t('chat.backToList')} onClick={onBack}>
          <Icon name="chevronLeft" size={16} />
        </Button>
        <Icon name={channel.kind === 'direct' ? 'chat' : 'hash'} size={16} />
        <div className="flex-1 min-w-0">
          <span className="flex items-center gap-1.5">
            <Name className={cn('m-0 min-w-0 truncate leading-tight', alone ? 'text-headline' : 'text-title')}><strong className="font-semibold">{title}</strong></Name>
            {partner && <PresenceDot userId={partner} />}
          </span>
          {/* Truncated rather than wrapped: a long topic used to take the
              header to three lines on a phone, which is a tenth of the screen
              spent on a sentence nobody is reading twice. The whole of it is
              in the tooltip and in the settings sheet. */}
          {channel.topic && (
            <div className="text-muted truncate text-label" title={channel.topic}>{channel.topic}</div>
          )}
        </div>
        {alone && <SyncPill />}
        {/* Search reaches every message in this conversation and none outside
            it — the local mirror already holds them, so this asks nothing of
            the network and works with none. */}
        <Button
          variant="ghost" size="iconSm"
          title={t('chat.find')}
          aria-expanded={needle !== null}
          onClick={() => setNeedle(needle === null ? '' : null)}
        >
          <Icon name="search" size={14} />
        </Button>
        <NotifyMenu channel={channel} me={me} />
        {channel.kind !== 'direct' && canWrite && (
          <Button variant="ghost" size="iconSm" title={t('chat.manage')} onClick={() => setManaging(true)}>
            <Icon name="users" size={14} />
          </Button>
        )}
      </header>
      {needle !== null && (
        <div className="chat-search">
          <Icon name="search" size={13} />
          <input
            autoFocus
            className="chat-search-box"
            value={needle}
            placeholder={t('chat.findPlaceholderHere')}
            aria-label={t('chat.find')}
            onChange={(event) => setNeedle(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Escape') setNeedle(null); }}
          />
          <span className="text-muted text-label tabular-nums">
            {hunting ? t('chat.matches', { count: found.length }) : ''}
          </span>
          <Button variant="ghost" size="iconSm" aria-label={t('annotate.clear')} onClick={() => setNeedle(null)}>
            <Icon name="close" size={12} />
          </Button>
        </div>
      )}
      {managing && <ChannelSettings channel={channel} me={me} onClose={() => setManaging(false)} onGone={onBack} />}

      <Thread
        words={words}
        boxRef={stream}
        follow={false}
        grouped={!hunting}
        days={!hunting}
        onScroll={() => {
          const el = stream.current;
          if (!el) return;
          stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          // Scrolling down to the newest line is reading it; the notice about
          // it has done its job and goes.
          if (stuck.current && waiting) setWaiting(0);
        }}
        before={(
          <>
            {messages.length === 0 && (
              <div className="chat-blank">
                <p className="m-0">{t('chat.emptyStream')}</p>
                {/* Three things this box can do that nothing on screen says it
                    can. The empty conversation is the one moment there is room to
                    say them. */}
                {canWrite && <p className="text-muted m-0 text-label">{t('chat.emptyHint')}</p>}
              </div>
            )}
            {hunting && found.length === 0 && (
              <p className="text-muted text-label">{t('chat.noMatches')}</p>
            )}
            {older && (
              <button className="chat-earlier" onClick={reachBack}>
                {t('chat.earlier', { count: messages.length - drawn.length })}
              </button>
            )}
          </>
        )}
        lines={drawn.map((message): ThreadLine => {
          const author = members.get(message.author_id ?? '');
          const answered = message.reply_to ? messages.find((m) => m.id === message.reply_to) : undefined;
          const mine = message.author_id === me;
          return {
            id: message.id,
            mine,
            at: message.created_at,
            // A name belongs on somebody else's first line in a room with more
            // than two people in it. In a direct conversation both names are in
            // the header already, and repeating them down the page is noise.
            author: channel.kind === 'direct' ? undefined : (author?.name ?? t('common.someone')),
            authorId: author?.id,
            avatar: <Avatar user={author} size={26} />,
            // A reply starts a block of its own: it points somewhere else.
            breaks: !!message.reply_to,
            /* The quote is a way back to what was said, so it is a button —
               and `orphan` is the same "it is not there any more" this class
               already means beside a comment. The answer outlives the question,
               and saying so beats dropping the quote and leaving a reply that
               answers nothing visible. */
            quote: message.reply_to ? (answered ? (
              <button className="quoted" title={t('chat.jumpToReplied')} onClick={() => jumpTo(answered.id)}>
                <Icon name="reply" size={11} />
                {' '}
                {/* One string rather than a name, a colon and a body glued
                    together here: the punctuation between somebody's name and
                    their words is a translator's decision. The body is the words
                    and not the markdown — `**ship it**` in a quote should read
                    as what somebody said. */}
                {t('chat.quoted', {
                  name: members.get(answered.author_id ?? '')?.name ?? t('common.someone'),
                  said: excerpt(answered.body ?? '', 80),
                })}
              </button>
            ) : (
              <p className="quoted orphan">
                <Icon name="reply" size={11} /> <em>{t('chat.replyGone')}</em>
              </p>
            )) : undefined,
            body: editing === message.id ? (
              <EditBox
                initial={message.body}
                onDone={(body) => {
                  if (body.trim() && body !== message.body) update('message', message.id, { body: body.trim() });
                  setEditing(null);
                }}
              />
            ) : <Markdown source={message.body} />,
            meta: (
              <>
                {message.edited_at && <span>{t('chat.edited')}</span>}
                {mine && <Unsent id={message.id} />}
              </>
            ),
            below: (
              <>
                {/* A search result is out of its context by definition, so it
                    carries a way back into it. */}
                {hunting && (
                  <button className="chat-in-context" onClick={() => jumpTo(message.id)}>
                    {t('chat.inContext')}
                  </button>
                )}
                <Reactions kind="message" id={message.id} reactions={message.reactions} canWrite={canWrite} />
              </>
            ),
            actions: (
              <>
                {canWrite && (
                  <ReactionPicker kind="message" id={message.id} reactions={message.reactions}>
                    <Button variant="ghost" size="iconSm" className={ACTION_SIZE} title={t('task.react')}>
                      <Icon name="emoji" size={13} />
                    </Button>
                  </ReactionPicker>
                )}
                <Button variant="ghost" size="iconSm" className={ACTION_SIZE} title={t('chat.reply')} onClick={() => startReply(message.id)}>
                  <Icon name="reply" size={13} />
                </Button>
                {mine && (
                  <>
                    <Button variant="ghost" size="iconSm" className={ACTION_SIZE} title={t('action.edit')} onClick={() => setEditing(message.id)}>
                      <Icon name="pencil" size={13} />
                    </Button>
                    <Button variant="ghost" size="iconSm" className={ACTION_SIZE}
                      title={t('action.delete')}
                      onClick={async () => {
                        if (await confirm(t('chat.deleteMessage'))) remove('message', message.id);
                      }}
                    >
                      <Icon name="trash" size={12} />
                    </Button>
                  </>
                )}
              </>
            ),
          };
        })}
      />

      {/* Reading history while a conversation moves: the stream stays where it
          was, and this says what is waiting below rather than dragging the
          reader to it. */}
      {waiting > 0 && (
        <button className="chat-jump" onClick={toBottom}>
          <Icon name="chevronDown" size={13} />
          {t('chat.waiting', { count: waiting })}
        </button>
      )}

      {canWrite ? (
        <Composer
          words={words}
          className="chat-composer"
          canSend={!!draft.trim()}
          onSend={send}
          status={(
            <Typing
              channelId={channel.id}
              me={me}
              idle={SEND_ON_ENTER && draft.trim() ? t('chat.enterHint') : undefined}
            />
          )}
          attached={replyTo ? (
            <div className="flex items-center gap-2 quoted-draft">
              <Icon name="reply" size={12} />
              <span className="flex-1 min-w-0 truncate">
                {t('chat.replyingTo', {
                  name: members.get(messages.find((m) => m.id === replyTo)?.author_id ?? '')?.name ?? t('common.someone'),
                })}
              </span>
              <Button variant="ghost" size="iconSm" aria-label={t('annotate.clear')} onClick={() => setReplyTo(null)}>
                <Icon name="close" size={12} />
              </Button>
            </div>
          ) : undefined}
          field={(sendButton) => (
            <MarkdownEditor
              value={draft}
              onChange={(next) => {
                setDraft(next);
                // The empty composer is not "still typing" — somebody who deletes
                // what they wrote and walks away should not leave the line up for
                // the other person to keep watching.
                setTyping(next.trim() ? channel.id : null);
              }}
              placeholder={t('chat.placeholder', { where: title })}
              label={t('chat.placeholder', { where: title })}
              onSubmit={send}
              submitOnEnter={SEND_ON_ENTER}
              fieldRef={composer}
              compact
              actions={sendButton}
            />
          )}
        />
      ) : (
        /* A guest can read an open channel and cannot write anywhere. Saying so
           here beats a composer that takes a paragraph and then refuses it. */
        <div className="chat-composer flex-none border-t border-line pt-2.5">
          <p className="text-muted text-label m-0">{t('chat.readOnly')}</p>
        </div>
      )}
      {dialog}
    </>
  );
}

/**
 * "Anna is typing…", above the composer.
 *
 * It occupies a fixed line whether or not anybody is typing, because a line
 * that appears and disappears shoves the entire conversation up and down while
 * somebody is trying to read it. While the line would be empty it can carry
 * `idle` instead — the "Enter sends" hint lives there, in space already paid
 * for. The live region is the inner span, so the hint coming and going is
 * never read out as somebody typing.
 */
function Typing({ channelId, me, idle }: { channelId: string; me: string; idle?: string }) {
  const t = useT();
  const members = usePeople();
  const who = useTypists(channelId, me);
  const name = (id: string) => members.get(id)?.name ?? t('common.someone');

  const text = who.length === 0 ? ''
    : who.length === 1 ? t('chat.typing', { name: name(who[0]) })
    : who.length === 2 ? t('chat.typingTwo', { first: name(who[0]), second: name(who[1]) })
    : t('chat.typingMany');

  return (
    <p className="m-0 h-[15px] truncate text-caption text-muted">
      <span aria-live="polite">{text}</span>
      {!text && idle}
    </p>
  );
}

function EditBox({ initial, onDone }: { initial: string; onDone: (body: string) => void }) {
  const t = useT();
  const [value, setValue] = useState(initial);
  return (
    <div className="flex flex-col gap-1.5">
      {/* Same shape as the composer: editing a line in place should feel like
          writing it did, not like opening a document. */}
      <MarkdownEditor value={value} onChange={setValue} autoFocus compact onSubmit={() => onDone(value)} submitOnEnter={SEND_ON_ENTER} />
      <div className="flex items-center gap-1.5">
        <Button variant="primary" size="sm" onClick={() => onDone(value)}>{t('action.save')}</Button>
        <Button size="sm" onClick={() => onDone(initial)}>{t('action.cancel')}</Button>
      </div>
    </div>
  );
}

/** What this person wants told to them about this conversation. */
function NotifyMenu({ channel, me }: { channel: Channel; me: string }) {
  const t = useT();
  const markerId = readStateId(channel.id, me);
  const marker = useQuery(() => byId('channelRead', markerId), [markerId]);
  const current = marker?.notify ?? (channel.kind === 'direct' ? 'all' : 'mentions');

  const choose = (notify: 'all' | 'mentions' | 'none') => {
    if (marker) update('channelRead', markerId, { notify });
    else create('channelRead', { id: markerId, channel_id: channel.id, notify, last_read_at: 0, workspace_id: channel.workspace_id ?? null }, markerId);
  };

  return (
    <MenuButton
      variant="ghost" size="sm"
      label={t('chat.notify')}
      items={(['all', 'mentions', 'none'] as const).map((option) => ({
        id: option,
        label: t(`chat.notify.${option}` as 'chat.notify.all'),
        selected: current === option,
        onSelect: () => choose(option),
      }))}
    >
      <Icon name="bell" size={13} />
    </MenuButton>
  );
}

/* -------------------------------------------------------- channel settings */

/**
 * Who is in a channel, who may change that, and how to get out of it.
 *
 * The membership list is an ordinary synced field, so all of this works
 * offline — and so the *rule* about who may change it has to live on the
 * server as well, which it does. This screen only offers what the rule would
 * allow, which is a courtesy rather than the enforcement.
 */
/**
 * Change what a channel is called.
 *
 * Applied when the field is left rather than on every keystroke, because the
 * name is normalised on the way in and rewriting it under the cursor while
 * somebody is still typing is the surprise `chat.willBeCalled` exists to
 * avoid. A name another channel already holds is refused here with a reason —
 * including "the other one is archived", which is otherwise a collision with
 * something invisible.
 */
function RenameChannel({ channel, allowed }: { channel: Channel; allowed: boolean }) {
  const t = useT();
  const toast = useToast();
  const [name, setName] = useState(channel.name ?? '');
  const tidy = normaliseChannelName(name);
  const clash = useQuery(
    () => list('channel', (other) => other.id !== channel.id && other.name === tidy && !other.deleted_at)[0],
    [tidy, channel.id],
  );

  const apply = () => {
    if (!tidy || clash || tidy === channel.name) {
      setName(channel.name ?? '');
      return;
    }
    update('channel', channel.id, { name: tidy });
    toast(t('chat.renamed', { name: `#${tidy}` }));
  };

  return (
    <div className={formField}>
      <label htmlFor="channel-name">{t('chat.name')}</label>
      <Input
        id="channel-name"
        value={name}
        disabled={!allowed}
        onChange={(event) => setName(event.target.value)}
        onBlur={apply}
        onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }}
      />
      {tidy && tidy !== name && (
        <p className="text-muted m-0 text-label">{t('chat.willBeCalled', { name: `#${tidy}` })}</p>
      )}
      {clash && (
        <p className="m-0 text-label" style={{ color: 'var(--warn)' }}>
          {clash.archived_at ? t('chat.nameTakenArchived') : t('chat.nameTaken')}
        </p>
      )}
    </div>
  );
}

function ChannelSettings({ channel, me, onClose, onGone }: {
  channel: Channel;
  me: string;
  onClose: () => void;
  onGone: () => void;
}) {
  const t = useT();
  const toast = useToast();
  const members = usePeople();
  const { confirm, dialog } = useConfirm();
  const colleagues = useMemberMap();
  const { role } = useSession();
  const isAdmin = role === 'owner' || role === 'admin';
  const mayManage = canManageMembers(channel, me, isAdmin);
  const mayRetitle = channel.created_by === me || isAdmin;

  const inside = (channel.members ?? []);
  // Whom you may add is the workspace's people: a private channel lives in a
  // workspace, so somebody outside it has nothing to be added to.
  const outside = [...colleagues.values()].filter((member) => !inside.includes(member.id));

  const setMembers = (next: string[]) => update('channel', channel.id, { members: next });

  return (
    <Sheet title={`#${channel.name}`} onClose={onClose}>
      {/* The permission for this has been called `mayRetitle` all along, and
          until now there was no title to change: a name chosen once was a name
          forever, however wrong it turned out to be. */}
      <RenameChannel channel={channel} allowed={mayRetitle} />
      <div className={formField}>
        <label htmlFor="channel-topic">{t('chat.topic')}</label>
        <Input
          id="channel-topic"
          defaultValue={channel.topic ?? ''}
          disabled={!mayRetitle}
          placeholder={t('chat.topicHint')}
          onBlur={(event) => update('channel', channel.id, { topic: event.target.value.trim() || null })}
        />
      </div>

      {/* An open channel has no member list — everyone in the workspace is in
          it — so there is nothing here to manage. */}
      {channel.is_private ? (
        <>
          <h3 className="text-title" style={{ margin: '14px 0 6px' }}>{t('chat.members', { count: inside.length })}</h3>
          {inside.map((id) => (
            <div className="flex items-center gap-2" key={id} style={{ gap: 8, padding: '4px 0' }}>
              <Avatar user={members.get(id)} size={22} />
              <span className="flex-1 min-w-0 truncate">{members.get(id)?.name ?? id}</span>
              {channel.created_by === id && <Chip>{t('chat.opened')}</Chip>}
              {(mayManage || id === me) && inside.length > 1 && (
                <Button variant="ghost" size="sm"
                  onClick={async () => {
                    const asked = id === me
                      ? confirm(t('chat.confirmLeave', { name: channel.name }), t('chat.leave'), t('chat.leaveTitle'))
                      : confirm(t('chat.confirmRemove', { name: members.get(id)?.name ?? id, channel: channel.name }), t('chat.remove'), t('chat.removeTitle'));
                    if (!(await asked)) return;
                    setMembers(inside.filter((other) => other !== id));
                    if (id === me) { onClose(); onGone(); }
                  }}
                >
                  {id === me ? t('chat.leave') : t('chat.remove')}
                </Button>
              )}
            </div>
          ))}

          {mayManage && !!outside.length && (
            <>
              <h3 className="text-title" style={{ margin: '14px 0 6px' }}>{t('chat.addSomebody')}</h3>
              {outside.map((member) => (
                <button
                  key={member.id}
                  className={navItem()}
                  onClick={() => {
                    setMembers([...inside, member.id]);
                    toast(t('chat.added', { name: member.name }));
                  }}
                >
                  <Avatar user={member} size={22} />
                  <span className="flex-1 min-w-0 truncate">{member.name}</span>
                  <Icon name="plus" size={13} />
                </button>
              ))}
            </>
          )}

          <h3 className="text-title" style={{ margin: '18px 0 6px' }}>{t('chat.whoCanAdd')}</h3>
          <p className="text-muted mb-2 text-label">{t('chat.whoCanAddHint')}</p>
          <div className="flex items-center flex-wrap gap-1.5">
            {(['members', 'admins'] as const).map((policy) => (
              <button
                key={policy}
                className={cn(buttonVariants({ size: 'sm' }), (channel.invite_policy ?? 'members') === policy && 'bg-active text-fg')}
                style={(channel.invite_policy ?? 'members') === policy ? { background: 'var(--bg-active)' } : undefined}
                aria-pressed={(channel.invite_policy ?? 'members') === policy}
                disabled={!mayRetitle}
                onClick={() => update('channel', channel.id, { invite_policy: policy })}
              >
                {t(policy === 'members' ? 'chat.policyMembers' : 'chat.policyAdmins')}
              </button>
            ))}
          </div>
        </>
      ) : (
        <p className="text-muted text-label">{t('chat.openChannelHint')}</p>
      )}

      <h3 className="text-title" style={{ margin: '18px 0 6px' }}>{t('chat.closing')}</h3>
      <p className="text-muted mb-2 text-label">{t('chat.closingHint')}</p>
      <div className="flex items-center flex-wrap gap-1.5">
        <Button size="sm"
          onClick={() => {
            update('channel', channel.id, { archived_at: now() });
            toast(t('chat.archived'));
            onClose();
            onGone();
          }}
        >
          <Icon name="archive" size={13} /> {t('chat.archive')}
        </Button>
        {mayRetitle && (
          <Button variant="danger" size="sm"
            onClick={async () => {
              if (!(await confirm(t('chat.confirmDelete', { name: channel.name })))) return;
              remove('channel', channel.id);
              onClose();
              onGone();
            }}
          >
            <Icon name="trash" size={13} /> {t('action.delete')}
          </Button>
        )}
      </div>
      {dialog}
    </Sheet>
  );
}
