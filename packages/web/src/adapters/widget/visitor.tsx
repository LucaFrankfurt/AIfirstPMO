/**
 * A visitor's side of a support conversation.
 *
 * Everything here talks to `/w/:widget/…` on this same origin — the iframe is
 * served by Kolibri, so no CORS is opened and no cookie is read. Who the
 * visitor is comes from one of two places: the host page, which hands over a
 * token its own server signed (asked for with `postMessage` and never put in a
 * URL), or the visitor themselves on an anonymous widget, who may leave a name
 * and an address.
 *
 * The window opens on a start page (`home.tsx`): a field, what others ask, the
 * visitor's own chats. Nothing is asked of them first — the session is opened
 * by their first line, and an address is asked for once they have to wait.
 *
 * The host page and this frame talk in `kolibri-chat:*` messages: "give me a
 * token" and the answer; whether the panel is open and whether the page is a
 * dark one; how many answers are unread while it is not, and whether to show the
 * newest small, beside the button; whether to keep listening on the site's next
 * page; "close me". Never a word of the conversation: the host page has scripts
 * of its own and of others, and this frame is what they cannot read.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { SUPPORT_MESSAGE_MAX, SUPPORT_TYPING_MS, modelMayAnswer, type AnswerRating, type ConversationFile, type WidgetIdentity } from '@kolibri/shared';
import { Composer, SEND_ON_ENTER, Thread, type ThreadLine } from '../../kernel/design-system/conversation';
import { Icon } from '../../kernel/design-system/ui/icon';
import { RichText } from '../../kernel/design-system/rich-text';
import { Face, SiteMark } from './faces';
import { ChatRows, Home, type Summary, type Team } from './home';
import { ActionCard, More, Offer, PageMark, Peek, Reach, Sources, Suggestions, TalkBar, Tool, type MenuRow } from './talk';
import { siteColours } from './site';
import { hear, merge, type Line } from './lines';
import { soFar } from './so-far';
import { widgetLocale, widgetWords, type Doing } from './words';
import { Written } from './written';

interface Config {
  id: string;
  name: string;
  greeting: string | null;
  color: string | null;
  identity: WidgetIdentity;
  questions: string[];
  hours: string | null;
}

/** What the window is told before anybody is known. */
interface Opening {
  widget: Config;
  team: Team | null;
  assistant: { answers: boolean };
}

/** The conversation as the server says it, beside its lines. */
interface Thereof {
  agent_read_at: number | null;
  visitor_read_at?: number | null;
  handover_at?: number | null;
  handover_by?: string | null;
  status: string;
  reachable?: boolean;
}

type Stage = 'loading' | 'unavailable' | 'signin' | 'ready' | 'ended';
/** Where in the window they are: the start page, the conversation, or the list of all their chats. */
type View = 'home' | 'talk' | 'chats';

/** Something under the newest line gets taller: whoever read at the end of the thread still does. */
function keepingDown(change: () => void): void {
  const thread = document.querySelector('.thread');
  const below = !!thread && thread.scrollHeight - thread.scrollTop - thread.clientHeight < 48;
  change();
  if (below) requestAnimationFrame(() => requestAnimationFrame(() => thread.scrollTo({ top: thread.scrollHeight })));
}

const widgetId = decodeURIComponent(window.location.pathname.split('/')[2] ?? '');
const base = `/w/${encodeURIComponent(widgetId)}`;
const STORE = `kolibri.chat.${widgetId}`;
const framed = window.parent !== window;
/** One language for the life of the page: the visitor's browser's. */
const locale = widgetLocale();
const words = widgetWords(locale);

/** To the host page. Nothing here is a secret, so any origin may hear it — the frame decides who may hold it. */
const tell = (message: Record<string, unknown>) => {
  if (framed) window.parent.postMessage({ ...message, widget: widgetId }, '*');
};

/** What the site's page said came of an action. */
interface ActionResult { id: string; ok: boolean; message?: string }

/** Our session is over: expired, rotated away, or the conversation is gone. */
class Ended extends Error {}

async function call<T>(path: string, session = '', init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${base}${path}`, {
    ...init,
    headers: {
      ...(typeof init.body === 'string' ? { 'content-type': 'application/json' } : {}),
      ...(session ? { 'x-widget-session': session } : {}),
      ...(init.headers as Record<string, string> | undefined),
    },
  });
  if (response.status === 401) throw new Ended();
  if (!response.ok) throw new Error(`${response.status}`);
  return response.json() as Promise<T>;
}

/**
 * How long a line waits for the host's fresh token before it goes with the
 * facts the conversation already has. A guess, not a measurement: long enough
 * for a host that looks a few things up to sign it, short enough that a slow
 * or silent host costs a visitor a moment rather than their line.
 */
const FRESH_TOKEN_WAIT_MS = 3000;

/** The host page's token: asked for, and given up on after a while rather than waited for for ever. */
function askToken(wait = 15_000): Promise<string | null> {
  return new Promise((resolve) => {
    if (!framed) return resolve(null);
    const heard = (event: MessageEvent) => {
      if (event.source !== window.parent || event.data?.type !== 'kolibri-chat:token') return;
      done(typeof event.data.token === 'string' && event.data.token ? event.data.token : null);
    };
    const timer = window.setTimeout(() => done(null), wait);
    const done = (token: string | null) => {
      window.clearTimeout(timer);
      window.removeEventListener('message', heard);
      resolve(token);
    };
    window.addEventListener('message', heard);
    tell({ type: 'kolibri-chat:token-request' });
  });
}

/** An anonymous visitor's session, kept in this frame's own storage until it expires. */
function storedSession(): string {
  try {
    const kept = JSON.parse(localStorage.getItem(STORE) ?? 'null') as { session: string; expiresAt: number } | null;
    return kept && kept.expiresAt > Date.now() ? kept.session : '';
  } catch {
    return '';
  }
}

/**
 * How long the stream may take to echo the visitor's own line before the
 * window stops trusting it, and how often it then asks for the thread itself.
 *
 * The stream is the only way an answer reaches an open window, and something
 * between the visitor and the server can hold it back while letting everything
 * else through — a proxy or a scanner that waits for a response to end before
 * passing it on, and a stream never ends. Reported on 2 December 2026: a
 * question written, no "typing", no answer, and both there after a reload. The
 * echo of the visitor's own line is the test, because it always comes: on the
 * live instance it came in 0.1 s. Without it after the grace, the window asks
 * every few seconds until the stream speaks again — no "typing" that way, but
 * the answer, which is the part that matters.
 */
const STREAM_GRACE_MS = 4000;
const POLL_MS = 3000;

/**
 * How long the dots stand for a model's answer that nothing else is heard of.
 * The server gives up on its two calls after a minute each, and says so.
 */
const ANSWER_MS = 120_000;
/**
 * The dots are up before the server knows of the question, so it has to be
 * able to take them down: this long after the question arrived without the
 * word that somebody is writing, on a stream that is otherwise heard, nobody
 * is. A visitor told a moment ago that a person will reply gets no second
 * sentence for their next line, and would have looked at dots for two minutes.
 */
const NOBODY_MS = 2500;

/** How long an answer stands before it is asked whether something is still open. Chosen: long enough to read it and try. */
const QUIET_MS = 4 * 60_000;

/** Somebody who asked for less motion gets the answer when it is there, and still dots until then. */
const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** What the loader said in the address, before it could say anything else: the page this window stands on is dark, or is not. */
const askedTheme = new URLSearchParams(window.location.search).get('theme');
const startsDark = askedTheme ? askedTheme === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;

export function VisitorChat() {
  const [config, setConfig] = useState<Config | null>(null);
  const [team, setTeam] = useState<Team | null>(null);
  const [stage, setStage] = useState<Stage>('loading');
  const [view, setView] = useState<View>('home');
  /** Whether the first reading of the conversation is in, and with it where to begin. */
  const [settled, setSettled] = useState(false);
  const [session, setSession] = useState('');
  /** The same, for what runs between two drawings: a line and its picture may go in one breath. */
  const held = useRef('');
  const hold = (next: string) => { held.current = next; setSession(next); };
  /** An address the visitor's answers can go to is known. */
  const [reachable, setReachable] = useState(false);
  /** The one they just gave, to say back. */
  const [leftAt, setLeftAt] = useState('');
  const [dark, setDark] = useState(startsDark);
  const [lines, setLines] = useState<Line[]>([]);
  const [agentRead, setAgentRead] = useState<number | null>(null);
  const [agentTyping, setAgentTyping] = useState(false);
  /** What the model is at meanwhile, in a few words. */
  const [doing, setDoing] = useState('');
  /** What is written and not sent: here, so that the site can put a question in the field. */
  const [typed, setTyped] = useState('');
  /** The answer nothing has followed for a while: asked under it, once, whether something is open. */
  const [quiet, setQuiet] = useState('');
  /** The screen of the site they are on, as the site calls it, and what is often asked there. */
  const [page, setPage] = useState<{ name: string; questions: string[] } | null>(null);
  /** The one they took off the field. */
  const [leftOut, setLeftOut] = useState('');
  /** What the site has said it can do. An action it has not is not offered. */
  const [canDo, setCanDo] = useState<string[]>([]);
  /** How an action pressed here is going, by the line that offers it. */
  const [acts, setActs] = useState<Record<string, { busy?: boolean; done?: boolean; failed?: string }>>({});
  /** A question that came with being opened, until there is a chat to put it in. */
  const [handed, setHanded] = useState<{ text: string; send: boolean } | null>(null);
  /** The answer "not quite" was pressed under: what was not right about it is asked there. */
  const [doubted, setDoubted] = useState('');
  /** When the model was asked something it has not answered: the dots are up from the moment of sending. */
  const [awaiting, setAwaiting] = useState(0);
  /** What the model has written of its answer so far, under the id the answer will have. */
  const [draft, setDraft] = useState<{ id: string; text: string } | null>(null);
  /** The answer that is still appearing on the screen, though all of it is here. */
  const [appearing, setAppearing] = useState('');
  /** An answer a person's line came before: whatever else is written of it is not shown. */
  const dropped = useRef('');
  const [attached, setAttached] = useState<ConversationFile[]>([]);
  const [notice, setNotice] = useState('');
  /**
   * Whether the panel is showing. Unknown until the loader says: a frame may
   * have been put on a page quietly, to listen, and an answer read out to a
   * closed panel is an answer nobody saw.
   */
  const [open, setOpen] = useState<boolean | null>(framed ? null : true);
  /**
   * Whether the host's panel fills the screen, and whether its loader can.
   * The loader says both: it owns the panel, and a site still serving an older
   * `widget.js` from a cache has a loader that has never heard of full screen —
   * a button that did nothing there would be worse than none.
   */
  const [full, setFull] = useState(false);
  const [canExpand, setCanExpand] = useState(false);
  // Whether the host page lets the chat send it to one of its own screens
  // (`navigate` in the loader's options). Until it says so, a screen the
  // assistant names is its words.
  const [canNavigate, setCanNavigate] = useState(false);
  /** The panel is the small one beside the button: the newest answer, and nothing to do but read it. */
  const [peeking, setPeeking] = useState(false);
  /** The answer waved away; the next one shows again. */
  const dismissed = useRef('');
  const [images, setImages] = useState<Record<string, string>>({});
  /** Bumped to open the stream again after it closed for a reason that was not the session. */
  const [attempt, setAttempt] = useState(0);
  /** When the model handed over, or the visitor asked for a person. */
  const [handedOver, setHandedOver] = useState<number | null>(null);
  /**
   * Who asked: the model answers on after either the model or the visitor did,
   * until a member writes, so the notice that it answers stays while it does.
   */
  const [handedBy, setHandedBy] = useState<string | null>(null);
  // Whether a model answers first, and which of the visitor's own facts it is
  // given: said before they write (AI Act Art. 50), not discovered afterwards.
  const [assistant, setAssistant] = useState<{ answers: boolean; sees: string[] }>({ answers: false, sees: [] });
  /** Resolved by the team or by the visitor; writing on reopens it. */
  const [resolved, setResolved] = useState(false);
  /** The visitor's chats with this widget, this one among them. */
  const [earlier, setEarlier] = useState<Summary[]>([]);
  const retried = useRef(0);
  const readUpTo = useRef(0);
  const unread = useRef(0);
  /** When the stream last said anything; a line it did not echo makes it `stalled`. */
  const heardAt = useRef(0);
  /** When it last said that somebody is writing, or showed what. */
  const typedAt = useRef(0);
  const [stalled, setStalled] = useState(false);

  /** Keep an anonymous visitor's session in this frame's storage, so the next page finds the chat. */
  const keep = (opened: { session: string; expiresAt: number }) => {
    try { localStorage.setItem(STORE, JSON.stringify({ session: opened.session, expiresAt: opened.expiresAt })); } catch { /* storage refused */ }
  };

  const begin = async (widget: Config) => {
    if (widget.identity === 'anonymous') {
      const kept = storedSession();
      hold(kept);
      // Nobody known, and nobody asked: their first line opens the session.
      setSettled(!kept);
      setStage('ready');
      return;
    }
    const token = await askToken();
    if (!token) return setStage('signin');
    try {
      const opened = await call<{ session: string }>('/session', '', { method: 'POST', body: JSON.stringify({ token }) });
      hold(opened.session);
      setStage('ready');
    } catch {
      setStage('signin');
    }
  };

  /** Forget an anonymous visitor's session: over, and the next line opens a new one. */
  const forget = () => {
    try { localStorage.removeItem(STORE); } catch { /* storage refused */ }
    hold('');
    setReachable(false);
    setLeftAt('');
  };

  /** The session ran out: a signed visitor asks the host again, once; an anonymous one starts over. */
  const ended = () => {
    if (!config) return;
    if (config.identity === 'anonymous') {
      forget();
      setLines([]);
      setAttached([]);
      setResolved(false);
      setHandedOver(null);
      setHandedBy(null);
      setView('home');
      setSettled(true);
    } else if (retried.current++ < 1) {
      setStage('loading');
      void begin(config);
    } else {
      setStage('ended');
    }
  };

  const settleOpening = ({ widget, team: here, assistant: model }: Opening) => {
    setConfig(widget);
    setTeam(here ?? null);
    setAssistant((now) => ({ ...now, answers: !!model?.answers }));
  };

  useEffect(() => {
    call<Opening>('/config')
      .then((opening) => {
        settleOpening(opening);
        return begin(opening.widget);
      })
      .catch(() => setStage('unavailable'));
    // The host says whether the panel is showing; an answer that arrives while
    // it is not counts as unread there.
    const heard = (event: MessageEvent) => {
      if (event.source !== window.parent) return;
      if (event.data?.type === 'kolibri-chat:ask' && typeof event.data.text === 'string') {
        setHanded({ text: event.data.text.slice(0, SUPPORT_MESSAGE_MAX), send: !!event.data.send });
      }
      if (event.data?.type === 'kolibri-chat:action-done') actionCame.current(event.data as ActionResult);
      if (event.data?.type !== 'kolibri-chat:visibility') return;
      setPage(typeof event.data.page?.name === 'string' && event.data.page.name ? event.data.page : null);
      setCanDo(Array.isArray(event.data.actions) ? event.data.actions : []);
      setOpen(!!event.data.open);
      setPeeking(!!event.data.peek);
      if (typeof event.data.dark === 'boolean') setDark(event.data.dark);
      setFull(!!event.data.full);
      setCanExpand(!!event.data.canExpand);
      setCanNavigate(!!event.data.canNavigate);
    };
    window.addEventListener('message', heard);
    // Asked rather than waited for: the loader's own message, sent when it
    // opened the panel, may have arrived before this page was listening.
    tell({ type: 'kolibri-chat:hello' });
    // A loader from before it answered: the frame it made was always one
    // somebody had just opened.
    const assume = window.setTimeout(() => setOpen((now) => now ?? true), 1500);
    return () => {
      window.clearTimeout(assume);
      window.removeEventListener('message', heard);
    };
  }, []);

  // The page's own light or dark, and the site's colour in it.
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = dark ? 'dark' : 'light';
    const colours = siteColours(config?.color ?? null, dark);
    for (const [name, value] of Object.entries(colours)) root.style.setProperty(name, value);
    return () => { for (const name of Object.keys(colours)) root.style.removeProperty(name); };
  }, [config?.color, dark]);

  // A question the site opened the chat with. Put in the field, unless they had
  // written and sent it on the site itself — in place of the last one the site
  // put there, and never of what they are writing.
  const suggested = useRef('');
  useEffect(() => {
    if (!handed || stage !== 'ready' || !settled) return;
    setHanded(null);
    if (handed.send) void send(handed.text, []);
    else {
      const last = suggested.current;
      suggested.current = handed.text;
      setTyped((now) => (!now.trim() || now === last ? handed.text : now.includes(handed.text) ? now : `${now}\n${handed.text}`));
      // The list of chats has no field for it to stand in.
      setView((now) => (now === 'chats' ? 'home' : now));
    }
  }, [handed, stage, settled]);

  // Who is here may have changed since the panel was last open.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current && config) void call<Opening>('/config').then(settleOpening).catch(() => undefined);
    wasOpen.current = !!open;
    // Hidden, a thread cannot follow its newest line; shown again, it starts there.
    if (open) document.querySelector('.thread')?.scrollTo({ top: Number.MAX_SAFE_INTEGER });
    // The keyboard goes to the field the panel is for — not on a phone, where it would cover the page it opened on.
    if (open && SEND_ON_ENTER) document.querySelector<HTMLTextAreaElement>('textarea')?.focus();
  }, [open]);

  /** What the server says about the conversation, beside its lines. */
  const thereof = (said: Thereof) => {
    setAgentRead(said.agent_read_at);
    setHandedOver(said.handover_at ?? null);
    setHandedBy(said.handover_by ?? null);
    setResolved(said.status === 'resolved');
    setReachable(!!said.reachable);
  };

  /** Whether the visitor is looking at the conversation: an answer appears only before somebody's eyes. */
  const watching = useRef(false);
  watching.current = !!open && !peeking && view === 'talk';
  /** The answer is out, or there will be none. */
  const settle = () => {
    setAgentTyping(false);
    setAwaiting(0);
    setDraft(null);
    setDoing('');
  };

  // The thread, then the stream of what is said next.
  useEffect(() => {
    if (stage !== 'ready' || !session) return undefined;
    let source: EventSource | null = null;
    let alive = true;
    let typingTimer = 0;
    let writing = { id: '', text: '' };
    /** Heard before: said again because something about it changed — how it was rated — and nothing new to read. */
    const known = new Set<string>();
    call<{ messages: Line[]; conversation: Thereof; assistant?: { answers: boolean; sees: string[] } }>('/messages', session)
      .then((history) => {
        if (!alive) return;
        // Kept: a line of theirs still on its way. The first one opens the
        // session this is the first reading of.
        setLines((now) => history.messages.reduce(hear, now.filter((line) => line.pending || line.failed)));
        for (const line of history.messages) known.add(line.id);
        // Answered before the thread was read for the first time: the stream has
        // nothing left to say of it, and the dots stood under it for four seconds.
        if (history.messages.length && history.messages.at(-1)?.author !== 'visitor') settle();
        setAssistant(history.assistant ?? { answers: false, sees: [] });
        thereof(history.conversation);
        readUpTo.current = history.conversation.visitor_read_at ?? 0;
        if (!settled) {
          // Where they left off, if they were in the middle of something.
          setView(history.messages.length && history.conversation.status !== 'resolved' ? 'talk' : 'home');
          setSettled(true);
        }
        const after = Math.max(0, ...history.messages.map((line) => line.seq));
        source = new EventSource(`${base}/stream?session=${encodeURIComponent(session)}&after=${after}`);
        // Anything the stream says is a sign it is getting through.
        const heard = () => {
          heardAt.current = Date.now();
          setStalled(false);
        };
        for (const type of ['message', 'gone', 'read', 'handover', 'status', 'elsewhere', 'typing', 'draft']) source.addEventListener(type, heard);
        source.addEventListener('message', (event) => {
          const line = JSON.parse((event as MessageEvent).data) as Line;
          setLines((now) => hear(now, line));
          if (line.author === 'visitor' || known.has(line.id)) return;
          known.add(line.id);
          if (line.author === 'agent') dropped.current = writing.id;
          else if (!calm && watching.current && document.visibilityState === 'visible') setAppearing(line.id);
          writing = { id: '', text: '' };
          settle();
        });
        source.addEventListener('draft', (event) => {
          const said = JSON.parse((event as MessageEvent).data) as { id: string | null; from?: number; text?: string };
          if (said.id) typedAt.current = Date.now();
          writing = said.id ? { id: said.id, text: (said.id === writing.id ? writing.text.slice(0, said.from ?? 0) : '') + (said.text ?? '') } : { id: '', text: '' };
          if (!calm) setDraft(writing.id && writing.id !== dropped.current ? writing : null);
        });
        source.addEventListener('gone', (event) => {
          const { id } = JSON.parse((event as MessageEvent).data) as { id: string };
          setLines((now) => now.filter((line) => line.id !== id));
        });
        source.addEventListener('read', (event) => setAgentRead(JSON.parse((event as MessageEvent).data).agent_read_at));
        source.addEventListener('handover', (event) => {
          const said = JSON.parse((event as MessageEvent).data) as { handover_at?: number | null; handover_by?: string | null };
          setHandedOver(said.handover_at ?? null);
          setHandedBy(said.handover_by ?? null);
        });
        source.addEventListener('status', (event) => setResolved(JSON.parse((event as MessageEvent).data).status === 'resolved'));
        // The team answered in another of their chats: the list is asked again, and the dot shows.
        source.addEventListener('elsewhere', () => listChats());
        source.addEventListener('typing', (event) => {
          const said = JSON.parse((event as MessageEvent).data) as { agent: boolean; doing?: Doing | null };
          const typing = !!said.agent;
          setAgentTyping(typing);
          setDoing(words.doing(said.doing));
          if (typing) typedAt.current = Date.now();
          else setAwaiting(0);
          window.clearTimeout(typingTimer);
          if (typing) typingTimer = window.setTimeout(() => setAgentTyping(false), SUPPORT_TYPING_MS);
        });
        source.addEventListener('end', () => { source?.close(); ended(); });
        // The widget was switched off. Not the end of this session: keep it,
        // so the conversation is still theirs when the widget is back.
        source.addEventListener('closed', () => { source?.close(); setStage('unavailable'); });
        /*
         * A closed source is not proof the session is over. Leaving the page
         * closes it too, with an error — and reading that as "ended" wiped an
         * anonymous visitor's stored session on every reload. So ask: a 401 is
         * the end; anything else, including a request the unload aborted, is not.
         */
        source.onerror = () => {
          if (source?.readyState !== EventSource.CLOSED || !alive) return;
          call('/messages', session).then(
            () => { if (alive) setAttempt((n) => n + 1); },
            (error) => { if (error instanceof Ended && alive) ended(); },
          );
        };
      })
      .catch((error) => { if (error instanceof Ended) ended(); else setStage('unavailable'); });
    return () => {
      alive = false;
      window.clearTimeout(typingTimer);
      source?.close();
    };
  }, [stage, session, attempt]);

  // Asked once, a few minutes after an answer nobody said anything to. The chat
  // is closed days later without a word (`closeQuiet` on the server).
  const newest = lines[lines.length - 1];
  useEffect(() => {
    if (newest?.author !== 'bot') return undefined;
    const timer = window.setTimeout(() => {
      keepingDown(() => setQuiet(newest.id));
    }, QUIET_MS);
    return () => window.clearTimeout(timer);
  }, [newest?.id]);

  // From the start page a finished chat is followed by a new one, and a picture
  // is signed for the chat it was added in: the server would leave it out of the
  // line without a word. Taken off where they can see it.
  useEffect(() => {
    if (view === 'home' && resolved) setAttached([]);
  }, [view, resolved]);

  // Not for ever, whatever became of the question.
  useEffect(() => {
    if (!awaiting) return undefined;
    const timer = window.setTimeout(() => setAwaiting(0), ANSWER_MS);
    return () => window.clearTimeout(timer);
  }, [awaiting]);
  // An answer they turned away from is there, whole, when they come back.
  useEffect(() => { if (view !== 'talk') setAppearing(''); }, [view]);

  // A stream that did not echo the visitor's line: ask for the thread until it speaks again.
  useEffect(() => {
    if (!stalled || stage !== 'ready' || !session) return undefined;
    let alive = true;
    const poll = () => {
      call<{ messages: Line[]; conversation: Thereof }>('/messages', session)
        .then((history) => {
          if (!alive) return;
          // The answer to what they wrote last came this way: the dots have done their job.
          if (history.messages.at(-1)?.author !== 'visitor') settle();
          setLines((now) => history.messages.reduce(hear, now));
          thereof(history.conversation);
        })
        .catch((error) => { if (error instanceof Ended && alive) ended(); });
    };
    poll();
    const timer = window.setInterval(poll, POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [stalled, stage, session]);

  // Which chats this visitor has had here, so the header can offer the earlier ones.
  const listChats = () => {
    if (!session) return;
    call<{ conversations: Summary[] }>('/conversations', session)
      .then((answer) => setEarlier(answer.conversations))
      .catch(() => undefined);
  };
  useEffect(() => {
    if (stage === 'ready' && session) listChats();
    else setEarlier([]);
  }, [stage, session]);
  // Asked again whenever the panel opens: an answer may have come into an earlier chat meanwhile.
  useEffect(() => {
    if (open && stage === 'ready') listChats();
  }, [open]);

  // Read while it is on screen; counted as unread for the host's badge while it
  // is not — and the newest of them shown small, unless it was waved away.
  useEffect(() => {
    const heard = lines.filter((line) => line.author !== 'visitor');
    const newest = heard.reduce((at, line) => Math.max(at, line.created_at), 0);
    if (!newest || newest <= readUpTo.current || open === null) return;
    if (open && view === 'talk' && document.visibilityState === 'visible') {
      readUpTo.current = newest;
      unread.current = 0;
      tell({ type: 'kolibri-chat:unread', count: 0 });
      void call('/read', session, { method: 'POST', body: '{}' }).catch(() => undefined);
    } else {
      unread.current = heard.filter((line) => line.created_at > readUpTo.current).length;
      tell({ type: 'kolibri-chat:unread', count: unread.current, peek: heard[heard.length - 1].id !== dismissed.current });
    }
  }, [lines, open, view, session]);

  /**
   * Whether the loader should listen on the site's next page.
   *
   * A page load takes the frame with it, and the answer that came after it
   * went unseen until somebody pressed the button again. So a visitor who has
   * written, and whose chat is not finished, is listened for; anybody else
   * still costs the site nothing before the press.
   */
  const waitingFor = stage === 'ready' && settled && !resolved && lines.some((line) => line.author === 'visitor');
  useEffect(() => {
    if (stage === 'ready' && settled) tell({ type: 'kolibri-chat:remember', on: waitingFor });
  }, [waitingFor, stage, settled]);

  // A phone gives a conversation the whole screen and a start page a sheet.
  useEffect(() => { tell({ type: 'kolibri-chat:view', talk: view !== 'home' }); }, [view]);

  // Pictures come through this session, so they are fetched with it and shown from memory.
  // Once their line is stored: until then the server knows of no such picture in
  // the conversation, and a visitor's own was its file name until they reloaded.
  useEffect(() => {
    for (const file of lines.filter((line) => !line.pending && !line.failed).flatMap((line) => line.files)) {
      if (!file.type.startsWith('image/') || file.hash in images) continue;
      setImages((now) => ({ ...now, [file.hash]: '' }));
      fetch(`${base}/files/${file.hash}`, { headers: { 'x-widget-session': session } })
        .then((response) => (response.ok ? response.blob() : Promise.reject(new Error('missing'))))
        .then((blob) => setImages((now) => ({ ...now, [file.hash]: URL.createObjectURL(blob) })))
        .catch(() => undefined);
    }
  }, [lines, session]);

  /** Fill the host's screen, or stop. Said at once on this side; the loader says it back. */
  const expand = (on: boolean) => {
    setFull(on);
    tell({ type: 'kolibri-chat:fullscreen', on });
  };

  // Escape leaves full screen, the way every full-screen view is left. Only
  // then: on the small panel it is the site's key, not the chat's.
  useEffect(() => {
    if (!full) return;
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') expand(false);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [full]);

  /**
   * What the host knows about a signed visitor now, before the line that may
   * be answered from it: the token that opened the window is hours old by
   * then, on a host app that changes screens without reloading. Best effort —
   * no token in time, or one refused, and the line goes with what the
   * conversation had; whether the session itself still holds is for the line's
   * own post to find out.
   */
  const freshenContext = async () => {
    if (config?.identity === 'anonymous' || !session) return;
    const token = await askToken(FRESH_TOKEN_WAIT_MS);
    if (!token) return;
    await call('/context', session, { method: 'POST', body: JSON.stringify({ token }) }).catch(() => undefined);
  };

  /** The field no person sees and a program fills in; sent with the session it would open. */
  const trap = useRef<HTMLInputElement>(null);
  const opening = useRef<Promise<string> | null>(null);

  /**
   * The session to write under: the one there is, or one opened now.
   *
   * Opened by the first line — or the first picture — rather than by a form
   * before it. Once, however many ask while it is on its way.
   */
  const toWrite = async (): Promise<string> => {
    // From the start page, after the last chat was finished: a new chat, not
    // another line under "resolved".
    if (held.current && view === 'home' && resolved && lines.length) return await switchTo('/conversations', 'home') || held.current;
    if (held.current) return held.current;
    opening.current ??= call<{ session: string; expiresAt: number }>('/session', '', {
      method: 'POST', body: JSON.stringify({ website: trap.current?.value ?? '' }),
    }).then((opened) => {
      keep(opened);
      hold(opened.session);
      return opened.session;
    }).finally(() => { opening.current = null; });
    return opening.current;
  };

  const send = async (body: string, files = attached, replacing?: string, again = false): Promise<void> => {
    // A tapped question goes without the picture that waits: it stays where it is, as typed words do.
    if (files === attached) setAttached([]);
    setNotice('');
    const temp = replacing ?? `local-${Date.now()}`;
    const draw = () => setLines((now) => merge(now, {
      id: temp, author: 'visitor', agent: null, body, files, created_at: Date.now(), seq: 0, pending: true,
    }));
    const from = view;
    // A new chat clears the old one's lines, so the new line is drawn after it.
    if (from !== 'home' || !resolved) draw();
    let under: string;
    try {
      under = await toWrite();
    } catch {
      draw();
      setView('talk');
      setLines((now) => now.map((line) => (line.id === temp ? { ...line, pending: false, failed: true } : line)));
      return;
    }
    draw();
    // Writing into a resolved chat reopens it; the server does the same.
    setResolved(false);
    setView('talk');
    // Before anything is asked of anybody: the host's fresh token may take
    // seconds, and all that time their own line was the last thing that moved.
    if (modelAnswers) setAwaiting(Date.now());
    await freshenContext();
    // Taken before the post: the echo can arrive before the post has answered.
    const sentAt = Date.now();
    try {
      // `keepalive`: sent, and on to the site's next page before it has arrived.
      // A page takes its requests with it when it goes; this one is finished.
      const { message } = await call<{ message: Line }>('/messages', under, { method: 'POST', body: JSON.stringify({ body, files, page: at, actions: canDo }), keepalive: true });
      setLines((now) => merge(now.filter((line) => line.id !== temp), message));
      window.setTimeout(() => { if (heardAt.current < sentAt) setStalled(true); }, STREAM_GRACE_MS);
      window.setTimeout(() => { if (heardAt.current >= sentAt && typedAt.current < sentAt) setAwaiting(0); }, NOBODY_MS);
    } catch (error) {
      setAwaiting(0);
      if (error instanceof Ended) {
        // A session that ran out is no reason to lose what they wrote: an
        // anonymous visitor's next one asks nothing of them. The pictures were
        // signed for the conversation that is gone.
        if (config?.identity === 'anonymous' && !again) {
          forget();
          setAttached([]);
          setLines((now) => now.filter((line) => line.id === temp));
          return send(body, [], temp, true);
        }
        return ended();
      }
      setLines((now) => now.map((line) => (line.id === temp ? { ...line, pending: false, failed: true } : line)));
    }
  };

  const attach = async (file: File) => {
    setNotice('');
    try {
      const under = await toWrite();
      const response = await fetch(`${base}/files`, {
        method: 'POST',
        body: file,
        headers: {
          'content-type': file.type || 'image/png',
          'x-filename': encodeURIComponent(file.name || 'screenshot.png'),
          'x-widget-session': under,
        },
      });
      if (response.status === 401) return ended();
      if (!response.ok) throw new Error(`${response.status}`);
      // Kept whole, `sig` included: the server takes a picture into a message
      // only with the signature its upload was given, for this conversation.
      const { file: stored } = await response.json() as { file: ConversationFile & { sig: string } };
      setAttached((now) => [...now, stored]);
    } catch {
      setNotice(words.uploadFailed);
    }
  };

  /** An address for the answer, given once they have to wait for one. */
  const leave = async (email: string): Promise<boolean> => {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return false;
    try {
      await call('/contact', held.current, { method: 'POST', body: JSON.stringify({ email }) });
      setReachable(true);
      setLeftAt(email);
      return true;
    } catch (error) {
      if (error instanceof Ended) ended();
      return false;
    }
  };

  /** The visitor is done. Nothing else changes: writing again reopens it. */
  const resolve = () => {
    setResolved(true);
    void call('/resolve', session, { method: 'POST', body: '{}' }).catch((error) => {
      if (error instanceof Ended) ended();
      else setResolved(false);
    });
  };

  /** What they made of an answer. Kept on the line; that it did not arrive is nothing to trouble them with. */
  const rate = (line: Line, rating: AnswerRating) => {
    setLines((now) => now.map((one) => (one.id === line.id ? { ...one, rating } : one)));
    void call('/rate', session, { method: 'POST', body: JSON.stringify({ message: line.id, rating }) }).catch(() => undefined);
  };
  /** What was not right is said in the chat as well, in their name: that is what the assistant answers next. */
  const doubt = (line: Line, rating: 'wrong' | 'incomplete' | 'beside', clicks: number) => {
    // The second half of a double click on "not quite", which stood here a moment
    // ago. Told by the click and not by a clock, which swallowed quick single ones.
    if (clicks > 1) return;
    setDoubted('');
    rate(line, rating);
    tap({ wrong: words.saidWrong, incomplete: words.saidIncomplete, beside: words.saidBeside }[rating]);
  };
  /** What was pressed is gone with the press: the keyboard goes on in the field. Not on a phone, where that opens one. */
  const toField = () => { if (SEND_ON_ENTER) document.querySelector<HTMLTextAreaElement>('textarea')?.focus(); };
  const tap = (said: string) => { void send(said, []); toField(); };

  /** The site is asked to do what a line offers; how it went comes back by the same way. */
  const run = (line: Line) => {
    if (!line.action || acts[line.id]?.busy) return;
    // A form is not waited for: its promise may last as long as it is open, or for ever.
    setActs((now) => ({ ...now, [line.id]: { busy: line.action!.saves } }));
    tell({ type: 'kolibri-chat:action', id: line.id, name: line.action.name, opens: !line.action.saves, values: Object.fromEntries(line.action.values.map((one) => [one.key, one.value])) });
  };
  const actionCame = useRef<(result: ActionResult) => void>(() => undefined);
  actionCame.current = ({ id, ok, message }) => {
    const outcome = ok ? 'done' : 'failed';
    keepingDown(() => setActs((now) => ({ ...now, [id]: ok ? { done: true } : { failed: message ?? '' } })));
    setLines((now) => now.map((line) => (line.id === id && line.action ? { ...line, action: { ...line.action, outcome } } : line)));
    void call('/action', session, { method: 'POST', body: JSON.stringify({ message: id, outcome }) }).catch(() => undefined);
  };

  /**
   * Into another of the visitor's chats — a fresh one, or an earlier one —
   * under a session of its own. The stream and the thread follow the session;
   * an anonymous visitor's next page opens this one.
   */
  const switchTo = async (path: string, then: View): Promise<string> => {
    setNotice('');
    try {
      const opened = await call<{ session: string; expiresAt: number }>(path, held.current, { method: 'POST', body: '{}' });
      if (config?.identity === 'anonymous') keep(opened);
      setLines([]);
      settle();
      setAppearing('');
      // A picture waiting to go was signed for the conversation being left.
      setAttached([]);
      setAgentRead(null);
      setHandedOver(null);
      setHandedBy(null);
      setResolved(false);
      setView(then);
      hold(opened.session);
      return opened.session;
    } catch (error) {
      if (error instanceof Ended) ended();
      else setNotice(words.unavailable);
      return '';
    }
  };
  const openChat = (chat: Summary) => {
    if (chat.current) setView('talk');
    else void switchTo(`/conversations/${encodeURIComponent(chat.id)}/open`, 'talk');
  };

  /* ------------------------------------------------- what is being waited for */

  const asked = lines.some((line) => line.author === 'visitor');
  const answered = [...lines].reverse().find((line) => line.author !== 'visitor');
  /**
   * A person has answered since one was asked for. *Not before* the hand-over
   * and not only after it: a member who steps in unasked is the hand-over, so
   * the two are one moment — and asking for a later line left "a person will
   * answer here" standing under the person's answer.
   */
  const personCame = lines.some((line) => line.author === 'agent' && line.created_at >= (handedOver ?? 0));
  const modelAnswers = assistant.answers && modelMayAnswer({ handover_at: handedOver, handover_by: handedBy });
  const waiting = asked && !resolved && !personCame && (!!handedOver || !assistant.answers);
  /** The answer that is being written, once there is a word of it to show. */
  const growing: Line | null = draft && !lines.some((line) => line.id === draft.id) && soFar(draft.text)
    ? { id: draft.id, author: 'bot', agent: null, body: draft.text, files: [], created_at: lines[lines.length - 1]?.created_at ?? 0, seq: 0 }
    : null;
  /** Somebody is, or as good as: the model has been asked and has not begun. */
  const isTyping = !growing && !appearing && (agentTyping || (!!awaiting && modelAnswers));
  /** Nobody of the team is there: known only where the widget says who is. */
  const away = !!team && !team.here.length;
  const last = lines[lines.length - 1];
  const askPerson = () => {
    setHandedOver(Date.now());
    void call('/handover', session, { method: 'POST', body: '{}' }).catch(() => undefined);
  };

  const site = config?.name ?? '';
  /** Where they are, unless they took it off. */
  const at = page && page.name !== leftOut ? page.name : '';
  const mark = at ? <PageMark page={at} words={words} onDrop={() => { setLeftOut(at); toField(); }} /> : undefined;
  /** An answer drawn, or as much of one as has been written. */
  const rich = (line: Line, source: string, whole = false) => (
    <RichText
      source={source}
      tableLabel={words.chartTable}
      copyLabel={whole ? words.copy : undefined}
      copiedLabel={words.copied}
      locale={locale}
      teamLinks={line.author === 'agent'}
      linkAllow={line.author === 'bot' ? line.links ?? [] : undefined}
      onAppLink={line.author === 'bot' && canNavigate ? (path) => tell({ type: 'kolibri-chat:navigate', path }) : undefined}
    />
  );
  const threadLines: ThreadLine[] = [...lines, ...(growing ? [growing] : [])].flatMap((line, index): ThreadLine[] => {
    const unfinished = line === growing || line.id === appearing;
    const person = line.author === 'agent' ? line.agent ?? words.team : null;
    // The first line of a colleague's who has not spoken here yet: they came in.
    const arrives = !!person && !lines.slice(0, index).some((before) => before.author === 'agent' && before.agent === line.agent);
    // The assistant's newest answer, nobody asked for yet: did it help, or is it a person's question.
    const offers = line.author === 'bot' && line === last && !unfinished && !handedOver && !resolved;
    // To tap, under the newest line only: what was offered under an older one was passed over.
    const suggestions = line.author === 'bot' && line === last && !unfinished && !resolved ? line.suggestions ?? [] : [];
    const action = !unfinished && line.action && (canDo.includes(line.action.name) || (line.action.saves && line.action.outcome === 'done')) ? line.action : null;
    const asksBack = suggestions.length > 0 && /\?\s*$/.test(line.body);
    const sources = unfinished ? [] : line.source_links ?? (line.sources ?? []).map((title) => ({ title, url: null }));
    return [
      ...(arrives ? [{ id: `${line.id}-joined`, note: true, mine: false, at: line.created_at, body: words.joined.replace('{name}', person) }] : []),
      {
        id: line.id,
        mine: line.author === 'visitor',
        open: line.author === 'bot',
        author: line.author === 'bot' ? words.assistant : person ?? undefined,
        avatar: person ? <Face name={person} /> : <SiteMark />,
        // The team's and the assistant's lines may hold a table or a chart, and
        // the team's a link; the visitor's own stay exactly the text they typed.
        body: line.author === 'visitor' || !line.body
          ? line.body
          : unfinished
            // Which of its links stand is known when the server has read the whole: until then a link is its words.
            ? (
              <Written text={line.body} done={line !== growing} onDone={() => setAppearing('')}>
                {(shown) => rich(line, line === growing ? shown.replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, '$1') : shown)}
              </Written>
            )
            : rich(line, line.body, true),
        growing: unfinished,
        at: line.created_at,
        pending: line.pending,
        below: sources.length || offers || suggestions.length || action || line.confirmed_by ? (
          <>
            {line.confirmed_by && <p className="m-0 mt-1.5 flex items-center gap-1 text-label text-muted"><Icon name="check" size={13} />{words.confirmedBy.replace('{name}', line.confirmed_by)}</p>}
            {action && <ActionCard action={action} state={acts[line.id]} words={words} onRun={() => run(line)} />}
            {sources.length > 0 && <Sources sources={sources} words={words} />}
            {suggestions.length > 0 && doubted !== line.id && <Suggestions options={suggestions} label={words.goOn} onPick={tap} />}
            {offers && quiet === line.id && doubted !== line.id && <p className="m-0 mt-3.5 text-body" role="status">{words.anythingOpen}</p>}
            {offers && doubted !== line.id && (
              <div className="mt-2.5 flex flex-wrap gap-2">
                {!asksBack && <Offer onClick={() => { rate(line, 'helped'); resolve(); toField(); }}>{words.helped}</Offer>}
                {!asksBack && <Offer onClick={() => keepingDown(() => setDoubted(line.id))}>{words.notQuite}</Offer>}
                <Offer onClick={() => { askPerson(); toField(); }}>{words.person}</Offer>
              </div>
            )}
            {offers && doubted === line.id && (
              <div role="group" aria-label={words.whatWasIt} className="mt-2.5 flex flex-wrap items-center gap-2">
                <span className="w-full text-label text-muted">{words.whatWasIt}</span>
                {(['wrong', 'incomplete', 'beside'] as const).map((rating) => (
                  <Offer key={rating} autoFocus={rating === 'wrong'} onClick={(event) => doubt(line, rating, event.detail)}>{words[rating]}</Offer>
                ))}
                <Offer onClick={() => { setDoubted(''); askPerson(); toField(); }}>{words.person}</Offer>
              </div>
            )}
          </>
        ) : undefined,
        failed: line.failed ? (
          <button type="button" className="underline" onClick={() => void send(line.body, line.files, line.id)}>
            {words.sendFailed} {words.retry}
          </button>
        ) : undefined,
        // Under an answer, so once it is all there: like its sources.
        files: unfinished ? [] : line.files.map((file) => ({
          key: file.hash, name: file.name, type: file.type, src: images[file.hash] || null, width: file.width, height: file.height,
        })),
      },
    ];
  });

  const person = answered?.author === 'agent' ? answered.agent ?? words.team : null;
  const notice1 = assistant.answers
    ? [words.aiNotice, assistant.sees.length ? words.aiSees.replace('{fields}', assistant.sees.join(', ')) : '', words.aiPictures].filter(Boolean).join(' ')
    : words.replyByEmail;
  const closer = framed && <Tool icon="chevronDown" label={words.close} onClick={() => tell({ type: 'kolibri-chat:close' })} />;
  const more: MenuRow[] = [
    ...(asked && !resolved ? [{ label: words.resolve, icon: 'check' as const, run: resolve }] : []),
    ...(framed && canExpand ? [{ label: full ? words.collapse : words.expand, icon: full ? 'collapse' as const : 'expand' as const, run: () => expand(!full) }] : []),
  ];
  const pictures = attached.length ? (
    <div className="flex flex-wrap gap-1.5 text-label text-muted">
      {attached.map((file) => (
        <span key={file.hash} className="inline-flex items-center gap-1 rounded-sm border border-line px-2 py-0.5">
          <Icon name="image" size={12} /> <span className="max-w-[160px] truncate">{file.name}</span>
        </span>
      ))}
    </div>
  ) : undefined;
  const typing = (now: boolean) => {
    if (session) void call('/typing', session, { method: 'POST', body: JSON.stringify({ typing: now }) }).catch(() => undefined);
  };
  const troubled = notice && <p className="m-0 px-5 pb-1 text-label text-danger" role="alert">{notice}</p>;
  /** Nothing to talk in yet, or no more: said under the site's name, with the way out. */
  const alone = (said: string) => (
    <>
      <header className="flex min-h-[60px] flex-none items-center gap-2 ps-5 pe-3">
        <strong className="min-w-0 flex-1 truncate text-title font-bold text-accent">{site}</strong>
        {closer}
      </header>
      <Middle>{said}</Middle>
    </>
  );

  return (
    <>
    {peeking && answered && (
      <Peek
        line={answered} words={words}
        onRead={() => { setView('talk'); tell({ type: 'kolibri-chat:open' }); }}
        onDismiss={() => { dismissed.current = answered.id; tell({ type: 'kolibri-chat:dismiss' }); }}
      />
    )}
    {/* Kept while the small one shows, with whatever is half written in it. */}
    <main className={peeking ? 'hidden' : 'flex h-full flex-col bg-bg text-title text-fg'}>
      {/* A program filling in every input it finds fills in this one too, and the server turns it away. */}
      <input
        ref={trap} type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" defaultValue=""
        style={{ position: 'absolute', left: '-10000px', width: 200 }}
      />
      {stage === 'loading' && alone(words.connecting)}
      {stage === 'ready' && !settled && alone(words.connecting)}
      {stage === 'unavailable' && alone(words.unavailable)}
      {stage === 'signin' && alone(words.notSignedIn)}
      {stage === 'ended' && alone(words.ended)}

      {stage === 'ready' && settled && view === 'home' && config && (
        <Home
          name={site}
          greeting={config.greeting}
          hours={config.hours ?? null}
          team={team}
          questions={page?.questions.length ? page.questions : config.questions ?? []}
          chats={earlier}
          notice={notice1}
          words={words}
          close={closer}
          onAsk={(question) => void send(question, [])}
          onOpen={openChat}
          onAll={() => setView('chats')}
          composer={(
            <>
              {troubled}
              <Composer
                words={words}
                inside="card"
                className="border-t-0 bg-transparent px-4 pt-0 pb-0"
                placeholder={words.askHere}
                status={mark}
                value={typed}
                onValueChange={setTyped}
                autoFocus={SEND_ON_ENTER}
                onSend={(body) => send(body)}
                onAttach={(file) => void attach(file)}
                attached={pictures}
              />
            </>
          )}
        />
      )}

      {stage === 'ready' && settled && view === 'chats' && (
        <>
          <header className="flex-none border-b border-line">
            <div className="mx-auto flex min-h-[60px] w-full max-w-[720px] items-center gap-1 py-2 pe-3 ps-1.5">
              <Tool icon="chevronLeft" label={words.home} onClick={() => setView('home')} />
              <h1 className="m-0 min-w-0 flex-1 truncate text-title font-semibold">{words.earlier}</h1>
              {closer}
            </div>
          </header>
          <div className="mx-auto min-h-0 w-full max-w-[720px] flex-1 overflow-y-auto px-5 py-2">
            <ChatRows chats={earlier} words={words} onOpen={openChat} />
          </div>
        </>
      )}

      {stage === 'ready' && settled && view === 'talk' && (
        <>
          <TalkBar
            site={site} person={modelAnswers ? null : person} assistant={!waiting && (modelAnswers || answered?.author === 'bot')} team={team} hours={config?.hours ?? null} words={words}
            onBack={() => { listChats(); setView('home'); }}
          >
            <More rows={more} label={words.more} />
            {closer}
          </TalkBar>
          <Thread
            words={words}
            quiet
            lines={threadLines}
            typing={isTyping && (modelAnswers ? words.assistant : person ?? words.team)}
            typingFace={person && !modelAnswers ? <Face name={person} /> : <SiteMark />}
            typingSays={modelAnswers ? doing : undefined}
            typingOpen={modelAnswers}
            seenAt={agentRead}
            after={(waiting || resolved) && (
              <>
                {/* Said, not left to be guessed from silence. */}
                {waiting && !away && <p className="thread-note">{words.personComing}</p>}
                {waiting && config?.identity === 'anonymous' && !reachable && (
                  <Reach away={away} hours={config.hours ?? null} words={words} onLeave={leave} />
                )}
                {waiting && away && reachable && <p className="thread-note">{[words.nobodyHere, config?.hours].filter(Boolean).join(' ')}</p>}
                {waiting && leftAt && <p className="thread-note">{words.goesTo.replace('{email}', leftAt)}</p>}
                {/* Resolved, by the team or by them. Writing on reopens it; a new chat starts clean. */}
                {resolved && (
                  <div className="mt-6 flex flex-col items-center gap-3 pb-2 text-center" role="status">
                    <span className="inline-flex size-9 items-center justify-center rounded-full bg-accent-soft text-accent"><Icon name="check" size={18} /></span>
                    <p className="m-0 text-balance text-title text-soft">{words.resolvedNotice}</p>
                    <Offer onClick={() => { listChats(); setView('home'); }}>{words.newChat}</Offer>
                  </div>
                )}
              </>
            )}
          />
          {troubled}
          <Composer
            words={words}
            inside="row"
            className="mx-auto w-full max-w-[720px] border-t-0 px-3.5 pt-1"
            autoFocus={SEND_ON_ENTER}
            status={mark}
            value={typed}
            onValueChange={setTyped}
            onSend={(body) => send(body)}
            onAttach={(file) => void attach(file)}
            onTyping={typing}
            attached={pictures}
          />
        </>
      )}
    </main>
    </>
  );
}

function Middle({ children }: { children: ReactNode }) {
  return <div className="flex flex-1 items-center justify-center p-6 text-center text-body text-muted">{children}</div>;
}
