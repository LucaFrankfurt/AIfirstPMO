/**
 * Telling people a product moved on the roadmap.
 *
 * The question this answers is the one sales asks delivery every week: "is it a
 * pilot yet?" Being told the day it becomes one is the point of the roadmap
 * having rungs at all.
 *
 * Here in the products module rather than as another branch in `notify`, and
 * the difference is the one `docs/modules.md` draws under finding 2: the
 * branches left in `notify` are the same effect for every entity with a field
 * mapping each — which field holds prose, what a row is called — and they are
 * on their way to being a descriptor. Who hears that a product changed rung is
 * a rule about products, and a rule belongs to the module that knows what a
 * rung is. It fills the same port `notify` does, `onCommitted`, so it runs once
 * the write cannot be taken back: a notification reaches a phone, and a
 * rollback does not call it back.
 */
import type { EntityName } from '@kolibri/shared';
import { get, type Row } from '../../kernel/platform/db/index.ts';
import { hasFeature } from '../../kernel/platform/features.ts';
import { translatorFor } from '../../kernel/i18n/i18n.ts';
import { onCommitted, parseIds, type WriteOpts } from '../../kernel/write-path/repo.ts';
import { createNotification } from '../notifications/notify.ts';

type Translator = ReturnType<typeof translatorFor>;

/**
 * A product or a topic that moved up or down the ladder tells its watchers and
 * its owner — and nobody else.
 *
 * It fires on a change of `stage`, and on a topic becoming a product, which is
 * the other day somebody selling it wants to know about. Not on a new target
 * date or a changed text: a bell that rings for every edit teaches people to
 * ignore it, the argument the page watchers in `notify` make.
 *
 * The owner is in by default — whoever answers for a product hears when
 * somebody else moves it — and the actor is out, as everywhere. A watcher who
 * has since left the workspace is left out rather than told about a product
 * they can no longer open. A workspace with products switched off tells nobody.
 */
function tellWatchers(row: Row, before: Row | undefined, opts: WriteOpts): void {
  if (!before || row.deleted_at || !row.workspace_id) return;
  if (!hasFeature(String(row.workspace_id), 'products')) return;
  const moved = (before.stage ?? null) !== (row.stage ?? null);
  const converted = before.kind === 'topic' && row.kind !== 'topic';
  if (!moved && !converted) return;

  const audience = new Set([...parseIds(row.watchers), row.owner_id ? String(row.owner_id) : ''].filter(Boolean));
  audience.delete(opts.actorId);
  for (const userId of audience) {
    const member = get(
      `SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND deleted_at IS NULL`,
      row.workspace_id, userId,
    );
    if (!member) continue;
    const t = translatorFor(userId);
    const stage = t(`notify.stage.${row.stage ?? 'unassessed'}` as Parameters<Translator>[0]);
    createNotification({
      workspaceId: String(row.workspace_id),
      userId,
      kind: 'product',
      title: converted
        ? t('notify.productConverted', { name: String(row.name) })
        : t('notify.productStage', { name: String(row.name), stage }),
      body: null,
      productId: String(row.id),
      actorId: opts.actorId,
    });
  }
}

/**
 * Never fatal, for the reason none of `notify` is: losing somebody's change of
 * rung because telling a colleague about it failed is the worse half.
 */
function listen(entity: EntityName, row: Row, before: Row | undefined, changed: Record<string, unknown>, opts: WriteOpts): void {
  if (entity !== 'product') return;
  try {
    tellWatchers(row, before, opts);
  } catch (error) {
    console.error('[roadmap] could not tell anybody a product moved', error);
  }
}

export const installRoadmapNotices = (): void => onCommitted(listen);
