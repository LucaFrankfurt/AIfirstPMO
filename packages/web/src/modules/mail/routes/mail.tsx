/**
 * Reading four inboxes as one.
 *
 * Deliberately not a mail client. There is no compose, no reply, no folder
 * tree and no unread badge, because the server side is read-only by
 * construction — the IMAP session is opened with `EXAMINE` — and a screen that
 * offered a Reply button would be promising something the whole design refuses.
 *
 * What it is instead is the two questions a mail client cannot answer, next to
 * each other:
 *
 *   **Search** — one query across every connected mailbox, so "where did that
 *   invoice land" stops being three searches and a guess.
 *   **Documents** — the same corpus ranked by how likely each message is to
 *   carry something the accountant wants, with the reason shown. It ranks; the
 *   person decides, which is why the evidence is on screen rather than a score.
 *   **Numbers** — volume by mailbox and month, who writes most, how fast
 *   anybody answers.
 *
 * The same three are what MCP exposes, and that is on purpose: an assistant and
 * a person asking the same question should get the same answer, and the only
 * way to keep that true is for both to call the same endpoints.
 */
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Header } from '../../../kernel/design-system/chrome';
import { Empty } from '../../../kernel/design-system/ui/empty';
import { Icon } from '../../../kernel/design-system/ui/icon';
import { Sheet } from '../../../kernel/design-system/ui/sheet';
import { failure, useAction, useToast } from '../../../kernel/design-system/ui/toast';
import { Button } from '../../../kernel/design-system/ui/button';
import { Input } from '../../../kernel/design-system/ui/field';
import { SectionHeading } from '../../../kernel/design-system/ui/section';
import { Chip } from '../../../kernel/design-system/ui/chip';
import { api } from '../../../kernel/sync/api';
import { useT } from '../../../kernel/i18n/i18n';
import { useSession } from '../../../kernel/identity/session';
import { useTabStrip } from '../../../kernel/design-system/tab-strip';
import { TabButton, TabList } from '../../../kernel/design-system/ui/tabs';
import { pageBody } from '../../../kernel/design-system/ui/page';

interface Hit {
  id: string;
  mailbox: string;
  subject: string;
  from_name: string;
  from_address: string;
  to_addresses: string[];
  sent_at: number;
  seen: number;
  has_attachments: number;
  snippet: string;
  thread_key: string;
}

interface Detail extends Hit {
  body: string;
  attachments: { id: string; filename: string; mime: string; size: number }[];
}

interface Ranked extends Hit {
  score: number;
  /** What the heuristic matched, in prose. Shown instead of the number. */
  why: string[];
  documents: string[];
  other_files: string[];
}

interface Stats {
  total: number;
  with_attachments: number;
  covers: { from: string | null; to: string | null };
  per_mailbox: { mailbox: string; total: number; unread: number; with_attachments: number }[];
  per_month: { month: string; total: number }[];
  top_senders: { address: string; name: string; count: number }[];
  response: { measurable: boolean; replies: number; median_minutes: number | null };
}

type Tab = 'search' | 'documents' | 'stats';

/** The documents and numbers tabs follow the box as it is typed in; one request per pause, not per key. */
const SEARCH_PAUSE = 300;

export function MailScreen() {
  const t = useT();
  const { workspaceId } = useSession();
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState<Tab>('search');
  const strip = useTabStrip(tab);
  // The query lives in the URL, so a search anybody found useful is a link they
  // can send — the same reason the task query box puts its filter there.
  const [query, setQuery] = useState(params.get('q') ?? '');
  const [hits, setHits] = useState<Hit[]>([]);
  const [total, setTotal] = useState(0);
  const [searched, setSearched] = useState<string[]>([]);
  const [open, setOpen] = useState<Detail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const toast = useToast();
  const action = useAction();
  const pending = useRef<AbortController | null>(null);

  const search = async (text: string) => {
    // Only the latest search may write the results; an earlier answer arriving late is dropped.
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    setError('');
    try {
      const answer = await api.get<{ messages: Hit[]; total: number; searched: string[] }>(
        `/api/workspaces/${workspaceId}/mail?limit=50&q=${encodeURIComponent(text)}`,
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setHits(answer.messages);
      setTotal(answer.total);
      setSearched(answer.searched);
    } catch (caught) {
      if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  useEffect(() => {
    void search(query);
    return () => pending.current?.abort();
  }, [workspaceId]);

  /**
   * `?open=<id>` opens one message straight away.
   *
   * How a hit from the search box over everything arrives here: a mail is not
   * in the local mirror, so the box has an id and nothing else, and this is
   * what turns that into a message on screen. It also makes any message a link
   * somebody can send.
   */
  useEffect(() => {
    const wanted = params.get('open');
    if (!wanted) return;
    let live = true;
    api.get<Detail>(`/api/workspaces/${workspaceId}/mail/${wanted}`)
      .then((detail) => { if (live) setOpen(detail); })
      // Gone, or in a mailbox this account may not read: said in a toast, and the screen stays as it is.
      .catch((caught) => { if (live) toast(failure(caught, t)); });
    return () => { live = false; };
  }, [workspaceId, params]);

  return (
    <>
      <Header
        title={t('mail.title')}
        tabs={(
          <TabList ref={strip} className="tabs">
            {(['search', 'documents', 'stats'] as Tab[]).map((name) => (
              <TabButton key={name} active={tab === name} onClick={() => setTab(name)}>
                {t(name === 'search' ? 'mail.title' : name === 'documents' ? 'mail.documents' : 'mail.stats')}
              </TabButton>
            ))}
          </TabList>
        )}
      />

      <div className={pageBody}>
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            setParams(query ? { q: query } : {}, { replace: true });
            void search(query);
          }}
        >
          <Input
            className="flex-1 min-w-0" aria-label={t('mail.title')}
            placeholder={t('mail.searchPlaceholder')}
            value={query} onChange={(event) => setQuery(event.target.value)}
          />
          {/*
            Named, because the icon is the whole button. A magnifier reads as
            "button" and nothing else to a screen reader — the failure `a11y.mjs`
            calls the most common one in every audit, and the one it found here
            the first time it was pointed at this screen.
          */}
          <Button type="submit" aria-label={t('mail.search')} disabled={loading}>
            <Icon name="search" size={14} />
          </Button>
        </form>
        <p className="text-label text-muted mt-1">{t('mail.searchHint')}</p>
        {error && <p className="text-label text-danger">{error}</p>}

        {/* A failed search is the error above, not "0 results" under it. */}
        {tab === 'search' && !error && (
          <Results
            hits={hits} total={total} searched={searched} loading={loading}
            onOpen={(id) => void action.run(async () => setOpen(await api.get<Detail>(`/api/workspaces/${workspaceId}/mail/${id}`)))}
          />
        )}
        {tab === 'documents' && <Documents query={query} />}
        {tab === 'stats' && <Numbers query={query} />}
      </div>

      {open && <Message message={open} onClose={() => {
        setOpen(null);
        // The link stops naming a message once it is closed, so Back does not
        // reopen the sheet somebody just dismissed.
        if (params.get('open')) setParams(query ? { q: query } : {}, { replace: true });
      }} />}
    </>
  );
}

function Results({ hits, total, searched, loading, onOpen }: {
  hits: Hit[];
  total: number;
  searched: string[];
  loading: boolean;
  onOpen: (id: string) => void;
}) {
  const t = useT();
  if (loading) return <div className="skeleton mt-3" style={{ height: 10 }} />;
  if (!hits.length) return <Empty title={t('mail.results', { count: 0 })} />;
  return (
    <>
      <p className="text-label text-muted mt-3">
        {t('mail.results', { count: total })} · {t('mail.searched', { mailboxes: searched.join(', ') })}
      </p>
      {hits.map((hit) => (
        <button key={hit.id} className="w-full text-left rounded border border-line bg-raised p-2 mb-2" onClick={() => onOpen(hit.id)}>
          <div className="flex items-center gap-2">
            <span className="flex-1 min-w-0 truncate">{hit.subject || '—'}</span>
            {!!hit.has_attachments && <Icon name="attach" size={13} />}
            <Chip>{hit.mailbox}</Chip>
          </div>
          <div className="text-label text-muted truncate">
            {hit.from_name || hit.from_address} · {new Date(hit.sent_at).toISOString().slice(0, 10)}
          </div>
          <div className="text-label text-muted truncate">{hit.snippet}</div>
        </button>
      ))}
    </>
  );
}

/**
 * The document hunt, on screen.
 *
 * It calls the same search the assistant's `find_documents` does and shows the
 * same evidence — because the number on its own is not a reason, and a list
 * that says "score 14" is a list somebody either trusts blindly or ignores.
 */
function Documents({ query }: { query: string }) {
  const t = useT();
  const { workspaceId } = useSession();
  const [rows, setRows] = useState<Ranked[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const handle = setTimeout(() => {
      setLoading(true);
      setFailed('');
      api.get<{ candidates: Ranked[] }>(
        `/api/workspaces/${workspaceId}/mail-documents?limit=50&q=${encodeURIComponent(query)}`,
        { signal },
      )
        .then((answer) => { if (!signal.aborted) setRows(answer.candidates); })
        .catch((caught) => { if (!signal.aborted) setFailed(failure(caught, t)); })
        .finally(() => { if (!signal.aborted) setLoading(false); });
    }, SEARCH_PAUSE);
    return () => {
      clearTimeout(handle);
      controller.abort();
    };
  }, [workspaceId, query]);

  if (loading) return <div className="skeleton mt-3" style={{ height: 10 }} />;
  if (failed) return <p className="text-label text-danger mt-3">{t('common.loadFailed', { reason: failed })}</p>;
  if (!rows.length) return <Empty title={t('mail.results', { count: 0 })} />;
  return (
    <>
      <p className="text-label text-muted mt-3">{t('mail.documentsHint')}</p>
      {rows.map((row) => (
        <div key={row.id} className="rounded border border-line bg-raised p-2 mb-2">
          <div className="flex items-center gap-2">
            <span className="flex-1 min-w-0 truncate">{row.subject || '—'}</span>
            <Chip>{row.mailbox}</Chip>
          </div>
          <div className="text-label text-muted truncate">
            {row.from_name || row.from_address} · {new Date(row.sent_at).toISOString().slice(0, 10)}
          </div>
          {/* The reason, not the score. A list that says "14" is one somebody
              either trusts blindly or ignores; "invoice in the filename" is one
              they can disagree with. */}
          <div className="flex flex-wrap gap-1 mt-1">
            {row.documents.map((file) => <Chip key={file} tone="on">{file}</Chip>)}
            {row.why.slice(0, 4).map((reason) => <Chip key={reason}>{reason}</Chip>)}
          </div>
        </div>
      ))}
    </>
  );
}

function Numbers({ query }: { query: string }) {
  const t = useT();
  const { workspaceId } = useSession();
  const [stats, setStats] = useState<Stats | null>(null);
  const [failed, setFailed] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const handle = setTimeout(() => {
      setFailed('');
      api.get<Stats>(`/api/workspaces/${workspaceId}/mail-stats?q=${encodeURIComponent(query)}`, { signal })
        .then((answer) => { if (!signal.aborted) setStats(answer); })
        .catch((caught) => { if (!signal.aborted) setFailed(failure(caught, t)); });
    }, SEARCH_PAUSE);
    return () => {
      clearTimeout(handle);
      controller.abort();
    };
  }, [workspaceId, query]);

  // A failure used to leave the skeleton up for good.
  if (failed) return <p className="text-label text-danger mt-3">{t('common.loadFailed', { reason: failed })}</p>;
  if (!stats) return <div className="skeleton mt-3" style={{ height: 10 }} />;
  const peak = Math.max(1, ...stats.per_month.map((one) => one.total));
  return (
    <>
      <p className="text-label text-muted mt-3">
        {t('mail.results', { count: stats.total })}
        {stats.covers.from && ` · ${t('mail.coverage', { from: stats.covers.from, to: stats.covers.to ?? '' })}`}
      </p>

      <SectionHeading>{t('mail.perMonth')}</SectionHeading>
      {stats.per_month.map((month) => (
        <div key={month.month} className="flex items-center gap-2 text-label">
          <span style={{ width: 64 }}>{month.month}</span>
          {/* A bar rather than a chart library: one number per row, and the
              width is the whole story. */}
          <span className="rounded bg-accent-soft" style={{ width: `${(month.total / peak) * 60}%`, height: 8 }} />
          <span className="text-muted">{month.total}</span>
        </div>
      ))}

      <SectionHeading>{t('mail.topSenders')}</SectionHeading>
      {stats.top_senders.slice(0, 12).map((sender) => (
        <div key={sender.address} className="flex items-center gap-2 text-label">
          <span className="flex-1 min-w-0 truncate">{sender.name || sender.address}</span>
          <span className="text-muted">{sender.count}</span>
        </div>
      ))}

      <SectionHeading>{t('mail.response')}</SectionHeading>
      <p className="text-label text-muted">
        {stats.response.measurable
          ? t('mail.minutes', { count: stats.response.median_minutes ?? 0 })
          : t('mail.responseUnmeasurable')}
      </p>
    </>
  );
}

function Message({ message, onClose }: { message: Detail; onClose: () => void }) {
  const t = useT();
  return (
    <Sheet onClose={onClose} title={message.subject || '—'}>
      <div className="text-label text-muted">
        {message.from_name ? `${message.from_name} <${message.from_address}>` : message.from_address}
        {' · '}{new Date(message.sent_at).toISOString().slice(0, 16).replace('T', ' ')}
        {' · '}{message.mailbox}
      </div>
      {!!message.attachments.length && (
        <div className="flex flex-wrap gap-1 mt-2">
          {message.attachments.map((file) => (
            <Chip key={file.id}><Icon name="attach" size={12} /> {file.filename}</Chip>
          ))}
        </div>
      )}
      {/* Plain text in a `pre`, never rendered as HTML. These bytes came from a
          stranger's mail server; the fetcher already flattened any HTML part to
          text, and rendering it here would undo that in the one place where the
          origin is this app's own. */}
      <pre className="whitespace-pre-wrap text-body mt-3">{message.body}</pre>
      <p className="text-label text-muted">{t('mail.thread')}</p>
    </Sheet>
  );
}
