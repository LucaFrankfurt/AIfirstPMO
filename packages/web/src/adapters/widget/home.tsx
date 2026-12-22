/**
 * The window's start page: ask, or see what others ask.
 *
 * It replaces a form. An anonymous visitor met two optional fields and a button
 * before their first word, and then an empty window — so most of what they
 * learned about the desk they were writing to was that it wanted their email.
 * Here the field is first; who is here, what is often asked and the visitor's
 * own chats stand around it. The address is asked for later, if it turns out
 * somebody has to wait (`Reach` in `talk.tsx`).
 */
import type { ReactNode } from 'react';
import { Icon } from '../../kernel/design-system/ui/icon';
import { Face, SiteMark } from './faces';
import type { WidgetWords } from './words';

/** One of the visitor's own chats, as a list shows it. */
export interface Summary {
  id: string;
  status: 'open' | 'resolved';
  created_at: number;
  last_message_at: number | null;
  said: string;
  author: 'visitor' | 'agent' | 'bot' | null;
  agent: string | null;
  unread: number;
  current: boolean;
}

/** Who is here, where the widget says so. */
export interface Team {
  here: { name: string; initials: string }[];
  reply_minutes: number | null;
}

/** How long a greeting may be and still be a heading; a longer one is read as the sentence it is. */
const HEADING_CHARS = 60;

/** How many chats the start page shows before "All chats". */
const RECENT = 2;

export function Home({ name, greeting, hours, team, questions, chats, notice, words, close, composer, onAsk, onOpen, onAll }: {
  name: string;
  greeting: string | null;
  hours: string | null;
  team: Team | null;
  questions: string[];
  chats: Summary[];
  /** Who answers first, and what they know: said before the first word. */
  notice: string;
  words: WidgetWords;
  close: ReactNode;
  composer: ReactNode;
  onAsk: (question: string) => void;
  onOpen: (chat: Summary) => void;
  onAll: () => void;
}) {
  const short = !!greeting && greeting.length <= HEADING_CHARS && !greeting.includes('\n');
  const said = chats.filter((chat) => chat.said);
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="flex-none bg-accent-soft pb-12">
        <div className="mx-auto w-full max-w-[720px] px-5">
          <header className="-me-2 flex min-h-[60px] items-center gap-2">
            <strong className="min-w-0 flex-1 truncate text-title font-bold text-accent">{name}</strong>
            {close}
          </header>
          <h1 className="m-0 text-display font-semibold leading-[1.15] tracking-[-0.022em] text-balance">{short ? greeting : words.welcome}</h1>
          {greeting && !short && <p className="m-0 mt-2.5 whitespace-pre-wrap text-title text-soft">{greeting}</p>}
          {(team || hours) && (
            <div className="mt-4 flex items-center gap-3">
              {!!team?.here.length && (
                <span className="flex flex-none">
                  {team.here.map((one, at) => (
                    <Face key={at} name={one.name} initials={one.initials} size={32} className={at ? '-ms-1 ring-2 ring-accent-soft' : 'ring-2 ring-accent-soft'} />
                  ))}
                </span>
              )}
              <p className="m-0 text-body leading-[1.4] text-soft">
                {team && <span className="block">{team.here.length ? words.here(team.here.map((one) => one.name)) : words.nobodyHere}</span>}
                <span className="block">{team?.here.length && team.reply_minutes ? words.takes(team.reply_minutes) : hours ?? (team && !team.here.length ? words.replyByEmail : '')}</span>
              </p>
            </div>
          )}
        </div>
      </div>
      <div className="-mt-8 mx-auto w-full max-w-[720px] flex-none">{composer}</div>
      <div className="mx-auto w-full max-w-[720px] flex-1 px-5 pt-5">
        {questions.length > 0 && (
          <section className="mb-5">
            <h2 className="m-0 mb-1 text-label font-semibold text-muted">{words.often}</h2>
            <ul className="m-0 list-none p-0">
              {questions.map((question) => (
                <li key={question} className="border-t border-line">
                  <button type="button" className="-mx-2 flex min-h-[46px] w-[calc(100%+16px)] items-center gap-2.5 rounded-sm px-2 py-1.5 text-start text-title hover:bg-hover" onClick={() => onAsk(question)}>
                    <span className="min-w-0 flex-1">{question}</span>
                    <Icon name="chevronRight" size={16} className="text-muted" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {said.length > 0 && (
          <section className="mb-3">
            <h2 className="m-0 mb-1 text-label font-semibold text-muted">{words.earlier}</h2>
            <ChatRows chats={said.slice(0, RECENT)} site={name} words={words} onOpen={onOpen} />
            {said.length > RECENT && (
              <button type="button" className="-mx-2 min-h-10 rounded-sm px-2 text-start text-body font-medium text-accent hover:bg-hover" onClick={onAll}>{words.allChats}</button>
            )}
          </section>
        )}
      </div>
      <p className="m-0 mx-auto w-full max-w-[720px] flex-none px-5 pb-4 pt-2 text-label leading-[1.45] text-muted">{notice}</p>
    </div>
  );
}

/** The visitor's chats, newest first: whose word was last, what it was, when, and whether they have read it. */
export function ChatRows({ chats, site, words, onOpen }: {
  chats: Summary[]; site: string; words: WidgetWords; onOpen: (chat: Summary) => void;
}) {
  return (
    <ul className="m-0 list-none p-0">
      {chats.map((chat) => (
        <li key={chat.id}>
          <button
            type="button"
            className="-mx-2 flex min-h-[52px] w-[calc(100%+16px)] items-center gap-3 rounded-sm px-2 py-1.5 text-start hover:bg-hover"
            onClick={() => onOpen(chat)}
          >
            {chat.agent ? <Face name={chat.agent} size={30} /> : <SiteMark name={site} size={30} />}
            <span className="min-w-0 flex-1">
              <span className={chat.unread ? 'block truncate text-title font-semibold' : 'block truncate text-title'}>{chat.said || words.noMessages}</span>
              <span className="block truncate text-label text-muted">
                {[chat.agent, words.brief(chat.last_message_at ?? chat.created_at), chat.status === 'resolved' ? words.done : ''].filter(Boolean).join(' · ')}
              </span>
            </span>
            {chat.unread > 0 && <span className="size-2.5 flex-none rounded-full bg-danger"><span className="sr-only">{words.unread}</span></span>}
          </button>
        </li>
      ))}
    </ul>
  );
}
