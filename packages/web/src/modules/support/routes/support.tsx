/**
 * The support inbox: every conversation the workspace's widgets have opened,
 * newest first, and the one you are answering.
 *
 * The rows are ordinary synced entities, so the list reads offline and an
 * answer typed on a train goes when the tunnel ends — the same promise the team
 * chat makes. Only the things that are not rows go over the network directly:
 * making a task, and "typing".
 */
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  awaitsReply, handleFor, isDoneGroup, matchesTerms, modelMayAnswer, parseTerms, unreadByTeam, visitorLabel, waitingSince, waitsForTeam,
  type Conversation, type ConversationFile, type ConversationMessage, type HandoverReason, type Widget,
} from '@kolibri/shared';
import { Header } from '../../../kernel/design-system/chrome';
import { Composer, SEND_ON_ENTER, Thread, type ThreadLine } from '../../../kernel/design-system/conversation';
import { RichText } from '../../../kernel/design-system/rich-text';
import { useThreadWords } from '../../../kernel/design-system/thread-words';
import { cn } from '../../../kernel/design-system/cn';
import { briefWhen, relativeTime } from '../../../kernel/design-system/format';
import { useMinute } from '../../../kernel/design-system/minute';
import { useOpenTask } from '../../../kernel/design-system/navigation';
import { Avatar } from '../../../kernel/design-system/ui/avatar';
import { Empty } from '../../../kernel/design-system/ui/empty';
import { Icon } from '../../../kernel/design-system/ui/icon';
import { MenuButton } from '../../../kernel/design-system/ui/menu-button';
import { failure, useAction, useToast } from '../../../kernel/design-system/ui/toast';
import { Button } from '../../../kernel/design-system/ui/button';
import { Chip } from '../../../kernel/design-system/ui/chip';
import { Input, Select } from '../../../kernel/design-system/ui/field';
import { navItem } from '../../../kernel/design-system/ui/nav';
import { useI18n, useT } from '../../../kernel/i18n/i18n';
import { useProjectPeople } from '../../../kernel/identity/project-people';
import { useCanWrite, useFeature, useMe, useMemberMap, usePeople, useSession } from '../../../kernel/identity/session';
import { api } from '../../../kernel/sync/api';
import { now } from '../../../kernel/sync/clock';
import { create, update } from '../../../kernel/sync/mutations';
import { byId, list, useQuery } from '../../../kernel/sync/store';
import { fileSrc } from '../../../kernel/sync/server';

/** `waiting` is part of `open`: the ones somebody of the team has to answer, the longest waiting first. */
type Filter = 'open' | 'waiting' | 'resolved';
const FILTERS = { open: 'support.open', waiting: 'support.waiting', resolved: 'support.resolved' } as const;
const NONE = { open: 'support.noneOpen', waiting: 'support.noneWaiting', resolved: 'support.noneResolved' } as const;

/** A file as the app fetches it: through `/files`, with this member's own session. */
const fileUrl = (file: ConversationFile) => `/files/${file.hash}/${encodeURIComponent(file.name)}`;

/**
 * A field added to a row after devices had copies of it arrives as nothing on
 * those devices — see `withLists` in the meetings module. Every list field here
 * is read through this, so a row synced before `files` existed is not a crash.
 */
const filesOf = (message: ConversationMessage): ConversationFile[] => (Array.isArray(message.files) ? message.files : []);

export function SupportInbox() {
  useMinute();
  const t = useT();
  const navigate = useNavigate();
  const { id } = useParams();
  const enabled = useFeature('support');
  const [filter, setFilter] = useState<Filter>('open');
  const [widgetId, setWidgetId] = useState('');
  const [hunt, setHunt] = useState('');

  const widgets = useQuery(() => list('widget').sort((a, b) => a.name.localeCompare(b.name)), []);
  const widgetName = useMemo(() => new Map(widgets.map((widget) => [widget.id, widget.name])), [widgets]);
  const terms = useMemo(() => parseTerms(hunt), [hunt]);
  const modelOn = useModelConfigured();
  const aiSwitch = useFeature('ai');
  // Read defensively: a widget synced before `assistant` existed has none.
  const answering = useMemo(() => new Set(widgets.filter((widget) => widget.assistant === 'answer').map((widget) => widget.id)), [widgets]);
  const waits = (row: Conversation) => waitsForTeam(row, answering.has(row.widget_id) && modelOn && aiSwitch && modelMayAnswer(row), now());
  const mine = useQuery(
    // `last_message_at` first: the server no longer sends a conversation nobody
    // wrote in, but a device that pulled some before that still holds them.
    () => list('conversation', (row) => !!row.last_message_at && (!widgetId || row.widget_id === widgetId)),
    [widgetId],
  );
  const waiting = mine.filter(waits);
  const conversations = (filter === 'waiting' ? waiting : mine.filter((row) => row.status === filter))
    // Who it is and where they wrote from: what somebody types to find a conversation.
    .filter((row) => !terms.length || matchesTerms(`${visitorLabel(row)} ${row.visitor_email ?? ''} ${widgetName.get(row.widget_id) ?? ''}`, terms))
    .sort((a, b) => (filter === 'waiting'
      ? waitingSince(a) - waitingSince(b)
      : (b.last_message_at ?? b.created_at) - (a.last_message_at ?? a.created_at)));
  const current = useQuery(() => (id ? list('conversation', (row) => row.id === id)[0] : undefined), [id]);

  if (!enabled) return <Empty icon="chat" title={t('support.off')} hint={t('support.offHint')} />;

  /** Which widget: in the header where there is room, over the list on a phone, whose header the three buttons fill. */
  const pick = (className: string) => widgets.length > 1 && (
    <Select inputSize="sm" className={className} value={widgetId} aria-label={t('support.widget')} onChange={(event) => setWidgetId(event.target.value)}>
      <option value="">{t('support.allWidgets')}</option>
      {widgets.map((widget) => <option key={widget.id} value={widget.id}>{widget.name}</option>)}
    </Select>
  );

  return (
    <>
      {/* The screen's header and a list at the left edge, as the pages have:
          the filters are the header's, the list is a column of rows with a
          box to find one, and the conversation takes the rest. */}
      <Header title={t('support.title')}>
        {/* Buttons rather than a tab strip: they filter one list, they do
            not switch between screens. */}
        <div className="flex gap-1" role="group" aria-label={t('support.title')}>
          {(Object.keys(FILTERS) as Filter[]).map((name) => (
            <Button key={name} size="sm" variant={filter === name ? 'secondary' : 'ghost'} aria-pressed={filter === name} onClick={() => setFilter(name)}>
              {t(FILTERS[name])}
              {name === 'waiting' && waiting.length > 0 && <span className="text-warn tabular-nums">{waiting.length}</span>}
            </Button>
          ))}
        </div>
        <span className="hide-sm">{pick('w-auto max-w-[180px]')}</span>
      </Header>
      {/* The chat's own layout classes: one column on a phone, list beside the
          conversation from 900px, and the page itself never scrolls. */}
      <div className="px-3 pb-2.5 pt-4 sm:px-6 chat">
        <aside className="chat-side" aria-label={t('support.title')}>
          {widgets.length > 0 && (
            <Input
              className="mb-1.5 w-full"
              placeholder={t('support.find')}
              aria-label={t('support.find')}
              value={hunt}
              onChange={(event) => setHunt(event.target.value)}
            />
          )}
          {widgets.length > 1 && <span className="only-sm mb-1.5 w-full">{pick('w-full')}</span>}
          {!widgets.length && (
            <p className="text-label text-muted">
              {t('support.noWidgets')} <Link className="text-accent" to="/settings?tab=widgets">{t('support.setUp')}</Link>
            </p>
          )}
          {widgets.length > 0 && !conversations.length && (
            <p className="text-label text-muted">
              {terms.length ? t('support.noneFound') : t(NONE[filter])}
            </p>
          )}
          <ul className="m-0 flex list-none flex-col p-0">
            {conversations.map((conversation) => (
              <li key={conversation.id}>
                <ConversationRow
                  conversation={conversation}
                  widget={widgets.length > 1 ? widgetName.get(conversation.widget_id) ?? '' : ''}
                  active={conversation.id === id}
                  waits={waits(conversation)}
                  onOpen={() => navigate(`/support/${conversation.id}`)}
                />
              </li>
            ))}
          </ul>
        </aside>
        <section className="chat-main">
          {current
            ? <Answer key={current.id} conversation={current} widget={widgets.find((widget) => widget.id === current.widget_id)} onBack={() => navigate('/support')} />
            : <Empty icon="chat" title={t('support.pick')} hint={t('support.pickHint')} guide="support" />}
        </section>
      </div>
    </>
  );
}

/**
 * One conversation in the list, drawn like a row of the team chat's list: who,
 * when, and what was said last — two lines, so a dozen fit without scrolling.
 * The widget is named only when there is more than one to tell apart.
 *
 * One that waits for the team says so. The last line of such a conversation is
 * the assistant's "a person will reply here", so without the mark it looked
 * like the ones that had been answered.
 */
function ConversationRow({ conversation, widget, active, waits, onOpen }: {
  conversation: Conversation; widget: string; active: boolean; waits: boolean; onOpen: () => void;
}) {
  const t = useT();
  const last = useQuery(
    () => list('conversationMessage', (row) => row.conversation_id === conversation.id)
      .sort((a, b) => b.created_at - a.created_at)[0],
    [conversation.id],
  );
  const unread = unreadByTeam(conversation);
  const me = useMe();
  const people = usePeople();
  const body = last ? (last.body || filesOf(last).map((file) => file.name).join(', ')) : '';
  // Who of us said it: it read "You:" before a colleague's answer as well.
  const name = last?.author === 'bot' ? t('support.assistantLabel')
    : last?.author === 'agent' ? (people.get(last.author_id ?? '')?.name ?? t('common.someone')).split(/\s+/)[0] : '';
  const said = !name ? body : last?.author_id === me ? `${t('support.you')} ${body}` : t('chat.quoted', { name, said: body });
  const since = waits ? t('support.waitingRow', { when: relativeTime(waitingSince(conversation)) }) : '';
  return (
    <button type="button" onClick={onOpen} aria-current={active ? 'true' : undefined} className={cn(navItem({ active }), 'chat-row', unread && 'unread')}>
      <Avatar card={false} user={{ id: conversation.visitor_id, name: visitorLabel(conversation) }} size={22} />
      <span className="chat-row-body">
        <span className="chat-row-line">
          <span className="chat-row-title truncate">{visitorLabel(conversation)}</span>
          {waits && <span data-waits className="flex-none text-warn" role="img" aria-label={since} title={since}><Icon name="alert" size={13} /></span>}
          <span className="chat-row-when">{briefWhen(conversation.last_message_at ?? conversation.created_at)}</span>
        </span>
        {(said || widget) && (
          <span className="chat-row-said truncate">{[widget, said].filter(Boolean).join(' · ')}</span>
        )}
      </span>
      {unread && <span className="size-2 flex-none rounded-full bg-accent" aria-label={t('support.unread')} />}
    </button>
  );
}

/**
 * Whether the server has a model, asked once per page.
 *
 * The workspace switch is in the session; whether a key is configured is the
 * server's to say, and `/api/config` says it without a session at all.
 */
let modelConfigured: Promise<boolean> | null = null;
function useModelConfigured(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    modelConfigured ??= api.config().then((config) => !!config.ai).catch(() => false);
    let alive = true;
    void modelConfigured.then((value) => { if (alive) setOn(value); });
    return () => { alive = false; };
  }, []);
  return on;
}

/** How often an open conversation asks whether the visitor is typing. */
const TYPING_POLL_MS = 3000;

function Answer({ conversation, widget, onBack }: { conversation: Conversation; widget?: Widget; onBack: () => void }) {
  const t = useT();
  const { locale } = useI18n();
  const words = useThreadWords();
  const me = useMe();
  const toast = useToast();
  const action = useAction();
  const openTask = useOpenTask();
  const canWrite = useCanWrite();
  const { workspaceId } = useSession();
  const members = useMemberMap();
  // Whoever answered, and not only who is still in the workspace.
  const known = usePeople();
  /*
   * Whom the conversation may be given to: everybody who can see its project.
   * The server refuses anybody else — an assignee who cannot see it was a
   * conversation that told nobody — so offering them here would be a menu of
   * names that silently bounce. A private project's members are synced to
   * whoever can see it, which the person looking at this conversation can.
   */
  const { people, invite } = useProjectPeople(conversation.project_id);
  const [typing, setTyping] = useState(false);
  const [attached, setAttached] = useState<ConversationFile[]>([]);
  // Held here rather than in the box, so a suggested reply can be put in it.
  const [draft, setDraft] = useState('');
  // The pages a suggested draft rests on, shown until it is sent or emptied:
  // the member sends it under their own name, so they can read the page first.
  const [drafted, setDrafted] = useState<{ title: string; id: string }[]>([]);
  /**
   * Who what is written goes to: changed by the member and by nothing else.
   *
   * A note used to end with the one that was sent, once the server had it, and
   * somebody already typing the second one sent that to the visitor. A fact for
   * the assistant was a grey button beside a field whose Enter goes to the
   * visitor: the first person to use it sent them the bare fact. And a field
   * that went back to the visitor once the assistant had answered did both.
   */
  const [to, setTo] = useState<'visitor' | 'team' | 'assistant'>('visitor');
  const toNow = useRef(to);
  toNow.current = to;
  const noting = to === 'team';
  const briefing = to === 'assistant';
  /** The assistant is making its answer of the fact. */
  const [giving, setGiving] = useState(false);
  const modelOn = useModelConfigured();
  const aiSwitch = useFeature('ai');
  // Read defensively: rows synced before these columns existed have neither.
  const assistant = widget?.assistant ?? 'off';
  // Read defensively: a conversation synced before `handover_by` has none, and
  // one handed over then is as quiet as it was (`modelMayAnswer`).
  const assistantAnswering = assistant === 'answer' && modelMayAnswer(conversation) && modelOn && aiSwitch;
  const canSuggest = canWrite && assistant !== 'off' && modelOn && aiSwitch;
  // Taken by a person, in a widget whose assistant answers first: it can have it back.
  const canGiveBack = canWrite && !!widget?.enabled && assistant === 'answer' && modelOn && aiSwitch && !modelMayAnswer(conversation) && conversation.status === 'open';

  const messages = useQuery(
    // Written order where the clock ties: a question and the model's answer
    // can share a millisecond.
    () => list('conversationMessage', (row) => row.conversation_id === conversation.id)
      .sort((a, b) => a.created_at - b.created_at || a.seq - b.seq),
    [conversation.id],
  );

  // Opening it is reading it, for the whole team: one person answering is
  // the team answering, so the inbox's dot goes for everybody.
  // `unread` among what it goes by: asking for a person makes it news again
  // without a line, in front of somebody who has it open.
  const unread = unreadByTeam(conversation);
  useEffect(() => {
    if (canWrite && unread && document.visibilityState === 'visible') {
      update('conversation', conversation.id, { agent_read_at: now() });
    }
  }, [conversation.id, conversation.last_message_at, unread, canWrite]);

  useEffect(() => {
    let alive = true;
    const ask = () => {
      if (document.visibilityState !== 'visible') return;
      api.get<{ visitor: boolean }>(`/api/conversations/${conversation.id}/typing`)
        .then((answer) => { if (alive) setTyping(answer.visitor); })
        .catch(() => undefined);
    };
    ask();
    const timer = window.setInterval(ask, TYPING_POLL_MS);
    return () => { alive = false; window.clearInterval(timer); };
  }, [conversation.id]);

  const said: ThreadLine[] = messages.map((message) => {
    const bot = message.author === 'bot';
    const agent = message.author === 'agent' || (!message.author && !!message.author_id);
    const author = agent ? known.get(message.author_id ?? '') : undefined;
    const sources = Array.isArray(message.sources) ? message.sources : [];
    // Read defensively: a line synced before these columns has neither.
    const sourceIds = Array.isArray(message.source_ids) ? message.source_ids : [];
    const links = Array.isArray(message.links) ? message.links : [];
    return {
      id: message.id,
      // The model writes for the team, so its lines are on the team's side,
      // marked as its own. And that side is a team: each line says who of it
      // wrote, or nobody can tell a colleague's promise from their own.
      mine: agent || bot,
      signed: true,
      author: bot ? t('support.assistantLabel') : agent ? author?.name ?? t('common.someone') : visitorLabel(conversation),
      authorId: author?.id,
      avatar: bot ? (
        <span className="grid size-[26px] flex-none place-items-center rounded-full bg-accent-soft text-accent" aria-hidden="true">
          <Icon name="sparkle" size={14} />
        </span>
      ) : agent
        ? <Avatar user={author} size={26} />
        : <Avatar card={false} user={{ id: conversation.visitor_id, name: visitorLabel(conversation) }} size={26} />,
      // Ours and the assistant's may hold a table or a chart; the visitor's
      // line stays exactly the text they typed.
      body: (agent || bot) && message.body
        ? <RichText source={message.body} tableLabel={t('insights.tableView')} copyLabel={t('action.copy')} copiedLabel={t('support.copied')} locale={locale} teamLinks={agent} linkAllow={bot ? links : undefined} />
        : message.body,
      at: message.created_at,
      // The pages an answer rests on, each a way to the page itself — by id,
      // so a page renamed since still opens.
      below: sources.length || message.rating || message.page || message.action || message.confirmed_by ? (
        <span className="mt-0.5 px-1 text-caption text-muted">
          {message.confirmed_by && `${t('support.confirmedBy', { name: known.get(message.confirmed_by)?.name ?? t('common.someone') })}${message.rating || sources.length ? ' · ' : ''}`}
          {message.page && t('support.onPage', { page: message.page })}
          {message.action && `${t(message.action.outcome !== 'done' ? 'support.actionOffered' : message.action.saves ? 'support.actionDone' : 'support.actionOpened', { action: message.action.label })}${message.rating || sources.length ? ' · ' : ''}`}
          {/* What the visitor made of the answer: the ones worth reading first. */}
          {message.rating && <span className={message.rating === 'helped' ? 'text-ok' : 'text-warn'}>{t(`support.rated_${message.rating}`)}{sources.length > 0 && ' · '}</span>}
          {sources.length > 0 && `${t('support.sources')}: `}
          {sources.map((title, at) => (
            <span key={`${title}-${at}`}>
              {at > 0 && ', '}
              {sourceIds[at] ? <Link className="underline" to={`/pages/${sourceIds[at]}`}>{title}</Link> : title}
            </span>
          ))}
        </span>
      ) : undefined,
      files: filesOf(message).map((file) => ({ key: file.hash, name: file.name, type: file.type, src: fileSrc(fileUrl(file)), width: file.width, height: file.height })),
    };
  });

  // The team's own notes stand where they were written, told apart from every
  // answer. They are on the conversation and not among its lines.
  const notes = Array.isArray(conversation.notes) ? conversation.notes : [];
  const lines = notes.length ? [...said, ...notes.map((note, at): ThreadLine => ({
    id: `note-${at}`, mine: true, signed: true, aside: true, at: note.at, authorId: note.by,
    author: `${known.get(note.by)?.name ?? t('common.someone')} · ${t('support.noteLabel')}`,
    avatar: <Avatar user={known.get(note.by)} size={26} />,
    body: note.body,
  }))].sort((a, b) => a.at - b.at) : said;

  /**
   * Not through `action`, which does one thing at a time and drops the rest: a
   * note sent while the last one, or the assistant's answer, was still on its
   * way left the field and went nowhere, without a word.
   */
  const note = async (body: string) => {
    try {
      await api.post(`/api/conversations/${conversation.id}/notes`, { body });
    } catch (error) {
      // Not lost with the request: it is long gone from the field by now.
      // And into a field that is for the team, whoever it was for by then.
      setDraft((now) => (now ? `${body}\n${now}` : body));
      setTo('team');
      toast(failure(error, t));
    }
  };
  /** What is in the field is the one fact that was missing; the assistant makes the answer of it. */
  const giveFact = async (fact: string) => {
    setTo('assistant');
    setDraft('');
    setDrafted([]);
    setGiving(true);
    try {
      await api.post(`/api/conversations/${conversation.id}/fact`, { fact });
    } catch (error) {
      setDraft((now) => (now ? `${fact}\n${now}` : fact));
      setTo((now) => (now === 'team' ? now : 'assistant'));
      toast(failure(error, t));
    } finally {
      setGiving(false);
    }
  };
  /** To the field the button is for. Not on a phone, where that opens the keyboard. */
  const toField = () => { if (SEND_ON_ENTER) requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.chat-main textarea')?.focus()); };

  const suggest = () => action.run(async () => {
    const reply = await api.post<{ answer: string; handover: boolean; sources?: string[]; source_ids?: string[]; nothing_open?: true }>(
      `/api/conversations/${conversation.id}/suggest`, {},
    );
    // They are writing to somebody else by now, and this is for the visitor.
    if (reply.answer && toNow.current !== 'visitor') return;
    if (reply.answer) {
      // Under what they have typed since, and in place of what was there before.
      setDraft((now) => (!now.trim() || now === draft ? reply.answer : `${now}\n\n${reply.answer}`));
      setDrafted((reply.sources ?? []).map((title, at) => ({ title, id: reply.source_ids?.[at] ?? '' })));
    } else toast(t(reply.nothing_open ? 'support.suggestDone' : 'support.suggestNothing'));
  });

  const write = (value: string) => {
    setDraft(value);
    if (!value.trim()) setDrafted([]);
  };

  const send = (body: string) => {
    create('conversationMessage', {
      conversation_id: conversation.id,
      body,
      files: attached,
      // The server decides both; they are here so the line is drawn on the
      // right side before the server has said so.
      author: 'agent',
      author_id: me,
    });
    setAttached([]);
    setDrafted([]);
  };

  const attach = (file: File) => action.run(async () => {
    const stored = await api.upload(workspaceId, file, file.name || 'screenshot.png');
    setAttached((files) => [...files, {
      hash: stored.hash, name: stored.name, type: stored.mime, size: stored.size,
      width: stored.width ?? null, height: stored.height ?? null,
    }]);
  });

  const resolved = conversation.status === 'resolved';
  const waitsForPerson = !resolved && (conversation.handover_by === 'model' || conversation.handover_by === 'visitor');
  const [wants, tried] = (conversation.handover_note ?? '').split('\n');
  const why = messages.reduce<HandoverReason | null>((last, message) => (message.author === 'bot' ? message.handover ?? last : last), null)
    ?? (conversation.handover_by === 'visitor' ? 'asked' : null);
  const assignee = conversation.assignee_id ? members.get(conversation.assignee_id) : undefined;
  // The task the conversation became — unless it has been deleted since, which
  // leaves nothing to open and the conversation free to become one again.
  const task = useQuery(() => byId('task', conversation.task_id), [conversation.task_id]);
  const outcome = useQuery(() => (task ? byId('state', task.state_id)?.group_key : undefined), [task]);
  // It is over, and nobody has written since: whoever asked has not heard. Said
  // here rather than sent, because "done on the board" is often not done for them.
  const untold = !!task && isDoneGroup(outcome) && !messages.some((message) =>
    message.author === 'agent' && !message.deleted_at && message.created_at > Number(task.completed_at ?? task.updated_at));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* It wraps, and what state the conversation is in has a line of its own:
          beside the name, three such facts pushed it off the screen and ran under
          the buttons on every window up to 1,440px — in exactly the
          conversations that were waiting for somebody. */}
      <header className="chat-header flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <Button variant="ghost" size="iconSm" className="min-[900px]:hidden" aria-label={t('support.back')} onClick={onBack}>
          <Icon name="chevronLeft" size={16} />
        </Button>
        <div className="min-w-0 flex-1 basis-48">
          <span className="flex min-w-0 items-center gap-1.5">
            <strong className="truncate">{visitorLabel(conversation)}</strong>
            <Chip className="h-5 flex-none px-2 leading-5" tone={conversation.verified ? 'on' : 'default'} title={t(conversation.verified ? 'support.verifiedHint' : 'support.unverifiedHint')}>
              {t(conversation.verified ? 'support.verified' : 'support.unverified')}
            </Chip>
          </span>
          <div className="truncate text-label text-muted">
            {[conversation.visitor_email, widget?.name].filter(Boolean).join(' · ')}
          </div>
        </div>
        {canWrite && (
          <div className="flex flex-none items-center gap-1">
            <MenuButton
              size="sm"
              label={t('support.assignee')}
              title={t('support.assignee')}
              search={people.length > 8}
              align="end"
              items={[
                { id: '', label: t('support.unassigned'), onSelect: () => update('conversation', conversation.id, { assignee_id: null }) },
                ...people.map((person) => ({
                  id: person.id,
                  label: person.name,
                  icon: <Avatar user={person} size={16} />,
                  onSelect: () => update('conversation', conversation.id, { assignee_id: person.id }),
                })),
                ...invite,
              ]}
            >
              {assignee ? <Avatar user={assignee} size={18} /> : <Icon name="users" size={14} />}
              <span className="hide-sm max-w-[140px] truncate">{assignee?.name ?? t('support.unassigned')}</span>
            </MenuButton>
            {task ? (
              <Button size="sm" variant="ghost" title={task.identifier ?? undefined} onClick={() => openTask({ id: task.id })}>
                <Icon name="check" size={13} /> <span className="hide-sm">{t('support.openTask')}</span>
              </Button>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                disabled={action.busy}
                title={t('support.makeTaskHint')}
                onClick={() => action.run(async () => {
                  const made = await api.post<{ task: { id: string } }>(`/api/conversations/${conversation.id}/task`, { locale });
                  toast(t('support.taskMade'));
                  openTask({ id: made.task.id });
                })}
              >
                <Icon name="plus" size={13} /> <span className="hide-sm">{t('support.makeTask')}</span>
              </Button>
            )}
            <Button
              size="sm"
              variant={resolved ? 'secondary' : 'primary'}
              aria-label={t(resolved ? 'support.reopen' : 'support.resolve')}
              title={t(resolved ? 'support.reopen' : 'support.resolve')}
              onClick={() => update('conversation', conversation.id, { status: resolved ? 'open' : 'resolved' })}
            >
              <Icon name={resolved ? 'undo' : 'check'} size={13} /> <span className="hide-sm">{t(resolved ? 'support.reopen' : 'support.resolve')}</span>
            </Button>
          </div>
        )}
        {/* For whoever picks it up: what they want, what was tried, and why it is here. */}
        {waitsForPerson && (conversation.handover_note || why) && (
          <Handover
            said={[
              [t('support.wants'), wants],
              [t('support.tried'), tried],
              [t('support.why'), why && t(`support.why_${why}`)],
            ].filter((one): one is [string, string] => !!one[1] && one[1] !== '—')}
          />
        )}
        {(assistantAnswering || waitsForPerson) && (
          <div className="flex basis-full flex-wrap items-center gap-1.5">
            {/* A person was asked for — by the model or the visitor — and the
                model answers on meanwhile: the question is still somebody's. */}
            {waitsForPerson && (
              <Chip className="h-5 leading-5" title={t('support.waitsForPersonHint')}>
                <Icon name="alert" size={12} className="text-warn" />{t('support.waitsForPerson')}
              </Chip>
            )}
            {assistantAnswering && (
              <Chip className="h-5 leading-5" tone="on" title={t('support.assistantAnsweringHint')}>{t('support.assistantAnswering')}</Chip>
            )}
          </div>
        )}
      </header>
      <Thread
        words={words}
        lines={lines}
        typing={typing ? visitorLabel(conversation) : false}
        seenAt={conversation.visitor_read_at}
        empty={<p className="text-center text-label text-muted">{t('support.emptyThread')}</p>}
      />
      {awaitsReply(conversation) && conversation.visitor_email && (
        <p className="m-0 px-4 pb-1 text-caption text-muted">{t('support.emailFallback')}</p>
      )}
      {task && untold && (
        <div className="mx-4 mb-2 flex gap-3 sm:items-center rounded border border-line bg-raised px-3 py-2 text-label">
          <Icon name={outcome === 'cancelled' ? 'close' : 'check'} size={15} className="mt-0.5 flex-none text-muted sm:mt-0" />
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2">
            <span className="min-w-0 flex-1 basis-52">
              {t(outcome === 'cancelled' ? 'support.taskDropped' : 'support.taskFinished', { task: task.identifier, name: visitorLabel(conversation) })}
            </span>
            {canWrite && !draft.trim() && (
              <Button size="sm" onClick={() => { setTo('visitor'); write(t(outcome === 'cancelled' ? 'support.tellDropped' : 'support.tellFinished')); }}>
                <Icon name="reply" size={13} /> {t('support.tell')}
              </Button>
            )}
          </div>
        </div>
      )}
      {canWrite && (
        <Composer
          words={words}
          value={draft}
          onValueChange={write}
          className={noting ? '[&_textarea]:border-dashed [&_textarea]:border-warn' : briefing ? '[&_textarea]:border-dashed [&_textarea]:border-accent' : undefined}
          onSend={noting ? note : briefing ? giveFact : send}
          onAttach={to === 'visitor' ? attach : undefined}
          status={(
            <div className="mb-1.5 flex flex-wrap items-center gap-x-2">
              <Button
                size="sm" variant={noting ? 'secondary' : 'ghost'} aria-pressed={noting}
                // Pressed again with a note in the field, it sends the note: the field would be the visitor's with the note still in it.
                // The second half of a double click says nothing of its own, here and below.
                onClick={(event) => { if (event.detail > 1) return; if (noting && draft.trim()) { setDraft(''); void note(draft.trim()); } else setTo(noting ? 'visitor' : 'team'); }}
              >
                <Icon name="note" size={13} /> {t('support.note')}
              </Button>
              {noting && (
                <MenuButton
                  size="sm" label={t('support.mention')} title={t('support.mention')} search={people.length > 8}
                  items={people.filter((person) => person.id !== me).flatMap((person) => {
                    const handle = handleFor(person, [...members.values()], { mention: true });
                    return handle ? [{ id: person.id, label: person.name, icon: <Avatar user={person} size={16} />, onSelect: () => write(`${draft}${draft && !/\s$/.test(draft) ? ' ' : ''}@${handle} `) }] : [];
                  })}
                >
                  <Icon name="users" size={13} /> {t('support.mention')}
                </MenuButton>
              )}
              {/* While it is on it stays, whatever became of the chat. */}
              {(briefing || (canSuggest && !noting && waitsForPerson && assistantAnswering)) && (
                <Button
                  size="sm" variant={briefing ? 'secondary' : 'ghost'} aria-pressed={briefing} title={t('support.giveFactHint')}
                  // With something in the field, "with this" is that.
                  onClick={(event) => { if (event.detail > 1) return; if (draft.trim()) void giveFact(draft.trim()); else { setTo(briefing ? 'visitor' : 'assistant'); toField(); } }}
                >
                  <Icon name="check" size={13} /> {t('support.giveFact')}
                </Button>
              )}
              {canSuggest && to === 'visitor' && (
                <Button size="sm" variant="ghost" disabled={action.busy} onClick={suggest}>
                  <Icon name="sparkle" size={13} /> {t('support.suggest')}
                </Button>
              )}
              {canGiveBack && (
                <Button
                  size="sm" variant="ghost" disabled={action.busy} title={t('support.giveBackHint')}
                  onClick={() => action.run(() => api.post(`/api/conversations/${conversation.id}/give-back`, {}))}
                >
                  <Icon name="undo" size={13} /> {t('support.giveBack')}
                </Button>
              )}
              {briefing && <p className="m-0 basis-full px-2 text-caption text-muted" role="status">{t(giving ? 'support.givingFact' : 'support.giveFactHint')}</p>}
              {drafted.length > 0 && (
                <span className="text-caption text-muted">
                  {t('support.draftSources')}{' '}
                  {drafted.map((page, at) => (
                    <span key={`${page.title}-${at}`}>
                      {at > 0 && ', '}
                      {page.id ? <Link className="underline" to={`/pages/${page.id}`}>{page.title}</Link> : page.title}
                    </span>
                  ))}
                </span>
              )}
            </div>
          )}
          // A note is words, and so is a fact: the picture waits for the answer it was added to.
          attached={attached.length && to === 'visitor' ? (
            <div className="flex flex-wrap gap-1.5">
              {attached.map((file) => (
                <Chip held key={file.hash} className="h-7 leading-7">
                  <Icon name="image" size={12} /> <span className="max-w-[160px] truncate">{file.name}</span>
                  <button type="button" aria-label={t('action.remove')} onClick={() => setAttached((files) => files.filter((one) => one.hash !== file.hash))}>
                    <Icon name="close" size={11} />
                  </button>
                </Chip>
              ))}
            </div>
          ) : undefined}
          onTyping={to !== 'visitor' ? undefined : (typingNow) => void api.post(`/api/conversations/${conversation.id}/typing`, { typing: typingNow }).catch(() => undefined)}
          placeholder={noting ? t('support.notePlaceholder') : briefing ? t('support.factPlaceholder') : t('support.answerPlaceholder', { name: visitorLabel(conversation) })}
        />
      )}
    </div>
  );
}

/**
 * What a question comes to the team with. One line that opens where there is no
 * room for more: on a phone the whole of it left the conversation 21 of 253
 * pixels, and pushed the field off the screen of one held sideways.
 */
function Handover({ said }: { said: [string, string][] }) {
  const [first, ...rest] = said;
  if (!first) return null;
  return (
    <details open={window.matchMedia('(min-width: 640px) and (min-height: 600px)').matches} className="group min-w-0 basis-full rounded border border-line bg-raised text-label">
      <summary className="flex cursor-pointer list-none gap-2 px-3 py-2 [&::-webkit-details-marker]:hidden">
        <span className="flex-none text-muted">{first[0]}</span>
        <span className="min-w-0 flex-1 truncate group-open:whitespace-normal">{first[1]}</span>
        <Icon name="chevronRight" size={14} className="mt-0.5 flex-none text-muted group-open:rotate-90" />
      </summary>
      {rest.length > 0 && (
        <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 px-3 pb-2">
          {rest.map(([name, value]) => <Fragment key={name}><dt className="text-muted">{name}</dt><dd className="m-0">{value}</dd></Fragment>)}
        </dl>
      )}
    </details>
  );
}
