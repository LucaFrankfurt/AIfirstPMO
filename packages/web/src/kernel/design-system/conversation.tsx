/**
 * A conversation on screen: the thread and the box you answer in.
 *
 * One component for three places — the team chat, the support inbox, and a
 * visitor's window on somebody else's site — so the three look and behave
 * alike and a fix to one is a fix to all. They know nothing about where their
 * lines come from: a caller hands over lines already decided (whose side, what
 * to show, what can be done to them) and gets a thread that groups, dates,
 * scrolls, offers the actions and says "seen".
 *
 * The drawing lives in `app.css` under `.thread*`, with the reasons beside the
 * rules: the bubble, its squared corner, the time tucked into it, the bar of
 * actions beside it on a pointer and behind a dot-button on a finger. It was
 * the team chat's, and was moved down rather than redrawn.
 *
 * Colours: your own lines take `--thread-mine-bg` / `--thread-mine-fg` when a
 * surrounding element sets them (a widget sets its site's colour), and the
 * accent's tint otherwise. The send button takes `--thread-accent` /
 * `--thread-accent-fg`, or the app's accent; the focused field takes
 * `--thread-ring`, because a ring has to be seen on white and a yellow site's
 * yellow is not.
 */
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react';
import { cn } from './cn';
import { Icon } from './ui/icon';

/**
 * The words and clocks a thread speaks in, handed in rather than looked up.
 *
 * So that this file imports neither the app's catalogue nor its formatters:
 * the support widget's page carries thirty words of its own instead of the
 * app's three thousand. Inside the app, `useThreadWords` builds this from the
 * catalogue.
 */
export interface ThreadWords {
  today: string;
  yesterday: string;
  sending: string;
  seen: string;
  typing: string;
  typingNamed: (name: string) => string;
  actions: string;
  attach: string;
  placeholder: string;
  send: string;
  /** Just the clock, for the corner of a bubble. */
  clock: (at: number) => string;
  /** The whole moment, for a hover. */
  exact: (at: number) => string;
  /** A day named in full, for the line between days. */
  day: (at: number) => string;
}

export interface ThreadFile {
  key: string;
  name: string;
  type: string;
  /** Where to draw it from, once known. A picture with none shows its name. */
  src?: string | null;
  width?: number | null;
  height?: number | null;
}

export interface ThreadLine {
  id: string;
  /** This side of the conversation: drawn on the right, in the accent's tint. */
  mine: boolean;
  /**
   * This side is more than one person, so its lines say whose they are too:
   * the name and the face, as the other side's do. In the support inbox `mine`
   * is the whole team and its assistant.
   */
  signed?: boolean;
  /** Whose line it is, named on the first line of a block from the other side. Leave it out to name nobody. */
  author?: string;
  /**
   * The account behind `author`, when there is one: the name becomes
   * focusable and answers "who is that" with the person card
   * (`identity/person-card.tsx`). A visitor in the support inbox has no
   * account, and is named without one.
   */
  authorId?: string;
  /** A face beside the first line of a block from the other side. */
  avatar?: ReactNode;
  /** A string is drawn as plain text; anything else as given — rendered markdown, an edit box. */
  body: ReactNode;
  at: number;
  files?: ThreadFile[];
  /** Still being written, and appearing as it is: the view follows it. */
  growing?: boolean;
  /** Still on its way. */
  pending?: boolean;
  /** Could not be sent; the caller says what to do about it. */
  failed?: ReactNode;
  /** Starts a block of its own even when it would join the one before — a reply, say. */
  breaks?: boolean;
  /** Inside the bubble, over the words: the line this one answers. */
  quote?: ReactNode;
  /** In the bubble's corner before the time: "edited", "not sent yet". */
  meta?: ReactNode;
  /** Under the bubble: reactions, a way back into context. */
  below?: ReactNode;
  /** On the page itself rather than in a bubble: an answer read like a page, with its sources under it. */
  open?: boolean;
  /** Said among the team and not to the other side: drawn so that nobody takes it for an answer. */
  aside?: boolean;
  /** Nobody's line: a sentence between them, "Grace joined". Its `body` is drawn, nothing else. */
  note?: boolean;
  /** What can be done to the line: shown on hover and focus, and behind a dot-button on a touch screen. */
  actions?: ReactNode;
}

/** Lines from one side within this long of each other read as one block. */
const BLOCK_MS = 5 * 60_000;
/** In a quiet thread, a silence this long is worth a time; the minutes inside a conversation are not. */
const PAUSE_MS = 60 * 60_000;

function dayOf(at: number, words: ThreadWords): string {
  const now = new Date();
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (at >= midnight) return words.today;
  if (at >= midnight - 86_400_000) return words.yesterday;
  return words.day(at);
}

const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();

/**
 * The lines, oldest at the top.
 *
 * By default it keeps itself at the bottom while you are there — somebody
 * scrolled up to read an earlier answer is not yanked down by a new one, and
 * your own line always brings you down. The team chat steers its own scrolling
 * (it reaches back sixty lines at a time and jumps to a search hit), so it
 * turns that off with `follow={false}` and holds the box through `boxRef`.
 *
 * `quiet` is the visitor's window: no clock in every bubble, only a line where
 * a day or an hour has passed, and the other side's bubbles filled rather than
 * outlined. A team reading twenty threads needs the times; a customer with one
 * question was reading four clocks around two sentences.
 */
export function Thread({
  words, lines, typing, typingFace, typingOpen, typingSays, seenAt, empty, before, after, grouped = true, days = true, follow = true, quiet, boxRef, onScroll, className,
}: {
  words: ThreadWords;
  lines: ThreadLine[];
  /** The other side is typing: who, or `true` for "somebody". */
  typing?: string | boolean;
  /** The face beside the dots; without one they stand where a face would leave room. */
  typingFace?: ReactNode;
  /** What they are writing will be an `open` line. */
  typingOpen?: boolean;
  /** What they are at meanwhile, where that is known: said beside the dots. */
  typingSays?: string;
  /** The other side has read everything up to here. */
  seenAt?: number | null;
  /** Shown while there is nothing yet: a greeting, a hint. */
  empty?: ReactNode;
  /** Above the lines: the way further back, a note about a search. */
  before?: ReactNode;
  /** Under the lines and scrolled with them: what the conversation is waiting for. */
  after?: ReactNode;
  /** Off while searching: two hits an hour apart are not one block. */
  grouped?: boolean;
  /** Off while searching, for the same reason. */
  days?: boolean;
  follow?: boolean;
  quiet?: boolean;
  boxRef?: Ref<HTMLDivElement>;
  onScroll?: () => void;
  className?: string;
}) {
  const box = useRef<HTMLDivElement | null>(null);
  const atBottom = useRef(true);
  /** Which line has been asked for its actions, where there is no hover. */
  const [tapped, setTapped] = useState<string | null>(null);
  const last = lines[lines.length - 1];

  const attach = useCallback((element: HTMLDivElement | null) => {
    box.current = element;
    if (typeof boxRef === 'function') boxRef(element);
    else if (boxRef) (boxRef as { current: HTMLDivElement | null }).current = element;
  }, [boxRef]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!follow || !el) return;
    if (atBottom.current || last?.mine) el.scrollTop = el.scrollHeight;
  }, [follow, lines.length, last?.id, last?.mine, typing, !!after]);

  /*
   * And stays there when the box itself gets smaller: a second line in the
   * field under it, a row that arrives late, a phone's keyboard. None of them
   * is a scroll or a new line, and each slid the newest message under the edge
   * — by 27px on opening a conversation in the inbox, by 95 with four lines
   * written.
   */
  useEffect(() => {
    const el = box.current;
    if (!follow || !el || typeof ResizeObserver === 'undefined') return undefined;
    const watch = new ResizeObserver(() => { if (atBottom.current) el.scrollTop = el.scrollHeight; });
    watch.observe(el);
    return () => watch.disconnect();
  }, [follow]);

  /*
   * A line that is still being written is followed down, until its first words
   * reach the top. Following it to the end would take the beginning off the
   * screen while it is being read; whoever wants the rest scrolls, as they
   * would in any text. Once more when it is finished, for what comes under it.
   */
  const growing = last?.growing ? last.id : '';
  useEffect(() => {
    const el = box.current;
    const line = growing && el?.querySelector<HTMLElement>(`[data-line="${CSS.escape(growing)}"]`);
    if (!follow || !el || !line) return undefined;
    const down = () => {
      if (!atBottom.current) return;
      const top = line.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 12;
      el.scrollTop = Math.min(el.scrollHeight - el.clientHeight, top);
      // Stopped at the top of it, this is no longer the bottom — said here,
      // because not moving is not a scroll and nothing else would say so.
      atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    };
    const watch = new ResizeObserver(down);
    watch.observe(line);
    return () => {
      watch.disconnect();
      requestAnimationFrame(down);
    };
  }, [follow, growing]);

  // The last line of yours the other side has read — the one place "seen" is said.
  const newestMine = [...lines].reverse().find((line) => line.mine && !line.aside);
  const seen = seenAt && newestMine && !newestMine.pending && newestMine.at <= seenAt ? newestMine.id : undefined;

  const joins = (a?: ThreadLine, b?: ThreadLine) =>
    grouped && !!a && !!b && !b.breaks && !a.note && !b.note && !a.aside && !b.aside && a.mine === b.mine && a.author === b.author && a.authorId === b.authorId
    && Math.abs(b.at - a.at) < BLOCK_MS && sameDay(a.at, b.at);

  return (
    <div
      ref={attach}
      role="log"
      // Read out when it is finished, not word by word as it grows.
      aria-busy={growing ? true : undefined}
      className={cn('thread', quiet && 'quiet', className)}
      onScroll={() => {
        const el = box.current;
        if (el) atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
        onScroll?.();
      }}
    >
      {before}
      {!lines.length && empty}
      {lines.map((line, index) => {
        const previous = lines[index - 1];
        const newDay = days && (quiet
          ? (previous ? line.at - previous.at > PAUSE_MS : !sameDay(line.at, Date.now()))
          : !previous || !sameDay(previous.at, line.at));
        const when = newDay && (
          <div className="thread-day" role="separator">
            <span>{!quiet ? dayOf(line.at, words) : sameDay(line.at, Date.now()) ? words.clock(line.at) : `${dayOf(line.at, words)}, ${words.clock(line.at)}`}</span>
          </div>
        );
        if (line.note) return <Fragment key={line.id}>{when}<p className="thread-note">{line.body}</p></Fragment>;
        const first = newDay || !joins(previous, line);
        const named = !line.mine || line.signed;
        const said = line.body !== null && line.body !== undefined && line.body !== false && line.body !== '';
        const time = (
          <span className="thread-meta">
            {line.meta}
            <span className="tabular-nums">{line.pending ? words.sending : words.clock(line.at)}</span>
          </span>
        );
        return (
          <Fragment key={line.id}>
            {when}
            <div
              className={cn('thread-line', !first && 'grouped', line.mine && 'mine', line.open && 'open', line.aside && 'aside', tapped === line.id && 'tapped')}
              data-line={line.id}
            >
              {/* Your own face is not news to you, and on a phone it is a third
                  of the width of the line; a colleague's is. */}
              {named && (first && line.avatar ? line.avatar : <span className="thread-gutter" />)}
              <div className="thread-body">
                {!!line.files?.length && !line.open && <Files files={line.files} mine={line.mine} />}
                {said && (
                  <div className="thread-bubble" title={words.exact(line.at)} style={line.pending ? { opacity: 0.65 } : undefined}>
                    {first && named && line.author && (
                      <span className="thread-who" {...(line.authorId ? { 'data-user': line.authorId, tabIndex: 0 } : {})}>{line.author}</span>
                    )}
                    {line.quote}
                    {typeof line.body === 'string'
                      ? <div className="md"><p className="whitespace-pre-wrap break-words">{line.body}</p></div>
                      : line.body}
                    {!quiet && time}
                  </div>
                )}
                {/* A passage is read first, and then what it is about is seen. */}
                {!!line.files?.length && line.open && <Files files={line.files} mine={line.mine} open />}
                {/* A line that is only a picture still says when. */}
                {!said && !quiet && <span className="mt-0.5 flex gap-1.5 px-1 text-caption text-muted">{first && line.signed && line.author}{line.meta}{line.pending ? words.sending : words.clock(line.at)}</span>}
                {line.failed && <div className="mt-1 px-1 text-caption text-danger">{line.failed}</div>}
                {line.id === seen && <span className="mt-0.5 px-1 text-caption text-muted">{words.seen}</span>}
                {line.below}
                {line.actions && (
                  <>
                    {/* Shown only where there is no hover to reveal the bar with. */}
                    <button
                      type="button"
                      className="thread-more"
                      aria-label={words.actions}
                      aria-expanded={tapped === line.id}
                      onClick={() => setTapped(tapped === line.id ? null : line.id)}
                    >
                      <Icon name="dots" size={14} />
                    </button>
                    <div className="thread-actions">{line.actions}</div>
                  </>
                )}
              </div>
            </div>
          </Fragment>
        );
      })}
      {typing && (
        <div className={cn('thread-line typing', typingOpen && 'open')}>
          {typingFace ?? <span className="thread-gutter" />}
          {/* In a quiet thread it is the line that is coming: the name, and the
              dots where its first words will stand, so that nothing moves when
              they do. */}
          {quiet && typeof typing === 'string' ? (
            <div className="thread-body"><div className="thread-bubble">
              <span className="thread-who" aria-hidden="true">{typing}</span>
              <span className="inline-flex max-w-full items-center gap-2"><TypingDots />{typingSays && <span className="truncate text-body text-muted" aria-hidden="true">{typingSays}</span>}</span>
            </div></div>
          ) : <TypingDots />}
          <span className="sr-only">{typeof typing === 'string' ? words.typingNamed(typing) : words.typing}{typingSays && ` ${typingSays}`}</span>
        </div>
      )}
      {after}
    </div>
  );
}

/**
 * The box a picture will have, before it is there. One that took its height
 * once it had loaded pushed everything under it out of the window: a chat with
 * a picture opened somewhere above its newest line.
 *
 * In a passage it is as wide as the passage: a screenshot there is to be read.
 */
const boxOf = ({ width, height }: ThreadFile, open?: boolean): CSSProperties | undefined => {
  const [wide, tall] = open ? [Infinity, 320] : [240, 240];
  return width && height ? { width: Math.min(width, wide, (tall * width) / height), aspectRatio: `${width} / ${height}` } : undefined;
};

function Files({ files, mine, open }: { files: ThreadFile[]; mine: boolean; open?: boolean }) {
  return (
    <div className={cn('flex flex-wrap items-start gap-1.5', open ? 'mt-2' : 'mb-1', mine ? 'justify-end' : 'justify-start')}>
      {files.map((file) => (file.type.startsWith('image/') && (file.src || boxOf(file)) ? (
        <a key={file.key} href={file.src ?? undefined} target="_blank" rel="noreferrer" className="block overflow-hidden rounded border border-line">
          {file.src
            ? <img src={file.src} alt={file.name} style={boxOf(file, open)} className={cn('block h-auto max-w-full', !boxOf(file) && 'max-h-60')} />
            : <span className="block max-w-full overflow-hidden bg-sunken p-2 text-label text-muted" style={boxOf(file, open)}>{file.name}</span>}
        </a>
      ) : (
        <a
          key={file.key}
          href={file.src ?? undefined}
          target="_blank"
          rel="noreferrer"
          className="inline-flex max-w-[240px] items-center gap-1.5 rounded border border-line bg-raised px-2.5 py-1.5 text-label text-fg"
        >
          <Icon name="attach" size={13} />
          <span className="truncate">{file.name}</span>
        </a>
      )))}
    </div>
  );
}

/** Three dots, hopping one after the other. Still when somebody asked for less motion. */
export function TypingDots() {
  return <span className="typing-dots" aria-hidden="true"><i /><i /><i /></span>;
}

/**
 * Whether Enter sends.
 *
 * On a keyboard it does, and Shift+Enter breaks the line. Where the pointer is
 * coarse — a phone — the return key is how you get a second line and the send
 * button is under your thumb anyway. Cmd/Ctrl+Enter sends everywhere.
 */
export const SEND_ON_ENTER = typeof window !== 'undefined' && !window.matchMedia?.('(pointer: coarse)').matches;

/** How often "still typing" is said while somebody keeps typing. */
const TYPING_EVERY_MS = 3000;

/**
 * The box you answer in.
 *
 * Two ways to use it. Alone, it is a plain field that grows with what is
 * written, sends on Enter, takes a pasted or chosen picture when the caller
 * accepts files, and says "typing" — once every few seconds while it lasts and
 * once when it stops. With `field`, the caller brings its own editor (the team
 * chat's, with its mention and reference menus) and owns the text; this then
 * draws the frame around it and hands it the send button to place, so the
 * button is the same everywhere.
 */
export function Composer({
  words, onSend, onTyping, onAttach, attached, placeholder, disabled, autoFocus, className, status, field, canSend: allowed,
  value, onValueChange, inside,
}: {
  words: ThreadWords;
  /** With `field`, called with an empty string: the caller holds the text. */
  onSend: (text: string) => void | Promise<unknown>;
  onTyping?: (typing: boolean) => void;
  /** Offered when given: a button, and pasting a picture. */
  onAttach?: (file: File) => void;
  /** What is waiting to go with the next message — a reply, a picture; a message may then be empty. */
  attached?: ReactNode;
  placeholder?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  className?: string;
  /** A line over the field, always there: who is typing, how to send. */
  status?: ReactNode;
  /** The caller's own editor, given the send button to place. */
  field?: (send: ReactNode) => ReactNode;
  /** With `field`: whether there is anything to send. */
  canSend?: boolean;
  /** The text, when the caller holds it — so it can put a draft in the box. */
  value?: string;
  onValueChange?: (text: string) => void;
  /**
   * The buttons inside the field instead of beside it: `row`, one line that
   * grows, or `card`, two lines tall with the buttons under the words. The
   * field stays the thing that is focused, so the ring still stands on it.
   */
  inside?: 'row' | 'card';
}) {
  const [ownText, setOwnText] = useState('');
  const text = value ?? ownText;
  const setText = onValueChange ?? setOwnText;
  const own = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const saidTyping = useRef(0);

  /*
   * The field is as tall as what is in it, up to five lines.
   *
   * Measured on every keystroke, and again whenever the window changes size,
   * because the window decides more than the width: the font is 16px on a
   * phone and 13.5 above 640px, so a field sized on a desktop and then narrowed
   * — a phone turned upright, a window dragged smaller — held 38px of text in
   * a box sized for 35, and scrolled by three pixels (`check:responsive`, the
   * support conversation at 340px). Text that wraps differently at the new
   * width is the same problem with more lines.
   */
  const fit = useCallback(() => {
    const el = own.current;
    if (!el) return;
    el.style.height = 'auto';
    // `scrollHeight` leaves out the border, and the box is sized with it: two
    // pixels short, and the field scrolls by two pixels on every line.
    el.style.height = `${Math.min(el.scrollHeight + el.offsetHeight - el.clientHeight, 160)}px`;
  }, []);
  useLayoutEffect(fit, [text, fit]);
  useEffect(() => {
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [fit]);

  // Leaving with half a sentence typed is still leaving.
  useEffect(() => () => { if (saidTyping.current) onTyping?.(false); }, []);

  const typed = (value: string) => {
    setText(value);
    if (!onTyping) return;
    if (!value.trim()) {
      if (saidTyping.current) onTyping(false);
      saidTyping.current = 0;
    } else if (Date.now() - saidTyping.current > TYPING_EVERY_MS) {
      saidTyping.current = Date.now();
      onTyping(true);
    }
  };

  const canSend = !disabled && (field ? !!allowed : (!!text.trim() || !!attached));
  const send = () => {
    if (!canSend) return;
    if (field) {
      void onSend('');
      return;
    }
    const value = text.trim();
    setText('');
    if (saidTyping.current) onTyping?.(false);
    saidTyping.current = 0;
    void onSend(value);
    own.current?.focus();
  };

  const sendButton = (
    <button
      type="button"
      className="inline-flex size-9 flex-none items-center justify-center rounded-full bg-[var(--thread-accent,var(--accent))] text-[var(--thread-accent-fg,var(--accent-fg))] transition-opacity disabled:opacity-30"
      title={words.send}
      aria-label={words.send}
      disabled={!canSend}
      onClick={send}
    >
      <Icon name="send" size={15} />
      {/* The same word again as text, for whatever finds a button by what it
          says — the walkthrough's `button:has-text(…)`, a user's own script. */}
      <span className="sr-only">{words.send}</span>
    </button>
  );

  return (
    <div className={cn('flex-none border-t border-line bg-bg px-3 pt-2 pb-[max(12px,env(safe-area-inset-bottom))]', className)}>
      {status}
      {attached && <div className="mb-2">{attached}</div>}
      {field ? field(sendButton) : (
        // The field is the pill, with the buttons beside it, so the focus ring
        // sits on the element that has the focus — where a keyboard user looks
        // for it, and where `check:a11y` measures it.
        <div className={inside ? 'relative flex' : 'flex items-end gap-1.5'}>
          {onAttach && (
            <>
              <button
                type="button"
                className={cn(
                  'inline-flex size-9 flex-none items-center justify-center rounded-full text-muted hover:bg-hover hover:text-fg disabled:opacity-50',
                  inside && 'absolute bottom-1.5 start-1.5 rounded-sm',
                )}
                aria-label={words.attach}
                title={words.attach}
                disabled={disabled}
                onClick={() => picker.current?.click()}
              >
                <Icon name="image" size={16} />
              </button>
              <input
                ref={picker}
                type="file"
                accept="image/*"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (file) onAttach(file);
                }}
              />
            </>
          )}
          <textarea
            ref={own}
            rows={1}
            value={text}
            autoFocus={autoFocus}
            disabled={disabled}
            placeholder={placeholder ?? words.placeholder}
            aria-label={placeholder ?? words.placeholder}
            // `text-input` on a phone for the reason `Input` has it: under 16px
            // iOS zooms the page in when this is tapped, and stays there. At 16px
            // the placeholder used to wrap on a 340px screen, and a wrapped
            // placeholder counts towards `scrollHeight` — 61px of content in a
            // 38px box, so the empty one-row field scrolled (`check:responsive`,
            // the support conversation). `placeholder:truncate` keeps it on one
            // line, which is the only line a one-row field has.
            className={cn(
              'max-h-40 min-h-9 min-w-0 flex-1 resize-none rounded-lg border border-line-strong bg-raised px-3.5 py-2 text-input sm:text-body leading-[1.4] text-fg placeholder:text-muted placeholder:truncate',
              'focus-visible:border-[var(--thread-ring,var(--accent))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--thread-ring,var(--accent))]',
              // A finger keeps the 16px iOS wants, whatever the frame's width; a pointer gets the text's own size.
              inside && 'sm:text-input [@media(pointer:fine)]:text-title [@media(pointer:fine)]:sm:text-title',
              inside === 'row' && cn('min-h-12 py-[13px] pe-13', onAttach ? 'ps-12' : 'ps-4'),
              inside === 'card' && 'min-h-[98px] px-4 pb-12 pt-3',
            )}
            onChange={(event) => typed(event.target.value)}
            onPaste={(event) => {
              if (!onAttach) return;
              const file = [...event.clipboardData.files].find((candidate) => candidate.type.startsWith('image/'));
              if (!file) return;
              event.preventDefault();
              onAttach(file);
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
              if (event.metaKey || event.ctrlKey || (SEND_ON_ENTER && !event.shiftKey)) {
                event.preventDefault();
                send();
              }
            }}
          />
          {inside ? <span className="absolute bottom-1.5 end-1.5 flex">{sendButton}</span> : sendButton}
        </div>
      )}
    </div>
  );
}
