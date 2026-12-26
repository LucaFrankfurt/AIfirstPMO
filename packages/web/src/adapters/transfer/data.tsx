/**
 * Settings → Data: taking the whole thing with you, and the snapshots an
 * operator restores from.
 *
 * The screen used to say "everything is plain data" and point at the API,
 * which is true and is not an answer: somebody who is deciding whether to
 * trust a tool with five years of work wants a button, and somebody leaving
 * wants one even more. Three things live here — a workspace as a file, one
 * person's own data, and the backups — and they are the same promise said
 * three times.
 *
 * Restoring is here too, though it was once kept out on purpose: SQLite must
 * not be open when its file is replaced. It never replaces the file — see
 * `rehydrate.ts` for how — and it restores from a snapshot on the server, from
 * a `.zip` somebody uploads, or from the backup bucket, which on a machine that
 * has just replaced the old one is the only place a snapshot is.
 */
import { useEffect, useState } from 'react';
import { api, ApiError } from '../../kernel/sync/api';
import { relativeTime, shortDate } from '../../kernel/design-system/format';
import { currentLocale, useT, type TranslationKey } from '../../kernel/i18n/i18n';
import { useSession } from '../../kernel/identity/session';
import { Empty } from '../../kernel/design-system/ui/empty';
import { Icon } from '../../kernel/design-system/ui/icon';
import { LeftOffSheet, type LeftOff } from '../../kernel/design-system/ui/left-off';
import { Sheet, useConfirm } from '../../kernel/design-system/ui/sheet';
import { useToast } from '../../kernel/design-system/ui/toast';
import { Button, buttonVariants } from '../../kernel/design-system/ui/button';
import { Input, formField } from '../../kernel/design-system/ui/field';

import { SectionHeading } from '../../kernel/design-system/ui/section';
import { cn } from '../../kernel/design-system/cn';
import { useMinute } from '../../kernel/design-system/minute';
import { fileDate, saveBlob, saveFromServer } from '../../kernel/files/save';

/*
 * The archives, the CSV, the personal export and the backups are streamed by
 * the server rather than fetched into a blob: an archive of a workspace with
 * its files in it can be hundreds of megabytes, and holding that in a tab to
 * hand it to the tab is a way to run out of memory in front of somebody. Where
 * it goes from there — the browser's downloads, or a phone's share sheet — is
 * `saveFromServer`'s business, in `kernel/files/save.ts`.
 */

/** A download small enough to build in the tab, so an error is still visible. */
async function saveJson(path: string, filename: string): Promise<void> {
  const doc = await api.get<unknown>(path);
  await saveBlob(new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' }), filename);
}

const oneDecimal = (value: number): string => value.toLocaleString(currentLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const mb = (bytes: number): string =>
  bytes >= 1_073_741_824 ? `${oneDecimal(bytes / 1_073_741_824)} GB` : `${oneDecimal(Math.max(0.1, bytes / 1_048_576))} MB`;

/* --------------------------------------------------------- the workspace */

interface Preview {
  workspace: string;
  projects: number;
  tasks: number;
  pages: number;
  people: number;
  files: number;
  fileBytes: number;
}

/** What an import answers with. `workspace` is missing where the archive held one project. */
interface WorkspaceArrived {
  workspace?: { id: string; name: string };
  /** Rules that arrived switched off, and what each one misses. */
  off?: LeftOff[];
}

export function WorkspaceTransfer() {
  const t = useT();
  const toast = useToast();
  const { workspaceId, role } = useSession();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [arriving, setArriving] = useState<{ name: string; kind: 'workspace' | 'archive'; file: File } | null>(null);
  const [off, setOff] = useState<LeftOff[] | null>(null);

  const mayExport = role === 'admin' || role === 'owner';

  useEffect(() => {
    if (!mayExport) return;
    setPreview(null);
    api.get<Preview>(`/api/workspaces/${workspaceId}/export/preview`)
      .then(setPreview)
      .catch(() => undefined);
  }, [workspaceId, mayExport]);

  /**
   * A file is inspected before it is imported, the same way the project
   * import already does it: what a document is, and how much of it there is,
   * are things to know before a workspace appears rather than after.
   */
  async function inspect(file: File): Promise<void> {
    if (file.name.endsWith('.zip')) {
      setArriving({ name: file.name, kind: 'archive', file });
      return;
    }
    try {
      const document_ = JSON.parse(await file.text());
      if (typeof document_?.format !== 'string' || !document_.format.startsWith('kolibri.workspace/')) {
        toast(t('transfer.notAWorkspace'));
        return;
      }
      setArriving({ name: String(document_.workspace?.name ?? file.name), kind: 'workspace', file });
    } catch {
      toast(t('transfer.failed'));
    }
  }

  async function importFile(): Promise<void> {
    if (!arriving) return;
    setBusy(true);
    try {
      const report = arriving.kind === 'archive'
        ? await api.postArchive<WorkspaceArrived>(
          '/api/import/archive', await arriving.file.arrayBuffer(),
        )
        : await api.post<WorkspaceArrived>(
          '/api/import/workspace', { document: JSON.parse(await arriving.file.text()) },
        );
      setArriving(null);
      if (!report.workspace) {
        toast(t('transfer.imported'));
        return;
      }
      toast(t('data.workspaceImported', { name: report.workspace.name }));
      // Its rules need a look first; the reload waits for the sheet to close.
      if (report.off?.length) return void setOff(report.off);
      // A new workspace is not in this tab's copy of anything, and stitching
      // one in by hand is how a stale cache happens. A reload is honest.
      setTimeout(() => window.location.assign('/'), 1200);
    } catch (problem) {
      toast(problem instanceof Error ? problem.message : t('transfer.failed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <SectionHeading tight>{t('data.exportWorkspace')}</SectionHeading>
      <p className="text-muted text-body">{t('data.exportWorkspaceHint')}</p>

      {!mayExport ? (
        <p className="text-label text-muted mb-3">{t('data.exportAdminOnly')}</p>
      ) : (
        <>
          {preview && (
            <div className="rounded border border-line bg-raised p-3.5 mb-3.5 text-body">
              <div className="flex items-center gap-2">
                <span className="flex-1 min-w-0">{t('data.exportContents')}</span>
                <strong>
                  {t('data.exportCounts', {
                    projects: preview.projects, tasks: preview.tasks, pages: preview.pages, people: preview.people,
                  })}
                </strong>
              </div>
              <div className="flex items-center gap-2">
                <span className="flex-1 min-w-0">{t('data.exportFiles')}</span>
                <strong>{preview.files ? `${preview.files} · ${mb(preview.fileBytes)}` : '—'}</strong>
              </div>
            </div>
          )}

          <div className="flex items-center gap-2 flex-wrap">
            <Button
              onClick={() => {
                void saveJson(`/api/workspaces/${workspaceId}/export`, `workspace-${fileDate()}.kolibri.json`)
                  .catch((problem) => toast(problem instanceof Error ? problem.message : t('transfer.failed')));
              }}
            >
              <Icon name="page" size={14} /> {t('data.exportJson')}
            </Button>
            <Button onClick={() => void saveFromServer(`/api/workspaces/${workspaceId}/export?format=zip`, `workspace-${fileDate()}.kolibri.zip`)}>
              <Icon name="archive" size={14} /> {t('data.exportZip')}
            </Button>
            <Button onClick={() => void saveFromServer(`/api/workspaces/${workspaceId}/export/tasks.csv`, `tasks-${fileDate()}.csv`)}>
              <Icon name="table" size={14} /> {t('data.exportCsv')}
            </Button>
          </div>
          <p className="text-label text-muted mt-1.5">{t('data.exportFormatsHint')}</p>
        </>
      )}

      <SectionHeading>{t('data.importWorkspace')}</SectionHeading>
      <p className="text-muted text-body">{t('data.importWorkspaceHint')}</p>
      <label className={cn(buttonVariants({}), 'cursor-pointer')}>
        <Icon name="plus" size={14} /> {t('data.importChoose')}
        <input
          type="file" accept=".json,.zip,application/json,application/zip" style={{ display: 'none' }}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void inspect(file);
          }}
        />
      </label>

      {arriving && (
        <Sheet
          title={t('data.importWorkspace')}
          onClose={() => setArriving(null)}
          footer={
            <>
              <Button onClick={() => setArriving(null)}>{t('action.cancel')}</Button>
              <Button variant="primary" disabled={busy} onClick={() => void importFile()}>
                {busy ? t('data.importing') : t('data.importConfirm')}
              </Button>
            </>
          }
        >
          <p>{t('data.importAbout', { name: arriving.name })}</p>
          <p className="text-body text-muted">{t('data.importNewWorkspace')}</p>
          <p className="text-body text-muted">{t('data.importPeople')}</p>
        </Sheet>
      )}
      {off && <LeftOffSheet off={off} onClose={() => window.location.assign('/')} />}
    </>
  );
}

/* ------------------------------------------------------------- my own data */

export function PersonalExport() {
  const t = useT();
  return (
    <>
      <SectionHeading>{t('data.mine')}</SectionHeading>
      <p className="text-muted text-body">{t('data.mineHint')}</p>
      <Button onClick={() => void saveFromServer('/api/me/export?download=1', `my-kolibri-data-${fileDate()}.json`)}>
        <Icon name="page" size={14} /> {t('data.mineDownload')}
      </Button>
    </>
  );
}

/* ---------------------------------------------------------------- backups */

interface Snapshot {
  name: string;
  size: number;
  created_at: string | null;
  counts: Record<string, number>;
  uploads: string;
  intact?: boolean;
  problem?: string;
}

interface Held {
  counts: Record<string, number>;
  uploads: number;
  replacing: { users: number; workspaces: number; tasks: number; unused: boolean };
}

/** How the last attempt to send to one place went — see `backup_deliveries`. */
interface Delivered {
  snapshot: string;
  attempted_at: number;
  ok: boolean;
  detail: string;
  delivered: string | null;
  delivered_at: number | null;
}

interface Place {
  kind: 's3' | 'email';
  configured: boolean;
  where: string;
  problem?: string;
  /** Written to when a backup fails, and sent no copies — `last` is then the last notice. */
  notices?: boolean;
  last: Delivered | null;
}

interface Sent {
  kind: 's3' | 'email';
  ok: boolean;
  detail: string;
}

interface BackupStatus {
  enabled: boolean;
  dir: string;
  hour: number;
  keep: number;
  offsite: boolean;
  /** Whether a restore can keep a copy of what it replaces. */
  keeps: boolean;
  destinations: Place[];
  total: number;
  size: string;
  snapshots: Snapshot[];
}

/** What the bucket holds, asked for separately because it waits on a network. */
interface Bucket {
  names: string[];
  where?: string;
  problem?: string;
}

const PLACE_NAME: Record<Place['kind'], TranslationKey> = { s3: 'backup.bucket', email: 'backup.email' };

/**
 * Backups cover the whole instance, so this is for whoever administers the
 * instance — not for an administrator of one workspace in it. Rather than
 * teach the session about that, the panel asks and hides itself when the
 * answer is no: one source of truth for the rule, on the server, where the
 * routes enforce it anyway.
 */
export function Backups() {
  useMinute(); // re-reads the ages below once a minute — `design-system/minute.ts`
  const t = useT();
  const toast = useToast();
  const { confirm, dialog } = useConfirm();
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [bucket, setBucket] = useState<Bucket | null>(null);
  const [allowed, setAllowed] = useState(true);
  const [busy, setBusy] = useState('');
  /**
   * A restore, waiting to be agreed to.
   *
   * `held` is what the snapshot turns out to contain, which is only knowable
   * for one already on the server — an uploaded file has not been sent yet,
   * and one in the bucket is not fetched until somebody agrees. The
   * confirmation says so rather than showing blanks.
   */
  const [restoring, setRestoring] = useState<{ name?: string; file?: File; bucket?: string; held?: Held } | null>(null);
  const [typed, setTyped] = useState('');

  const load = async () => {
    try {
      const next = await api.get<BackupStatus>('/api/admin/backups');
      setStatus(next);
      // The bucket's list waits on somebody else's network; the rest of the
      // panel does not wait with it.
      if (next.destinations.some((place) => place.kind === 's3' && place.configured)) {
        api.get<Bucket>('/api/admin/backups/bucket').then(setBucket).catch(() => setBucket(null));
      } else {
        setBucket(null);
      }
    } catch (problem) {
      if (problem instanceof ApiError && (problem.status === 403 || problem.status === 401)) setAllowed(false);
    }
  };
  useEffect(() => { void load(); }, []);

  if (!allowed || !status) return null;

  const act = async (what: string, run: () => Promise<unknown>, done: string) => {
    setBusy(what);
    try {
      await run();
      toast(done);
      await load();
    } catch (problem) {
      toast(problem instanceof Error ? problem.message : t('transfer.failed'));
    } finally {
      setBusy('');
    }
  };

  /**
   * One now, wherever the nightly one goes.
   *
   * A place that refused it is said by name rather than folded into "done": a
   * snapshot taken and not sent is the failure this whole panel is here to
   * make visible, and a green toast over it would be the opposite.
   */
  async function backUpNow(): Promise<void> {
    setBusy('take');
    try {
      const result = await api.post<{ kept: boolean; sent: Sent[] }>('/api/admin/backups');
      const failed = result.sent.find((sent) => !sent.ok);
      if (failed) toast(t('backup.sendFailed', { place: t(PLACE_NAME[failed.kind]), detail: failed.detail }));
      else if (result.sent.length) toast(t(result.kept ? 'backup.takenAndSent' : 'backup.sent', { places: result.sent.map((sent) => t(PLACE_NAME[sent.kind])).join(', ') }));
      else toast(t('backup.taken'));
      await load();
    } catch (problem) {
      toast(problem instanceof Error ? problem.message : t('transfer.failed'));
    } finally {
      setBusy('');
    }
  }

  /** Open the confirmation, having first asked what the snapshot holds. */
  async function askAbout(snapshot?: Snapshot, file?: File, remote?: string): Promise<void> {
    setTyped('');
    if (!snapshot) { setRestoring({ file, bucket: remote }); return; }
    setBusy(`inspect:${snapshot.name}`);
    try {
      setRestoring({ name: snapshot.name, held: await api.post<Held>(`/api/admin/backups/${snapshot.name}/inspect`) });
    } catch (problem) {
      toast(problem instanceof Error ? problem.message : t('transfer.failed'));
    } finally {
      setBusy('');
    }
  }

  /**
   * The one destructive thing on this screen.
   *
   * Afterwards nothing here is signed in — the sessions table was one of the
   * ones replaced — so there is no state left worth refreshing. Sending the
   * browser back to the sign-in page is both the honest next step and the
   * thing that makes every device fetch the restored data rather than merge
   * its own copy into it.
   */
  async function restore(): Promise<void> {
    if (!restoring) return;
    setBusy('restore');
    try {
      const report = restoring.file
        ? await api.postArchive<{ replaced?: string; replacedIn?: string }>('/api/admin/restore', await restoring.file.arrayBuffer())
        : restoring.bucket
          ? await api.post<{ replaced?: string; replacedIn?: string }>(`/api/admin/backups/bucket/${restoring.bucket}/restore`)
          : await api.post<{ replaced?: string; replacedIn?: string }>(`/api/admin/backups/${restoring.name}/restore`);
      setRestoring(null);
      toast(!report.replaced ? t('restore.done')
        : report.replacedIn === 'bucket' ? t('restore.doneKeptBucket', { name: report.replaced })
          : t('restore.doneKept', { name: report.replaced }));
      setTimeout(() => window.location.assign('/login'), 1800);
    } catch (problem) {
      toast(problem instanceof Error ? problem.message : t('transfer.failed'));
      setBusy('');
    }
  }

  const places = status.destinations.filter((place) => place.configured || place.problem);
  // With no directory, the newest thing that arrived anywhere is "the last".
  const lastAt = status.snapshots[0]?.created_at
    ? Date.parse(status.snapshots[0].created_at)
    : Math.max(0, ...status.destinations.map((place) => (place.notices ? 0 : place.last?.delivered_at ?? 0))) || null;

  return (
    <>
      <SectionHeading>{t('backup.title')}</SectionHeading>
      <p className="text-muted text-body">{t('backup.hint')}</p>

      {!status.enabled ? (
        <>
          <Empty icon="server" title={t('backup.off')} hint={t('backup.offHint')} />
          {places.filter((place) => place.problem).map((place) => (
            <p key={place.kind} className="text-label text-danger">{t(PLACE_NAME[place.kind])}: {place.problem}</p>
          ))}
        </>
      ) : (
        <>
          <div className="rounded border border-line bg-raised p-3.5 mb-3.5 text-body">
            <div className="flex items-center gap-2">
              <span className="flex-1 min-w-0">{t('backup.schedule')}</span>
              <strong>
                {status.dir
                  ? t('backup.scheduleValue', { hour: String(status.hour).padStart(2, '0'), keep: status.keep || t('backup.keepAll') })
                  : t('backup.scheduleDaily', { hour: String(status.hour).padStart(2, '0') })}
              </strong>
            </div>
            {status.dir && (
              <div className="flex items-center gap-2">
                <span className="flex-1 min-w-0">{t('backup.where')}</span>
                <strong className="truncate">{status.dir}</strong>
              </div>
            )}
            <div className="flex items-center gap-2">
              <span className="flex-1 min-w-0">{t('backup.last')}</span>
              <strong>{lastAt ? `${shortDate(lastAt)} · ${relativeTime(lastAt)}` : t('backup.never')}</strong>
            </div>
            {places.map((place) => <PlaceRow key={place.kind} place={place} />)}
            {!places.some((place) => !place.notices) && (
              <div className="flex items-center gap-2">
                <span className="flex-1 min-w-0">{t('backup.offsite')}</span>
                <strong>{t('backup.offsiteOff')}</strong>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap mb-3">
            <Button disabled={busy === 'take'} onClick={() => void backUpNow()}>
              <Icon name="refresh" size={14} /> {busy === 'take' ? t('backup.taking') : t('backup.now')}
            </Button>
          </div>

          {status.dir && (status.snapshots.length === 0 ? (
            <p className="text-label text-muted">{t('backup.none')}</p>
          ) : (
            <div className="rounded border border-line bg-raised p-0">
              {status.snapshots.map((snapshot) => (
                <div className="flex items-center gap-2 trash-row" key={snapshot.name} style={{ gap: 9 }}>
                  <Icon name="archive" size={15} className="text-muted" />
                  <span style={{ minWidth: 110 }}>{snapshot.name}</span>
                  <span className="flex-1 min-w-0 truncate text-muted text-label">
                    {Object.entries(snapshot.counts).map(([table, n]) => `${n} ${table}`).join(', ')}
                  </span>
                  <span className="text-muted text-label hide-sm">{mb(snapshot.size)}</span>
                  {snapshot.intact !== undefined && (
                    <span className={cn('text-label', snapshot.intact ? 'text-muted' : 'text-danger')}>
                      {snapshot.intact ? t('backup.intact') : t('backup.damaged')}
                    </span>
                  )}
                  <Button
                    size="sm"
                    disabled={busy === snapshot.name}
                    onClick={() => void act(snapshot.name, () => api.post(`/api/admin/backups/${snapshot.name}/verify`), t('backup.verified'))}
                  >
                    <Icon name="shield" size={13} /> {t('backup.verify')}
                  </Button>
                  <Button size="sm" onClick={() => void saveFromServer(`/api/admin/backups/${snapshot.name}/download`, `kolibri-${snapshot.name}.zip`)}>
                    <Icon name="archive" size={13} /> {t('backup.download')}
                  </Button>
                  <Button
                    size="sm"
                    disabled={busy === `inspect:${snapshot.name}`}
                    onClick={() => void askAbout(snapshot)}
                  >
                    <Icon name="refresh" size={13} /> {t('restore.action')}
                  </Button>
                  <Button
                    size="sm" variant="danger" title={t('action.delete')}
                    onClick={async () => {
                      if (!(await confirm(t('backup.deleteConfirm', { name: snapshot.name })))) return;
                      await act(snapshot.name, () => api.delete(`/api/admin/backups/${snapshot.name}`), t('backup.deleted'));
                    }}
                  >
                    <Icon name="trash" size={13} />
                  </Button>
                </div>
              ))}
            </div>
          ))}

          {/* The bucket's own list, which on a machine that has just replaced
              the old one is the only list there is. */}
          {bucket && (
            <>
              <p className="text-label font-medium text-soft mt-3 mb-1.5">{t('backup.inBucket', { where: bucket.where ?? '' })}</p>
              {bucket.problem ? (
                <p className="text-label text-danger">{bucket.problem}</p>
              ) : bucket.names.length === 0 ? (
                <p className="text-label text-muted">{t('backup.bucketEmpty')}</p>
              ) : (
                <div className="rounded border border-line bg-raised p-0">
                  {bucket.names.map((name) => (
                    <div className="flex items-center gap-2 trash-row" key={name} style={{ gap: 9 }}>
                      <Icon name="archive" size={15} className="text-muted" />
                      <span className="flex-1 min-w-0">{name}</span>
                      <Button size="sm" disabled={busy === 'restore'} onClick={() => void askAbout(undefined, undefined, name)}>
                        <Icon name="refresh" size={13} /> {t('restore.action')}
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          <p className="text-label text-muted mt-2">{t('backup.restoreHint')}</p>
        </>
      )}

      {/* Offered whether or not this instance takes its own backups: an
          instance deployed somewhere new has none of its own yet, and this is
          the file it has instead. */}
      <SectionHeading>{t('restore.upload')}</SectionHeading>
      <p className="text-muted text-body">{t('restore.uploadHint')}</p>
      <label className={cn(buttonVariants({}), 'cursor-pointer')}>
        <Icon name="refresh" size={14} /> {t('restore.choose')}
        <input
          type="file" accept=".zip,application/zip" style={{ display: 'none' }}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void askAbout(undefined, file);
          }}
        />
      </label>

      {restoring && (
        <Sheet
          title={t('restore.title')}
          onClose={() => setRestoring(null)}
          footer={
            <>
              <Button onClick={() => setRestoring(null)}>{t('action.cancel')}</Button>
              <Button
                variant="danger"
                disabled={busy === 'restore' || typed.trim().toLowerCase() !== t('restore.word').toLowerCase()}
                onClick={() => void restore()}
              >
                {busy === 'restore' ? t('restore.working') : t('restore.confirm')}
              </Button>
            </>
          }
        >
          <p>
            {restoring.file ? t('restore.aboutFile', { name: restoring.file.name })
              : restoring.bucket ? t('restore.aboutBucket', { name: restoring.bucket })
                : t('restore.about', { name: restoring.name ?? '' })}
          </p>

          {restoring.held && (
            <div className="rounded border border-line bg-raised p-3.5 my-2 text-body">
              <div className="flex items-center gap-2">
                <span className="flex-1 min-w-0">{t('restore.arriving')}</span>
                <strong>
                  {Object.entries(restoring.held.counts).map(([table, n]) => `${n} ${table}`).join(', ')}
                  {restoring.held.uploads ? `, ${restoring.held.uploads} files` : ''}
                </strong>
              </div>
              <div className="flex items-center gap-2">
                <span className="flex-1 min-w-0">{t('restore.going')}</span>
                <strong>
                  {t('restore.goingValue', {
                    users: restoring.held.replacing.users,
                    workspaces: restoring.held.replacing.workspaces,
                    tasks: restoring.held.replacing.tasks,
                  })}
                </strong>
              </div>
            </div>
          )}

          {/* Said in this order on purpose: the irreversible part, then the
              thing that makes it survivable, then what happens next. */}
          <p className="text-body text-danger">
            {restoring.held?.replacing.unused ? t('restore.emptyInstance') : t('restore.replaces')}
          </p>
          <p className="text-body text-muted">{status.keeps ? t('restore.safety') : t('restore.noSafety')}</p>
          <p className="text-body text-muted">{t('restore.signedOut')}</p>
          <p className="text-body text-muted">{t('restore.secret')}</p>

          <div className={formField}>
            <label htmlFor="restore-confirm">{t('restore.typeToConfirm', { word: t('restore.word') })}</label>
            <Input
              id="restore-confirm" value={typed} autoComplete="off"
              onChange={(event) => setTyped(event.target.value)}
            />
          </div>
        </Sheet>
      )}
      {dialog}
    </>
  );
}

/**
 * One place backups go, and how the last night there went.
 *
 * A failure is said with its own words and with when it last worked, because
 * "failed" alone does not tell anybody whether that was last night or since
 * March — and since March is the failure this panel exists to catch.
 */
function PlaceRow({ place }: { place: Place }) {
  const t = useT();
  const last = place.last;
  // The label keeps its width and the address gives way: a bucket's host and
  // path are long, and on a phone they are the part worth truncating.
  return (
    <div className="flex items-start gap-2">
      <span className="shrink-0">{t(PLACE_NAME[place.kind])}</span>
      <span className="flex-1 min-w-0 text-right">
        <strong className="block truncate">{place.where}</strong>
        {place.problem ? (
          <span className="block text-label text-danger">{place.problem}</span>
        ) : place.notices ? (
          <>
            <span className="block text-label text-muted">{t('backup.onlyFailures')}</span>
            {last && (last.ok
              ? <span className="block text-label text-muted">{t('backup.toldAt', { when: relativeTime(last.attempted_at) })}</span>
              : <span className="block text-label text-danger">{t('backup.notTold', { when: relativeTime(last.attempted_at), detail: last.detail })}</span>)}
          </>
        ) : !last ? (
          <span className="block text-label text-muted">{t('backup.notYet')}</span>
        ) : last.ok ? (
          <span className="block text-label text-muted">{t('backup.arrived', { name: last.snapshot, when: relativeTime(last.attempted_at) })}</span>
        ) : (
          <>
            <span className="block text-label text-danger">{t('backup.failedAt', { when: relativeTime(last.attempted_at), detail: last.detail })}</span>
            <span className="block text-label text-muted">
              {last.delivered_at ? t('backup.lastArrived', { when: relativeTime(last.delivered_at) }) : t('backup.neverArrived')}
            </span>
          </>
        )}
      </span>
    </div>
  );
}
