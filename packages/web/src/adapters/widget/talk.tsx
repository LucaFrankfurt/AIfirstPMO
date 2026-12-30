/**
 * The parts of a conversation that are not its lines: who you are talking to,
 * what an answer rests on, and what happens when nobody is there.
 */
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { excerpt, type ProposedAction } from '@kolibri/shared';
import { Icon, type IconName } from '../../kernel/design-system/ui/icon';
import { Input } from '../../kernel/design-system/ui/input';
import { cn } from '../../kernel/design-system/cn';
import { Face, SiteMark } from './faces';
import type { Team } from './home';
import type { WidgetWords } from './words';

/** A round-cornered square under a pointer, 44px under a finger. */
export function Tool({ icon, label, onClick, ...rest }: {
  icon: IconName; label: string; onClick: () => void; 'aria-expanded'?: boolean; 'aria-haspopup'?: 'menu';
}) {
  return (
    <button
      type="button"
      className="inline-flex size-9 flex-none items-center justify-center rounded-sm text-soft hover:bg-active hover:text-fg [@media(pointer:coarse)]:size-11"
      aria-label={label}
      title={label}
      onClick={onClick}
      {...rest}
    >
      <Icon name={icon} size={20} />
    </button>
  );
}

export interface MenuRow { label: string; icon: IconName; run: () => void }

/**
 * What else can be done, behind one button.
 *
 * Its own few lines and not the app's menu: that one brings the app's
 * catalogue with it, three thousand strings for two rows. Escape and a press
 * elsewhere close it, and the arrows walk it.
 */
export function More({ rows, label }: { rows: MenuRow[]; label: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    box.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus();
    const away = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  if (!rows.length) return null;
  return (
    <div
      ref={box}
      className="relative flex-none"
      onKeyDown={(event) => {
        if (!open) return;
        const items = [...(box.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])];
        const at = items.indexOf(document.activeElement as HTMLElement);
        if (event.key === 'Escape') {
          setOpen(false);
          box.current?.querySelector('button')?.focus();
        } else if (event.key === 'ArrowDown') items[(at + 1) % items.length]?.focus();
        else if (event.key === 'ArrowUp') items[(at - 1 + items.length) % items.length]?.focus();
        else return;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <Tool icon="dots" label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} />
      {open && (
        <div role="menu" aria-label={label} className="absolute end-0 top-full z-10 mt-1 min-w-52 rounded border border-line-strong bg-raised p-1 shadow">
          {rows.map((row) => (
            <button
              key={row.label} type="button" role="menuitem"
              className="flex min-h-10 w-full items-center gap-2.5 rounded-sm px-2.5 text-start text-title hover:bg-hover"
              onClick={() => { setOpen(false); row.run(); }}
            >
              <Icon name={row.icon} size={16} className="text-muted" /> {row.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The bar over a conversation: the way back, and who is answering.
 *
 * It names whoever spoke last, so a person taking over from the assistant
 * changes the one thing that is always on the screen.
 */
export function TalkBar({ site, person, assistant, team, hours, words, onBack, children }: {
  site: string;
  /** The colleague answering, once there is one. */
  person: string | null;
  assistant: boolean;
  team: Team | null;
  hours: string | null;
  words: WidgetWords;
  onBack: () => void;
  children: ReactNode;
}) {
  const title = person ?? (assistant ? words.assistant : site);
  const first = person?.split(/\s+/)[0] ?? '';
  const isHere = !!person && !!team?.here.some((one) => one.name === first);
  const under = person ? (isHere ? words.hereNow : words.fromTeam) : assistant ? words.atOnce : hours ?? words.team;
  return (
    <header className="flex-none border-b border-line">
      <div className="mx-auto flex min-h-[60px] w-full max-w-[720px] items-center gap-2.5 py-2 pe-3 ps-1.5">
        <span className="-me-1.5"><Tool icon="chevronLeft" label={words.home} onClick={onBack} /></span>
        {person ? <Face name={person} size={34} /> : <SiteMark size={34} />}
        <div className="min-w-0 flex-1 leading-[1.3]">
          <h1 className="m-0 truncate text-title font-semibold">{title}</h1>
          <p className="m-0 truncate text-label text-muted">{under}</p>
        </div>
        {children}
      </div>
    </header>
  );
}

/**
 * What a model's answer rests on: how many pages, on one line, and which when
 * it is pressed. A card for each stood as high under a short answer as the
 * answer itself. Each page by the title it had then, opened where it has a
 * public address — a help centre's article the visitor can read. A page with
 * none is its title.
 */
export function Sources({ sources, words }: { sources: { title: string; url: string | null }[]; words: WidgetWords }) {
  const box = 'flex min-h-10 items-center gap-2.5 rounded-sm border border-line px-3 py-1.5 text-body text-fg';
  return (
    <details className="group mt-1.5 w-full">
      <summary className="-mx-1.5 inline-flex min-h-8 cursor-pointer list-none items-center gap-1 rounded-sm px-1.5 text-label text-muted hover:bg-hover hover:text-fg [&::-webkit-details-marker]:hidden [@media(pointer:coarse)]:min-h-11">
        {words.pagesRead(sources.length)}
        <Icon name="chevronRight" size={14} className="group-open:rotate-90" />
      </summary>
    <ul className="m-0 mt-1 flex w-full list-none flex-col gap-1.5 p-0" aria-label={words.sources}>
      {sources.map((source, at) => (
        <li key={`${source.title}-${at}`}>
          {source.url ? (
            <a className={cn(box, 'no-underline hover:bg-hover')} href={source.url} target="_blank" rel="noopener noreferrer">
              <Icon name="page" size={16} className="text-muted" />
              <span className="min-w-0 flex-1">{source.title}</span>
              <Icon name="chevronRight" size={16} className="text-muted" />
            </a>
          ) : (
            <span className={box}><Icon name="page" size={16} className="text-muted" /><span className="min-w-0 flex-1">{source.title}</span></span>
          )}
        </li>
      ))}
    </ul>
    </details>
  );
}

/** What can be said next, to tap: a question to go on with, or an answer to the one that was asked back. */
export function Suggestions({ options, label, onPick }: { options: string[]; label: string; onPick: (said: string) => void }) {
  return (
    <div role="group" aria-label={label} className="mt-2.5 flex flex-wrap gap-2">
      {options.map((option) => (
        <button
          key={option} type="button" onClick={() => onPick(option)}
          className="inline-flex min-h-9 max-w-full items-center rounded-full bg-accent-soft px-3.5 py-1 text-start text-body text-accent [overflow-wrap:anywhere] hover:brightness-95 [@media(pointer:coarse)]:min-h-11"
        >
          {option}
        </button>
      ))}
    </div>
  );
}

/**
 * Something the site can do, as the assistant offers it: what, with which
 * values, and the button without which nothing happens. The site's own page
 * does it, on the visitor's own login; one that changes something at once says
 * so before it is pressed, the others open a form with the values in it — again
 * as often as they like, since a form that was opened may have been closed.
 */
export function ActionCard({ action, state, words, onRun }: {
  action: ProposedAction;
  /** What came of a press in this window. */
  state: { busy?: boolean; done?: boolean; failed?: string } | undefined;
  words: WidgetWords;
  onRun: () => void;
}) {
  const done = action.saves && action.outcome === 'done';
  const said = useRef<HTMLParagraphElement>(null);
  // The button is gone, and with it the place the keyboard was at. After a press
  // on this card, and not whenever the chat is opened again.
  const pressed = useRef(false);
  useEffect(() => {
    if (state?.done && pressed.current) said.current?.focus({ preventScroll: true });
    if (state?.done) pressed.current = false;
  }, [state?.done]);
  return (
    <div className="mt-2.5 rounded-sm border border-line-strong p-3.5">
      <p className="m-0 text-body font-semibold">{action.label}</p>
      {action.values.length > 0 && (
        <dl className="m-0 mt-2 grid gap-1.5 text-body">
          {action.values.map((one) => (
            <div key={one.key}>
              <dt className="text-label text-muted">{one.label}</dt>
              <dd className="m-0 line-clamp-4 whitespace-pre-wrap">{one.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {done ? (
        <p ref={said} tabIndex={-1} className="m-0 mt-2.5 flex items-center gap-1.5 text-body text-accent" role="status"><Icon name="check" size={15} />{words.actionDone}</p>
      ) : (
        <>
          {action.saves && <p className="m-0 mt-2 text-label text-muted">{words.actionSaves}</p>}
          {state?.done && <p className="m-0 mt-2.5 flex items-center gap-1.5 text-body text-accent" role="status"><Icon name="check" size={15} />{words.actionOpened}</p>}
          {(state?.failed !== undefined || (action.outcome === 'failed' && !state)) && (
            <p className="m-0 mt-2 text-label text-danger" role="alert">{[words.actionFailed, state?.failed].filter(Boolean).join(' ')}</p>
          )}
          <button
            type="button" aria-disabled={state?.busy} onClick={() => { pressed.current = true; onRun(); }}
            className="mt-2.5 inline-flex min-h-9 items-center rounded-sm px-3.5 text-body font-semibold aria-disabled:opacity-50 [@media(pointer:coarse)]:min-h-11"
            style={{ background: 'var(--thread-accent, var(--accent))', color: 'var(--thread-accent-fg, var(--accent-fg))' }}
          >
            {action.saves ? words.actionRun : words.actionOpen}
          </button>
        </>
      )}
    </div>
  );
}

/** The screen of the site their next line will say it was written on, and a way to leave that out. */
export function PageMark({ page, words, onDrop }: { page: string; words: WidgetWords; onDrop: () => void }) {
  return (
    <span className="mb-1.5 inline-flex max-w-full items-center gap-1 rounded-sm bg-accent-soft py-0.5 pe-0.5 ps-2.5 text-label text-accent">
      <span className="truncate">{words.onPage(page)}</span>
      <button type="button" aria-label={words.dropPage} title={words.dropPage} onClick={onDrop} className="inline-flex size-6 flex-none items-center justify-center rounded-sm hover:bg-hover [@media(pointer:coarse)]:size-9">
        <Icon name="close" size={13} />
      </button>
    </span>
  );
}

/** An answer that arrived while the panel was shut: who, the first words, and a way to wave it off. */
export function Peek({ line, words, onRead, onDismiss }: {
  line: { author: string; agent: string | null; body: string; files: { name: string }[] };
  words: WidgetWords; onRead: () => void; onDismiss: () => void;
}) {
  const person = line.author === 'agent' ? line.agent ?? words.team : null;
  return (
    <div data-peek className="flex h-full items-center bg-raised text-fg" role="status">
      <button type="button" className="flex h-full min-w-0 flex-1 items-center gap-3 ps-3.5 text-start text-body leading-[1.35]" onClick={onRead}>
        {person ? <Face name={person} size={36} /> : <SiteMark size={36} />}
        <span className="min-w-0">
          <span className="block truncate font-semibold">{person ?? words.assistant}</span>
          <span className="line-clamp-2">{excerpt(line.body, 90) || line.files.map((file) => file.name).join(', ')}</span>
        </span>
      </button>
      <Tool icon="close" label={words.dismiss} onClick={onDismiss} />
    </div>
  );
}

/** A quiet button under an answer. */
export function Offer({ children, onClick, autoFocus }: { children: ReactNode; onClick: (event: MouseEvent) => void; autoFocus?: boolean }) {
  return (
    <button type="button" autoFocus={autoFocus} className="inline-flex min-h-9 items-center rounded-sm border border-line-strong bg-bg px-3 text-body font-medium hover:bg-hover [@media(pointer:coarse)]:min-h-11" onClick={onClick}>
      {children}
    </button>
  );
}

/**
 * "Where should the answer go?"
 *
 * Asked once somebody has to wait for a person, and not before: on the form
 * this window used to open with, an email address was the price of asking
 * whether a shop is open. Gone again as soon as a person answers.
 */
export function Reach({ away, hours, words, onLeave }: {
  /** Whether nobody is there — known only where the widget says who is. */
  away: boolean;
  hours: string | null;
  words: WidgetWords;
  onLeave: (email: string) => Promise<boolean>;
}) {
  const [email, setEmail] = useState('');
  const [problem, setProblem] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <form
      noValidate
      className="mt-4 flex flex-none flex-col gap-2.5 rounded-lg bg-accent-soft p-4"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        setProblem(!await onLeave(email.trim()));
        setBusy(false);
      }}
    >
      {away && <p className="m-0 text-body text-soft">{[words.nobodyHere, hours].filter(Boolean).join(' ')}</p>}
      <label htmlFor="reach" className="text-title font-semibold">{away ? words.whereTo : words.whereToLeave}</label>
      <div className="flex gap-2">
        <Input
          id="reach" type="email" autoComplete="email" className="min-w-0 flex-1" placeholder={words.email} value={email}
          aria-invalid={problem || undefined} aria-describedby={problem ? 'reach-problem' : undefined}
          onChange={(event) => { setEmail(event.target.value); setProblem(false); }}
        />
        <button
          type="submit" disabled={busy || !email.trim()}
          className="inline-flex flex-none items-center rounded-sm px-3.5 text-body font-semibold disabled:opacity-50"
          style={{ background: 'var(--thread-accent, var(--accent))', color: 'var(--thread-accent-fg, var(--accent-fg))' }}
        >
          {words.sendThere}
        </button>
      </div>
      {problem && <p id="reach-problem" className="m-0 text-label text-danger">{words.badEmail}</p>}
      <p className="m-0 text-label text-soft">{words.orLook}</p>
    </form>
  );
}
