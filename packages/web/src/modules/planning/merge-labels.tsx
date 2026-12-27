/**
 * Ten labels called "Bug", offered as one.
 *
 * The sentence stands above the workspace's own labels, because that is where
 * they end up. What is offered is worked out by the server and not from this
 * device's copy: it is a rewrite of every task that wears one, and the numbers
 * somebody agrees to have to be the ones it will act on. The way back is kept
 * there too, so it is offered here for as long as it exists and not only for
 * the seconds a snackbar stands.
 */
import { useEffect, useState } from 'react';
import { useCanWrite, useSession } from '../../kernel/identity/session';
import { useI18n } from '../../kernel/i18n/i18n';
import { relativeTime } from '../../kernel/design-system/format';
import { useMinute } from '../../kernel/design-system/minute';
import { Button } from '../../kernel/design-system/ui/button';
import { chipDot } from '../../kernel/design-system/ui/chip';
import { DataTable, Td, Th, Tr } from '../../kernel/design-system/ui/data-table';
import { Sheet } from '../../kernel/design-system/ui/sheet';
import { useAction, useToast } from '../../kernel/design-system/ui/toast';
import { api } from '../../kernel/sync/api';
import { list, useQuery } from '../../kernel/sync/store';
import { flush, pull } from '../../kernel/sync/sync';

interface Group {
  key: string;
  name: string;
  color: string;
  labels: string[];
  shared: boolean;
  projects: { id: string; name: string }[];
  tasks: number;
  pages: number;
  /** Rules and buttons. */
  rules: number;
  views: number;
  templates: number;
}
interface Found { groups: Group[]; last: { id: string; at: number; labels: number } | null }

/** As many project names as a line or two holds. */
const NAMED = 5;
const note = 'my-3 flex flex-wrap items-center gap-2.5 rounded border border-line-strong px-3 py-2.5 text-body';

export function MergeLabels() {
  useMinute(); // re-reads the age below once a minute — `design-system/minute.ts`
  const { t, locale } = useI18n();
  const toast = useToast();
  const { workspaceId } = useSession();
  const canWrite = useCanWrite();
  const { run, busy } = useAction();
  const [found, setFound] = useState<Found | null>(null);
  const [open, setOpen] = useState(false);
  // Asked again when a label comes or goes, here or on somebody else's screen.
  const known = useQuery(() => list('label', (label) => label.workspace_id === workspaceId).map((label) => label.id).sort().join(), [workspaceId]);
  useEffect(() => {
    if (!canWrite || !workspaceId) return undefined;
    let mine = true;
    // Without a connection there is nothing to offer, which is no error.
    api.post<Found>(`/api/workspaces/${workspaceId}/labels/merge`, {}).then((next) => { if (mine) setFound(next); }).catch(() => undefined);
    return () => { mine = false; };
  }, [workspaceId, canWrite, known]);

  const undo = (id: string) => run(async () => {
    const { left } = await api.post<{ left: string[] }>(`/api/workspaces/${workspaceId}/labels/merge/${id}/undo`);
    await pull();
    setFound(await api.post<Found>(`/api/workspaces/${workspaceId}/labels/merge`, {}));
    toast(left.length ? t('labels.merge.left', { count: left.length, names: named(left, locale) }) : t('labels.merge.undone'));
  });
  const merge = (names: string[]) => run(async () => {
    // What this device has not sent yet names the old labels.
    await flush();
    const done = await api.post<{ id: string; labels: number }>(`/api/workspaces/${workspaceId}/labels/merge`, { names, dry_run: false });
    await pull();
    setFound(await api.post<Found>(`/api/workspaces/${workspaceId}/labels/merge`, {}));
    setOpen(false);
    toast(t('labels.merge.done', { count: done.labels }), { label: t('action.undo'), run: () => void undo(done.id) });
  });

  if (!canWrite || !found) return null;
  const { groups, last } = found;
  return (
    <>
      {groups.length > 0 && (
        <div className={note} role="status">
          <span className="min-w-0 flex-1 basis-56">{t('labels.merge.note', { count: groups.length, names: some(groups.map((group) => group.name), locale, t('import.andMore', { count: groups.length - NAMED })) })}</span>
          <Button size="sm" onClick={() => setOpen(true)}>{t('labels.merge.open')}</Button>
        </div>
      )}
      {last && (
        <div className={note} role="status">
          <span className="min-w-0 flex-1 basis-56">{t('labels.merge.last', { count: last.labels, when: relativeTime(last.at) })}</span>
          <Button size="sm" disabled={busy} onClick={() => void undo(last.id)}>{t('action.undo')}</Button>
        </div>
      )}
      {open && <Preview groups={groups} busy={busy} onClose={() => setOpen(false)} onMerge={merge} />}
    </>
  );
}

const named = (names: string[], locale: string): string => new Intl.ListFormat(locale, { type: 'conjunction' }).format(names);
/** The first few, and how many more there are. */
const some = (names: string[], locale: string, more: string): string => (names.length > NAMED + 1 ? `${names.slice(0, NAMED).join(', ')} ${more}` : named(names, locale));

function Preview({ groups, busy, onClose, onMerge }: { groups: Group[]; busy: boolean; onClose: () => void; onMerge: (names: string[]) => void }) {
  const { t, locale } = useI18n();
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const chosen = groups.filter((group) => !left.has(group.key));
  const count = chosen.reduce((sum, group) => sum + group.labels.length, 0);
  const toggle = (key: string) => setLeft((now) => {
    const next = new Set(now);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  return (
    <Sheet
      title={t('labels.merge.title')} onClose={onClose}
      footer={(
        <>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button variant="primary" disabled={busy || !chosen.length} onClick={() => onMerge(chosen.map((group) => group.key))}>
            {t('labels.merge.run', { count })}
          </Button>
        </>
      )}
    >
      <p className="mt-0 text-body text-muted">{t('labels.merge.hint')}</p>
      <DataTable>
        {/* On a sheet, which is a shade lighter than the page a heading is painted for. */}
        <thead><tr>{(['label', 'today', 'worn'] as const).map((head) => <Th className="bg-raised" key={head}>{t(`labels.merge.${head}`)}</Th>)}</tr></thead>
        <tbody>
          {groups.map((group) => {
            const where = [
              ...(group.projects.length ? [t('labels.merge.in', { count: group.projects.length })] : []),
              ...(group.shared ? [t('labels.merge.everywhere')] : []),
            ];
            const worn = (['tasks', 'pages', 'rules', 'views', 'templates'] as const)
              .filter((what) => group[what]).map((what) => t(`labels.merge.${what}`, { count: group[what] }));
            return (
              <Tr key={group.key}>
                <Td wraps className="align-top">
                  <label className="flex min-h-6 cursor-pointer items-start gap-2">
                    <input
                      type="checkbox" className="mt-0.5 flex-none" checked={!left.has(group.key)} aria-label={t('labels.merge.choose', { name: group.name })}
                      onChange={() => toggle(group.key)}
                    />
                    <span className={`${chipDot} mt-1.5`} style={{ background: group.color }} />
                    <span className="min-w-0 break-words font-medium">{group.name}</span>
                  </label>
                </Td>
                <Td wraps className="align-top">
                  <span className="block">{t('labels.merge.count', { count: group.labels.length })} {named(where, locale)}</span>
                  <span className="block text-label text-muted">
                    {some(group.projects.map((project) => project.name), locale, t('import.andMore', { count: group.projects.length - NAMED }))}
                  </span>
                </Td>
                <Td wraps className="align-top">{worn.length ? worn.map((what) => <span className="block" key={what}>{what}</span>) : <span className="text-muted">{t('labels.merge.unused')}</span>}</Td>
              </Tr>
            );
          })}
        </tbody>
      </DataTable>
      <p className="mb-0 mt-3 text-label text-muted">{t('labels.merge.back')}</p>
    </Sheet>
  );
}
