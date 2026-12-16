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
 * The host page and this frame say four things to each other, all as
 * `kolibri-chat:*` messages: "give me a token" and the answer, whether the
 * panel is open, how many answers are unread while it is not, and "close me".
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { SUPPORT_TYPING_MS, modelMayAnswer, type ConversationFile, type WidgetIdentity } from '@kolibri/shared';
import { Composer, Thread, type ThreadLine } from '../../kernel/design-system/conversation';
import { Icon } from '../../kernel/design-system/ui/icon';
import { Button } from '../../kernel/design-system/ui/button';
import { Input } from '../../kernel/design-system/ui/field';
import { RichText } from '../../kernel/design-system/rich-text';
import { widgetLocale, widgetWords } from './words';

interface Config {
  id: string;
  name: string;
  greeting: string | null;
  color: string | null;
  identity: WidgetIdentity;
}

interface Line {
  id: string;
  author: 'visitor' | 'agent' | 'bot';
  agent: string | null;
  body: string;
  files: ConversationFile[];
  /** The knowledge pages a model's answer rests on, by title. */
  sources?: string[];
  /** The same pages, each with where the visitor can read it — none where it has no public address. */
  source_links?: { title: string; url: string | null }[];
  /** The addresses a model's line may link to, checked by the server; nothing else in it is a link. */
  links?: string[];
  created_at: number;
  seq: number;
  pending?: boolean;
  failed?: boolean;
}

type Stage = 'loading' | 'unavailable' | 'signin' | 'introduce' | 'ready' | 'ended';

/** One of the visitor's own chats, as the list of earlier ones shows it. */
interface Summary {
  id: string;
  status: 'open' | 'resolved';
  created_at: number;
  last_message_at: number | null;
  said: string;
  unread: number;
  current: boolean;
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
 * Black or white, whichever has more contrast on the site's colour.
 *
 * Compared, not cut at a guess: the cut used to be at luminance 0.4, which put
 * white on a mid red (#e5383b) at 4.2:1 — below what text needs — where black
 * reads at 5:1. Pure black and white, because whichever wins then clears 4.5:1
 * on every colour there is.
 */
function inkFor(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05;
  return light / 0.05 > 1.05 / light ? '#000000' : '#ffffff';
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

const merge = (lines: Line[], line: Line): Line[] =>
  [...lines.filter((one) => one.id !== line.id), line].sort((a, b) => a.created_at - b.created_at || a.seq - b.seq);

export function VisitorChat() {
  const [config, setConfig] = useState<Config | null>(null);
  const [stage, setStage] = useState<Stage>('loading');
  const [session, setSession] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [agentRead, setAgentRead] = useState<number | null>(null);
  const [agentTyping, setAgentTyping] = useState(false);
  const [attached, setAttached] = useState<ConversationFile[]>([]);
  const [notice, setNotice] = useState('');
  const [open, setOpen] = useState(true);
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
  /** The visitor's chats with this widget, this one among them; the list shows when `browsing`. */
  const [earlier, setEarlier] = useState<Summary[]>([]);
  const [browsing, setBrowsing] = useState(false);
  const retried = useRef(0);
  const readUpTo = useRef(0);
  const unread = useRef(0);
  /** When the stream last said anything; a line it did not echo makes it `stalled`. */
  const heardAt = useRef(0);
  const [stalled, setStalled] = useState(false);

  /** Keep an anonymous visitor's session in this frame's storage, so the next page finds the chat. */
  const keep = (opened: { session: string; expiresAt: number }) => {
    try { localStorage.setItem(STORE, JSON.stringify({ session: opened.session, expiresAt: opened.expiresAt })); } catch { /* storage refused */ }
  };

  const begin = async (widget: Config) => {
    if (widget.identity === 'anonymous') {
      const kept = storedSession();
      setSession(kept);
      setStage(kept ? 'ready' : 'introduce');
      return;
    }
    const token = await askToken();
    if (!token) return setStage('signin');
    try {
      const opened = await call<{ session: string }>('/session', '', { method: 'POST', body: JSON.stringify({ token }) });
      setSession(opened.session);
      setStage('ready');
    } catch {
      setStage('signin');
    }
  };

  /** The session ran out: a signed visitor asks the host again, once; an anonymous one starts over. */
  const ended = () => {
    if (!config) return;
    if (config.identity === 'anonymous') {
      try { localStorage.removeItem(STORE); } catch { /* storage refused */ }
      setSession('');
      setStage('introduce');
    } else if (retried.current++ < 1) {
      setStage('loading');
      void begin(config);
    } else {
      setStage('ended');
    }
  };

  useEffect(() => {
    call<{ widget: Config }>('/config')
      .then(({ widget }) => {
        setConfig(widget);
        return begin(widget);
      })
      .catch(() => setStage('unavailable'));
    // The host says whether the panel is showing; an answer that arrives while
    // it is not counts as unread there.
    const heard = (event: MessageEvent) => {
      if (event.source !== window.parent || event.data?.type !== 'kolibri-chat:visibility') return;
      setOpen(!!event.data.open);
      setFull(!!event.data.full);
      setCanExpand(!!event.data.canExpand);
      setCanNavigate(!!event.data.canNavigate);
    };
    window.addEventListener('message', heard);
    // Asked rather than waited for: the loader's own message, sent when it
    // opened the panel, may have arrived before this page was listening.
    tell({ type: 'kolibri-chat:hello' });
    return () => window.removeEventListener('message', heard);
  }, []);

  // The thread, then the stream of what is said next.
  useEffect(() => {
    if (stage !== 'ready' || !session) return undefined;
    let source: EventSource | null = null;
    let alive = true;
    let typingTimer = 0;
    call<{
      messages: Line[];
      conversation: { agent_read_at: number | null; handover_at?: number | null; handover_by?: string | null; status: string };
      assistant?: { answers: boolean; sees: string[] };
    }>('/messages', session)
      .then((history) => {
        if (!alive) return;
        setLines(history.messages);
        setAssistant(history.assistant ?? { answers: false, sees: [] });
        setAgentRead(history.conversation.agent_read_at);
        setHandedOver(history.conversation.handover_at ?? null);
        setHandedBy(history.conversation.handover_by ?? null);
        setResolved(history.conversation.status === 'resolved');
        readUpTo.current = Math.max(readUpTo.current, ...history.messages.map((line) => line.created_at), 0);
        const after = Math.max(0, ...history.messages.map((line) => line.seq));
        source = new EventSource(`${base}/stream?session=${encodeURIComponent(session)}&after=${after}`);
        // Anything the stream says is a sign it is getting through.
        const heard = () => {
          heardAt.current = Date.now();
          setStalled(false);
        };
        for (const type of ['message', 'gone', 'read', 'handover', 'status', 'elsewhere', 'typing']) source.addEventListener(type, heard);
        source.addEventListener('message', (event) => {
          const line = JSON.parse((event as MessageEvent).data) as Line;
          // The visitor's own line can come back on the stream before the post
          // that sent it has answered. It replaces the pending copy here, or the
          // window shows it twice until the answer arrives.
          setLines((now) => merge(
            line.author === 'visitor' ? now.filter((one) => !(one.pending && one.body === line.body)) : now,
            line,
          ));
          if (line.author !== 'visitor') setAgentTyping(false);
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
          const typing = !!JSON.parse((event as MessageEvent).data).agent;
          setAgentTyping(typing);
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

  // A stream that did not echo the visitor's line: ask for the thread until it speaks again.
  useEffect(() => {
    if (!stalled || stage !== 'ready' || !session) return undefined;
    let alive = true;
    const poll = () => {
      call<{
        messages: Line[];
        conversation: { agent_read_at: number | null; handover_at?: number | null; handover_by?: string | null; status: string };
      }>('/messages', session)
        .then((history) => {
          if (!alive) return;
          setLines((now) => history.messages.reduce(merge, now));
          setAgentRead(history.conversation.agent_read_at);
          setHandedOver(history.conversation.handover_at ?? null);
          setHandedBy(history.conversation.handover_by ?? null);
          setResolved(history.conversation.status === 'resolved');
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

  // Read while it is on screen; counted as unread for the host's badge while it is not.
  useEffect(() => {
    const newest = lines.filter((line) => line.author !== 'visitor').reduce((at, line) => Math.max(at, line.created_at), 0);
    if (!newest || newest <= readUpTo.current) return;
    if (open && document.visibilityState === 'visible') {
      readUpTo.current = newest;
      unread.current = 0;
      tell({ type: 'kolibri-chat:unread', count: 0 });
      void call('/read', session, { method: 'POST', body: '{}' }).catch(() => undefined);
    } else {
      unread.current = lines.filter((line) => line.author !== 'visitor' && line.created_at > readUpTo.current).length;
      tell({ type: 'kolibri-chat:unread', count: unread.current });
    }
  }, [lines, open, session]);

  // Pictures come through this session, so they are fetched with it and shown from memory.
  useEffect(() => {
    for (const file of lines.flatMap((line) => line.files)) {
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

  const send = async (body: string, files = attached, replacing?: string) => {
    setAttached([]);
    setNotice('');
    // Writing into a resolved chat reopens it; the server does the same.
    setResolved(false);
    const temp = replacing ?? `local-${Date.now()}`;
    setLines((now) => merge(now, { id: temp, author: 'visitor', agent: null, body, files, created_at: Date.now(), seq: 0, pending: true }));
    await freshenContext();
    // Taken before the post: the echo can arrive before the post has answered.
    const sentAt = Date.now();
    try {
      const { message } = await call<{ message: Line }>('/messages', session, { method: 'POST', body: JSON.stringify({ body, files }) });
      setLines((now) => merge(now.filter((line) => line.id !== temp), message));
      window.setTimeout(() => { if (heardAt.current < sentAt) setStalled(true); }, STREAM_GRACE_MS);
    } catch (error) {
      if (error instanceof Ended) return ended();
      setLines((now) => now.map((line) => (line.id === temp ? { ...line, pending: false, failed: true } : line)));
    }
  };

  const attach = async (file: File) => {
    setNotice('');
    try {
      const response = await fetch(`${base}/files`, {
        method: 'POST',
        body: file,
        headers: {
          'content-type': file.type || 'image/png',
          'x-filename': encodeURIComponent(file.name || 'screenshot.png'),
          'x-widget-session': session,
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

  /** The visitor is done. Nothing else changes: writing again reopens it. */
  const resolve = () => {
    setResolved(true);
    void call('/resolve', session, { method: 'POST', body: '{}' }).catch((error) => {
      if (error instanceof Ended) ended();
      else setResolved(false);
    });
  };

  /**
   * Into another of the visitor's chats — a fresh one, or an earlier one —
   * under a session of its own. The stream and the thread follow the session;
   * an anonymous visitor's next page opens this one.
   */
  const switchTo = async (path: string) => {
    setNotice('');
    try {
      const opened = await call<{ session: string; expiresAt: number }>(path, session, { method: 'POST', body: '{}' });
      if (config?.identity === 'anonymous') keep(opened);
      setLines([]);
      // A picture waiting to go was signed for the conversation being left.
      setAttached([]);
      setAgentRead(null);
      setHandedOver(null);
      setResolved(false);
      setBrowsing(false);
      setSession(opened.session);
    } catch (error) {
      if (error instanceof Ended) ended();
      else setNotice(words.unavailable);
    }
  };
  const startOver = () => switchTo('/conversations');
  const others = earlier.filter((chat) => !chat.current);

  const accent = config?.color ?? null;
  // The site's colour on the send button, the header and the visitor's own lines.
  const ink = accent ? inkFor(accent) : '';
  const style = (accent ? {
    '--thread-accent': accent,
    '--thread-accent-fg': ink,
    '--thread-mine-bg': accent,
    '--thread-mine-fg': ink,
    '--thread-mine-meta': ink === '#ffffff' ? 'rgb(255 255 255 / 75%)' : 'rgb(0 0 0 / 60%)',
  } : {}) as CSSProperties;

  const threadLines: ThreadLine[] = [
    ...(config?.greeting || stage === 'ready' ? [{
      id: 'greeting',
      mine: false,
      author: config?.name,
      avatar: <TeamMark />,
      body: config?.greeting || words.welcome,
      at: lines[0]?.created_at ?? Date.now(),
    }] : []),
    ...lines.map((line): ThreadLine => ({
      id: line.id,
      mine: line.author === 'visitor',
      author: line.author === 'bot' ? words.assistant : (line.agent ?? words.team),
      avatar: <TeamMark />,
      // The team's and the assistant's lines may hold a table or a chart, and
      // the team's a link; the visitor's own stay exactly the text they typed.
      body: line.author === 'visitor' || !line.body
        ? line.body
        : (
          <RichText
            source={line.body}
            tableLabel={words.chartTable}
            locale={locale}
            teamLinks={line.author === 'agent'}
            linkAllow={line.author === 'bot' ? line.links : undefined}
            onAppLink={line.author === 'bot' && canNavigate ? (path) => tell({ type: 'kolibri-chat:navigate', path }) : undefined}
          />
        ),
      at: line.created_at,
      pending: line.pending,
      below: line.sources?.length
        ? <span className="mt-0.5 px-1 text-caption text-muted">{words.sources}: <Sources line={line} /></span>
        : undefined,
      failed: line.failed ? (
        <button type="button" className="underline" onClick={() => void send(line.body, line.files, line.id)}>
          {words.sendFailed} {words.retry}
        </button>
      ) : undefined,
      files: line.files.map((file) => ({
        key: file.hash, name: file.name, type: file.type, src: images[file.hash] || null, width: file.width, height: file.height,
      })),
    })),
  ];

  return (
    <div className="flex h-full flex-col bg-bg" style={style}>
      <header
        className="flex flex-none items-center gap-2 px-4 py-3"
        style={{ background: 'var(--thread-accent, var(--accent))', color: 'var(--thread-accent-fg, var(--accent-fg))' }}
      >
        <strong className="min-w-0 flex-1 truncate text-title">{config?.name ?? ''}</strong>
        {stage === 'ready' && others.length > 0 && !browsing && (
          <button
            type="button"
            className="relative inline-flex size-8 items-center justify-center rounded-full hover:bg-black/10"
            aria-label={words.earlier}
            title={words.earlier}
            onClick={() => { listChats(); setBrowsing(true); }}
          >
            <Icon name="clock" size={16} />
            {/* An answer in an earlier chat would otherwise reach them only by email. */}
            {others.some((chat) => chat.unread > 0) && (
              <span className="absolute right-1 top-1 size-2 rounded-full bg-danger ring-2 ring-white" />
            )}
          </button>
        )}
        {stage === 'ready' && !browsing && !resolved && lines.length > 0 && (
          <button
            type="button"
            className="inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-label font-medium hover:bg-black/10"
            title={words.resolve}
            onClick={resolve}
          >
            <Icon name="check" size={14} /> {words.done}
          </button>
        )}
        {framed && canExpand && (
          <button
            type="button"
            className="inline-flex size-8 items-center justify-center rounded-full hover:bg-black/10"
            aria-label={full ? words.collapse : words.expand}
            aria-pressed={full}
            title={full ? words.collapse : words.expand}
            onClick={() => expand(!full)}
          >
            <Icon name={full ? 'collapse' : 'expand'} size={16} />
          </button>
        )}
        {framed && (
          <button
            type="button"
            className="inline-flex size-8 items-center justify-center rounded-full hover:bg-black/10"
            aria-label={words.close}
            title={words.close}
            onClick={() => tell({ type: 'kolibri-chat:close' })}
          >
            <Icon name="close" size={16} />
          </button>
        )}
      </header>

      <main className="flex min-h-0 flex-1 flex-col">
      {stage === 'loading' && <Middle>{words.connecting}</Middle>}
      {stage === 'unavailable' && <Middle>{words.unavailable}</Middle>}
      {stage === 'signin' && <Middle>{words.notSignedIn}</Middle>}
      {stage === 'ended' && <Middle>{words.ended}</Middle>}
      {stage === 'introduce' && config && (
        <Introduce
          greeting={config.greeting || words.welcome}
          onStart={async (values) => {
            const opened = await call<{ session: string; expiresAt: number }>('/session', '', { method: 'POST', body: JSON.stringify(values) });
            keep(opened);
            setSession(opened.session);
            setStage('ready');
          }}
        />
      )}
      {stage === 'ready' && browsing && (
        <Chats chats={earlier} onBack={() => setBrowsing(false)} onOpen={(chat) => void (chat.current ? setBrowsing(false) : switchTo(`/conversations/${encodeURIComponent(chat.id)}/open`))} />
      )}
      {stage === 'ready' && !browsing && (
        <>
          {assistant.answers && modelMayAnswer({ handover_at: handedOver, handover_by: handedBy }) && (
            <p className="m-0 px-4 pt-2 text-center text-label text-muted" role="note">
              {words.aiNotice}
              {assistant.sees.length > 0 && ` ${words.aiSees.replace('{fields}', assistant.sees.join(', '))}`}
            </p>
          )}
          <Thread words={words} lines={threadLines} typing={agentTyping ? words.team : false} seenAt={agentRead} />
          {/* While the model is answering, a person is one click away; once one
              is coming, the visitor is told rather than left to wonder. */}
          {!handedOver && lines.some((line) => line.author === 'bot') && (
            <div className="flex justify-center pb-1">
              <button
                type="button"
                className="rounded-full border border-line px-3 py-1 text-label text-soft hover:bg-hover"
                onClick={() => {
                  setHandedOver(Date.now());
                  void call('/handover', session, { method: 'POST', body: '{}' }).catch(() => undefined);
                }}
              >
                {words.person}
              </button>
            </div>
          )}
          {!!handedOver && !lines.some((line) => line.author === 'agent' && line.created_at > handedOver) && lines.some((line) => line.author === 'bot') && (
            <p className="m-0 px-4 pb-1 text-center text-label text-muted">{words.personComing}</p>
          )}
          {/* Resolved — by the team or by the visitor — is said, not left to be
              guessed from silence. Writing on reopens it; a new chat starts clean. */}
          {resolved && (
            <div className="mx-3 mb-1.5 flex flex-col items-center gap-2 rounded border border-line bg-raised px-3 py-2.5 text-center" role="status">
              <p className="m-0 text-label text-soft">{words.resolvedNotice}</p>
              <button
                type="button"
                className="rounded-full px-3 py-1 text-label font-medium"
                style={{ background: 'var(--thread-accent, var(--accent))', color: 'var(--thread-accent-fg, var(--accent-fg))' }}
                onClick={() => void startOver()}
              >
                {words.newChat}
              </button>
            </div>
          )}
          {notice && <p className="m-0 px-4 pb-1 text-label text-danger">{notice}</p>}
          <Composer
            words={words}
            autoFocus
            onSend={(body) => send(body)}
            onAttach={(file) => void attach(file)}
            onTyping={(typing) => void call('/typing', session, { method: 'POST', body: JSON.stringify({ typing }) }).catch(() => undefined)}
            attached={attached.length ? (
              <div className="flex flex-wrap gap-1.5 text-label text-muted">
                {attached.map((file) => (
                  <span key={file.hash} className="inline-flex items-center gap-1 rounded-full border border-line px-2 py-0.5">
                    <Icon name="image" size={12} /> <span className="max-w-[160px] truncate">{file.name}</span>
                  </span>
                ))}
              </div>
            ) : undefined}
          />
        </>
      )}
      </main>
    </div>
  );
}

/** The visitor's chats with this widget, newest first: when, the last thing said, done or open, unread. */
function Chats({ chats, onBack, onOpen }: { chats: Summary[]; onBack: () => void; onOpen: (chat: Summary) => void }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <button type="button" className="flex flex-none items-center gap-1.5 border-b border-line px-4 py-2.5 text-left text-body text-soft hover:bg-hover" onClick={onBack}>
        <Icon name="chevronLeft" size={14} /> {words.back}
      </button>
      <ul className="m-0 flex-1 list-none overflow-y-auto p-2">
        {chats.map((chat) => (
          <li key={chat.id}>
            <button
              type="button"
              aria-current={chat.current ? 'true' : undefined}
              className="flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-hover aria-[current=true]:bg-active"
              onClick={() => onOpen(chat)}
            >
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex items-center gap-2 text-label text-muted">
                  <span className="min-w-0 flex-1 truncate">{chat.current ? words.thisChat : words.exact(chat.last_message_at ?? chat.created_at)}</span>
                  <span className="flex-none">{chat.status === 'resolved' ? words.done : words.stillOpen}</span>
                </span>
                <span className={chat.unread ? 'truncate text-body font-semibold text-fg' : 'truncate text-body text-soft'}>
                  {chat.said || words.noMessages}
                </span>
              </span>
              {chat.unread > 0 && (
                <span className="mt-1.5 size-2 flex-none rounded-full bg-danger"><span className="sr-only">{words.unread}</span></span>
              )}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Middle({ children }: { children: ReactNode }) {
  return <div className="flex flex-1 items-center justify-center p-6 text-center text-body text-muted">{children}</div>;
}

/** The team's face on its lines: the widget's colour, a chat mark. */
function TeamMark() {
  return (
    <span
      className="inline-flex size-7 items-center justify-center rounded-full"
      style={{ background: 'var(--thread-accent, var(--accent))', color: 'var(--thread-accent-fg, var(--accent-fg))' }}
    >
      <Icon name="chat" size={14} />
    </span>
  );
}

/**
 * An anonymous visitor, before the first word: a name and an address, both
 * optional, and a field no person can see. A program filling in every input
 * it finds fills in that one too, and the server turns it away.
 */
function Introduce({ greeting, onStart }: { greeting: string; onStart: (values: Record<string, string>) => Promise<void> }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [website, setWebsite] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <form
      className="flex flex-1 flex-col justify-end gap-3 p-4"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        setFailed(false);
        try {
          await onStart({ name, email, website });
        } catch {
          setFailed(true);
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="m-0 rounded-lg border border-line bg-raised px-3 py-2 text-body">{greeting}</p>
      <p className="m-0 text-label text-muted">{words.introduce}</p>
      <Input value={name} autoComplete="name" placeholder={words.name} aria-label={words.name} onChange={(event) => setName(event.target.value)} />
      <Input type="email" value={email} autoComplete="email" placeholder={words.email} aria-label={words.email} onChange={(event) => setEmail(event.target.value)} />
      <input
        type="text"
        name="website"
        tabIndex={-1}
        autoComplete="off"
        aria-hidden="true"
        value={website}
        onChange={(event) => setWebsite(event.target.value)}
        style={{ position: 'absolute', left: '-10000px', width: 200 }}
      />
      {failed && <p className="m-0 text-label text-danger">{words.unavailable}</p>}
      <Button
        type="submit"
        variant="primary"
        disabled={busy}
        style={{ background: 'var(--thread-accent, var(--accent))', color: 'var(--thread-accent-fg, var(--accent-fg))' }}
      >
        {words.start}
      </Button>
      <p className="m-0 text-center text-caption text-muted">{words.replyByEmail}</p>
    </form>
  );
}

/**
 * What a model's answer rests on: each page by the title it had then, and a
 * link where the page has a public address — a help centre's article the
 * visitor can open. A page with none stays its title, as every source was.
 */
function Sources({ line }: { line: Line }) {
  const linked = line.source_links ?? (line.sources ?? []).map((title) => ({ title, url: null }));
  return (
    <>
      {linked.map((source, at) => (
        <span key={`${source.title}-${at}`}>
          {at > 0 && ', '}
          {source.url
            ? <a className="underline" href={source.url} target="_blank" rel="noopener noreferrer">{source.title}</a>
            : source.title}
        </span>
      ))}
    </>
  );
}
