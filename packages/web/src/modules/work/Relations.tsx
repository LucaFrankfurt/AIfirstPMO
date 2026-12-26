import { RELATION_KINDS, type RelationKind, type Task } from '@kolibri/shared';
import { list, useQuery } from '../../kernel/sync/store';
import { create, remove, update } from '../../kernel/sync/mutations';
import { relationKey, useT } from '../../kernel/i18n/i18n';
import { Icon } from '../../kernel/design-system/ui/icon';
import { MenuButton, type MenuGroup } from '../../kernel/design-system/ui/menu-button';
import { StateDot } from '../../kernel/design-system/ui/marks';
import { Button } from '../../kernel/design-system/ui/button';
import { Input } from '../../kernel/design-system/ui/field';
import { Chip } from '../../kernel/design-system/ui/chip';
import { stateOf } from './task-parts';

/** The other side of a relation, so an incoming row reads correctly. */
const INVERSE: Record<RelationKind, RelationKind> = {
  blocks: 'blocked_by',
  blocked_by: 'blocks',
  relates_to: 'relates_to',
  duplicates: 'duplicated_by',
  duplicated_by: 'duplicates',
};

export function Relations({ task, onOpen }: { task: Task; onOpen: (task: Task) => void }) {
  const t = useT();
  const outgoing = useQuery(() => list('relation', (r) => r.task_id === task.id), [task.id]);
  const incoming = useQuery(() => list('relation', (r) => r.related_task_id === task.id), [task.id]);
  const candidates = useQuery(
    () => list('task', (t) => t.workspace_id === task.workspace_id && t.id !== task.id && !t.archived).slice(0, 300),
    [task.workspace_id, task.id],
  );

  const rows = [
    ...outgoing.map((relation) => ({
      id: relation.id,
      kind: relation.kind as RelationKind,
      lag: relation.lag ?? 0,
      // Lag belongs to the link, so it is only editable from the side that
      // *owns* it — the blocker. Showing the same number twice, editable from
      // both, would be two people editing one row from two pages.
      ownsLag: relation.kind === 'blocks',
      other: list('task', (t) => t.id === relation.related_task_id)[0],
    })),
    ...incoming.map((relation) => ({
      id: relation.id,
      kind: INVERSE[relation.kind as RelationKind] ?? 'relates_to',
      lag: relation.lag ?? 0,
      ownsLag: false,
      other: list('task', (t) => t.id === relation.task_id)[0],
    })),
  ].filter((row) => row.other);

  /*
   * Two steps: the kind of link first, then the task (#225).
   *
   * It was one flat menu with every kind as a heading and the same sixty tasks
   * under each — five copies of one list, and "blocked by" was below three
   * hundred rows of "blocks". A drawer per kind asks the question that has five
   * answers before the one that has hundreds, and only one copy of the list is
   * ever on screen, so the drawer can hold every candidate instead of sixty and
   * its own search box reaches the tasks the cap used to hide.
   *
   * No search at the top on purpose: there, a query flattens the drawers, and
   * the first thing this menu should show is the five kinds, not a box.
   */
  const addItems: MenuGroup[] = RELATION_KINDS.map((kind) => ({
    id: `relation-${kind}`,
    label: t(relationKey(kind)),
    search: true,
    empty: t('relation.noCandidates'),
    items: candidates.map((candidate) => ({
      id: `${kind}-${candidate.id}`,
      label: `${candidate.identifier} ${candidate.title}`,
      // "Blocked by" is stored from the blocker's side, as the importer and the
      // MCP tool store it: the timeline, the planner and the schedule read
      // `blocks`, and a row the other way round showed here and moved nothing.
      onSelect: () => create('relation', kind === 'blocked_by'
        ? { task_id: candidate.id, related_task_id: task.id, kind: 'blocks' }
        : { task_id: task.id, related_task_id: candidate.id, kind }),
    })),
  }));

  return (
    <section className="mb-[18px]">
      <div className="flex items-center gap-2 mb-1.5">
        <strong className="text-body">{t('relation.title')}</strong>
        <span className="flex-1 min-w-0" />
        <MenuButton variant="ghost" size="sm" items={addItems}>
          <Icon name="link" size={14} /> {t('relation.link')}
        </MenuButton>
      </div>

      {!rows.length && <span className="text-muted text-label">{t('relation.none')}</span>}

      {rows.map((row) => {
        const state = stateOf(row.other);
        return (
          <div key={row.id} className="flex items-center gap-2" style={{ padding: '5px 0', borderTop: '1px solid var(--line)' }}>
            <Chip>{t(relationKey(row.kind))}</Chip>
            <Button variant="ghost" size="sm" className="flex-1 min-w-0" style={{ justifyContent: 'flex-start' }} onClick={() => onOpen(row.other)}>
              <StateDot group={state?.group_key} color={state?.color} />
              <span className="mono font-mono text-label text-muted">{row.other.identifier}</span>
              <span className="truncate">{row.other.title}</span>
            </Button>
            {row.ownsLag && (
              <label className="flex items-center gap-1 text-label" title={t('relation.lagHint')}>
                <span className="text-muted hide-sm">{t('relation.lag')}</span>
                <Input type="number" min={0} max={365} style={{ width: 62 }}
                  aria-label={t('relation.lag')}
                  value={row.lag}
                  onChange={(event) => update('relation', row.id, {
                    // Never negative: a lead time would say this may start
                    // before its blocker ends, which is the one rule the
                    // scheduler exists to keep.
                    lag: Math.max(0, Math.min(365, Math.round(Number(event.target.value) || 0))),
                  })}
                />
              </label>
            )}
            <Button variant="ghost" size="iconSm" title={t('relation.remove')} onClick={() => remove('relation', row.id)}>
              <Icon name="close" size={13} />
            </Button>
          </div>
        );
      })}
    </section>
  );
}
