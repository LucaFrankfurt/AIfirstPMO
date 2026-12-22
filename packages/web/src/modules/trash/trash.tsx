/**
 * Things that were deleted or archived, and the way back.
 *
 * Nothing is ever really deleted: a delete stamps `deleted_at` and the row
 * keeps syncing as a tombstone, which is what lets two devices agree about a
 * deletion at all. So the data for this screen was already on the device — it
 * was simply the one thing the store filtered out and no screen asked for.
 *
 * Archiving is the other half of the same question. It is a different act —
 * "done with, keep it" rather than "gone" — but somebody looking for a task
 * that has left the board does not know which of the two happened to it.
 */
import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { matchesTerms, parseTerms, type EntityName } from '@kolibri/shared';
import { api } from '../../kernel/sync/api';
import { relativeTime } from '../../kernel/design-system/format';
import { useT, type TranslationKey } from '../../kernel/i18n/i18n';
import { restore, update } from '../../kernel/sync/mutations';
import { byId, listAll } from '../../kernel/sync/store';
import { useQuery } from '../../kernel/sync/store';
import { pull } from '../../kernel/sync/sync';
import { useMemberMap, useSession } from '../../kernel/identity/session';
import { Button } from '../../kernel/design-system/ui/button';
import { Input } from '../../kernel/design-system/ui/field';
import { SectionHeading } from '../../kernel/design-system/ui/section';
import { Empty } from '../../kernel/design-system/ui/empty';
import { Icon } from '../../kernel/design-system/ui/icon';
import { useConfirm } from '../../kernel/design-system/ui/sheet';
import { useToast } from '../../kernel/design-system/ui/toast';
import { useMinute } from '../../kernel/design-system/minute';
import { Segmented, SegmentedItem } from '../../kernel/design-system/ui/segmented';

/** What can end up in here, and what to call it. */
const KINDS: { entity: EntityName; label: TranslationKey; icon: string }[] = [
  { entity: 'task', label: 'trash.kindTask', icon: 'check' },
  { entity: 'page', label: 'trash.kindPage', icon: 'page' },
  { entity: 'project', label: 'trash.kindProject', icon: 'folder' },
  { entity: 'cycle', label: 'trash.kindCycle', icon: 'cycle' },
  { entity: 'module', label: 'trash.kindModule', icon: 'target' },
  { entity: 'comment', label: 'trash.kindComment', icon: 'inbox' },
  // A deleted channel hides the room and keeps everything said in it, so
  // putting it back is putting the conversation back. Messages are not listed:
  // a message somebody deleted should stay deleted, and a list of them would
  // be a way to read what was withdrawn.
  { entity: 'channel', label: 'trash.kindChannel', icon: 'chat' },
  // A deleted product takes its prices, costs, people and parts with it — see
  // `tombstoneProductChildren` — so putting it back puts the whole catalogue
  // entry back. Listed for the same reason a project is: it is the row somebody
  // deletes by mistake and the one they most want to undo.
  { entity: 'product', label: 'trash.kindProduct', icon: 'tag' },
  // An incident is a record a review, a report and somebody's email all quote
  // by number, and the number is never handed out again — so the deleted one
  // is the only `INC-7` there will ever be, and putting it back is the undo.
  { entity: 'incident', label: 'trash.kindIncident', icon: 'alert' },
  // A removed file goes to the trash like everything else — the server keeps
  // it there, and `delete_attachment` said so — but this list never showed one,
  // so the only way back for a file somebody removed by mistake was an
  // assistant that knew its id.
  { entity: 'attachment', label: 'trash.kindFile', icon: 'attach' },
];

interface Entry {
  entity: EntityName;
  label: TranslationKey;
  icon: string;
  id: string;
  title: string;
  when: number;
  where: string | null;
}

/**
 * Deleted rows are the one thing `list()` hides, so this reads through
 * `listAll`. That is the whole reason the screen can exist without a new
 * endpoint: the tombstones are already here.
 */
function useRecoverable(workspaceId: string, mode: 'deleted' | 'archived'): Entry[] {
  return useQuery(() => {
    const out: Entry[] = [];
    for (const { entity, label, icon } of KINDS) {
      for (const row of listAll(entity)) {
        const record = row as Record<string, any>;
        if (record.workspace_id !== workspaceId) continue;
        // A channel records when it was archived rather than that it was; the
        // rest carry a flag. Both mean the same thing to this screen.
        const isArchived = record.archived_at ? true : !!record.archived;
        if (mode === 'deleted' ? !record.deleted_at : record.deleted_at || !isArchived) continue;
        // Archiving is not a concept for a comment, and a deleted comment
        // belongs to a task that may itself be gone.
        if (mode === 'archived' && (entity === 'comment' || entity === 'cycle')) continue;

        const project = record.project_id ? byId('project', record.project_id) : undefined;
        // A roadmap topic is a row of `products` and not a product, so the
        // label is read off the row rather than off the table. The first kind
        // here whose name depends on the row; putting it back is the same
        // restore either way, and it comes back a topic.
        const topic = entity === 'product' && record.kind === 'topic';
        out.push({
          entity,
          label: topic ? 'trash.kindTopic' : label,
          icon: topic ? 'roadmap' : icon,
          id: record.id,
          title: String(record.title ?? record.name
            ?? (record.summary !== undefined ? `${record.identifier ?? ''} ${record.summary}`.trim() : null)
            ?? record.body ?? '').slice(0, 120) || '—',
          when: Number(mode === 'deleted' ? record.deleted_at : record.updated_at) || 0,
          where: project?.name ?? null,
        });
      }
    }
    return out.sort((a, b) => b.when - a.when);
  }, [workspaceId, mode]);
}

export function Trash() {
  useMinute(); // re-reads the ages below once a minute — `design-system/minute.ts`
  const t = useT();
  const { workspaceId, role } = useSession();
  const toast = useToast();
  const members = useMemberMap();
  const { confirm, dialog } = useConfirm();
  // `?show=archived` opens on the archived list rather than the deleted one,
  // so a link from somewhere that hid something — chat, when a channel is
  // archived out of its list — lands on the thing it is talking about instead
  // of next to it.
  const [params] = useSearchParams();
  const [mode, setMode] = useState<'deleted' | 'archived'>(
    params.get('show') === 'archived' ? 'archived' : 'deleted',
  );
  const [query, setQuery] = useState('');
  const [emptying, setEmptying] = useState(false);
  const canEmpty = role === 'owner' || role === 'admin';

  const entries = useRecoverable(workspaceId, mode);
  const shown = useMemo(() => {
    // The same reading the search box does, rather than a substring of a
    // lower-cased title: what is in here is mostly named in German, and a
    // deleted page is looked for by half-remembering what it was called.
    const terms = parseTerms(query);
    return (terms.length ? entries.filter((entry) => matchesTerms(entry.title, terms)) : entries).slice(0, 200);
  }, [entries, query]);

  const bring = (entry: Entry) => {
    if (mode === 'deleted') restore(entry.entity, entry.id);
    else if (entry.entity === 'channel') update(entry.entity, entry.id, { archived_at: null });
    else update(entry.entity, entry.id, { archived: 0 });
    toast(t('trash.restored', { title: entry.title }));
  };

  /**
   * The one irreversible button in the app, so it says so.
   *
   * It is a server call rather than a local change: a purge is the server
   * removing the rows and putting a marker in their place, which is then how
   * every other device learns to forget the same things. Pulling straight
   * afterwards is what makes this screen empty itself.
   */
  const empty = async () => {
    const count = entries.length;
    if (!count) return;
    if (!await confirm(t('trash.emptyConfirm', { count }), t('trash.emptyAction'))) return;
    setEmptying(true);
    try {
      const done = await api.post<{ purged: number }>(`/api/workspaces/${workspaceId}/trash/empty`, {});
      await pull();
      toast(t('trash.emptied', { count: done.purged }));
    } catch (problem) {
      toast(problem instanceof Error ? problem.message : t('trash.emptyFailed'));
    } finally {
      setEmptying(false);
    }
  };

  return (
    <>
      <SectionHeading tight>{t('trash.title')}</SectionHeading>
      <p className="text-muted text-body">{t('trash.intro')}</p>

      <div className="flex items-center flex-wrap gap-1.5" style={{ margin: '12px 0' }}>
        <Segmented>
          {(['deleted', 'archived'] as const).map((which) => (
            <SegmentedItem key={which} pressed={mode === which} onClick={() => setMode(which)}>
              {t(which === 'deleted' ? 'trash.tabDeleted' : 'trash.tabArchived')}
            </SegmentedItem>
          ))}
        </Segmented>
        <Input
          className="flex-1 min-w-0"
          style={{ minWidth: 160 }}
          placeholder={t('trash.filter')}
          aria-label={t('trash.filter')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {mode === 'deleted' && canEmpty && entries.length > 0 && (
          <Button variant="danger" size="sm" disabled={emptying} onClick={() => void empty()}>
            <Icon name="trash" size={13} />
            {emptying ? t('action.working') : t('trash.emptyAction')}
          </Button>
        )}
      </div>

      {shown.length === 0 ? (
        <Empty
          icon={mode === 'deleted' ? 'trash' : 'archive'}
          title={t(mode === 'deleted' ? 'trash.emptyDeleted' : 'trash.emptyArchived')}
          hint={t('trash.emptyHint')}
        />
      ) : (
        <div className="rounded border border-line bg-raised p-0">
          {shown.map((entry) => (
            <div className="flex items-center gap-2 trash-row" key={`${entry.entity}-${entry.id}`} style={{ gap: 9 }}>
              <Icon name={entry.icon} size={14} />
              <span className="text-muted text-caption" style={{ minWidth: 62 }}>{t(entry.label)}</span>
              <span className="flex-1 min-w-0 truncate">{entry.title}</span>
              {entry.where && <span className="text-muted truncate hide-sm text-label" style={{ maxWidth: 130 }}>{entry.where}</span>}
              <span className="text-muted text-label">{entry.when ? relativeTime(entry.when) : ''}</span>
              <Button size="sm" onClick={() => bring(entry)}>{t('trash.restore')}</Button>
            </div>
          ))}
          {entries.length > shown.length && (
            <div className="flex items-center gap-2 trash-row">
              <span className="text-muted text-label">{t('trash.andMore', { count: entries.length - shown.length })}</span>
            </div>
          )}
        </div>
      )}

      <p className="text-label text-muted mt-2.5">{t('trash.retentionHint')}</p>
      {mode === 'deleted' && canEmpty && <p className="text-label text-muted">{t('trash.emptyHintWhat')}</p>}
      {dialog}
      {/* `members` is read so a future "deleted by" column has it to hand; the
          delete itself is not attributed on the row today. */}
      <span hidden>{members.size}</span>
    </>
  );
}
