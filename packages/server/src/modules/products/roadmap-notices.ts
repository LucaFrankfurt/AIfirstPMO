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
 * It fires on a change of `stage`, on a topic becoming a product, and on a
 * product being taken off the roadmap or put back — the days somebody selling
 * it wants to know about. Not on a new target date or a changed text: a bell
 * that rings for every edit teaches people to ignore it, the argument the page
 * watchers in `notify` make.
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
  const hidden = hiddenMove(row, before);
  if (!moved && !converted && !hidden) return;

  for (const userId of audienceOf(row, opts)) {
    const t = translatorFor(userId);
    const tell = (title: string, body: string | null = null) => createNotification({
      workspaceId: String(row.workspace_id),
      userId,
      kind: 'product',
      title,
      body,
      productId: String(row.id),
      actorId: opts.actorId,
    });
    if (moved || converted) {
      const stage = t(`notify.stage.${row.stage ?? 'unassessed'}` as Parameters<Translator>[0]);
      tell(converted
        ? t('notify.productConverted', { name: String(row.name) })
        : t('notify.productStage', { name: String(row.name), stage }));
    }
    if (hidden === 'shown') tell(t('notify.productShown', { name: String(row.name) }));
    else if (hidden === 'auto') {
      const days = Math.max(1, Math.floor((Date.now() - Number(row.stage_changed_at ?? Date.now())) / 86_400_000));
      tell(t('notify.productAutoHidden', { name: String(row.name), days: String(days) }));
    } else if (hidden === 'hidden') {
      const reason = t(`notify.hidden.${String(row.roadmap_hidden)}` as Parameters<Translator>[0]);
      tell(t('notify.productHidden', { name: String(row.name), reason }), row.roadmap_hidden_note ? String(row.roadmap_hidden_note) : null);
    }
  }
}

/**
 * Whether this write took the product off the roadmap, put it back, or neither.
 *
 * A new reason on a product already off counts as being taken off again: "on
 * hold" becoming "out of scope" is exactly the news a watcher wants, and the
 * same sentence says it. A note changed on its own is not — it is the reason
 * being explained better, and the bell is for decisions. The rule's own write
 * says so (`auto`), because "somebody decided" and "a timer decided" are read
 * differently.
 */
function hiddenMove(row: Row, before: Row): 'hidden' | 'auto' | 'shown' | null {
  const was = before.roadmap_hidden ?? null;
  const is = row.roadmap_hidden ?? null;
  if (was === is) return null;
  if (!is) return 'shown';
  return Number(row.roadmap_hidden_auto ?? 0) === 1 ? 'auto' : 'hidden';
}

/**
 * The owner and the watchers who are still in the workspace, without whoever
 * made the change.
 */
function audienceOf(row: Row, opts: WriteOpts): string[] {
  const audience = new Set([...parseIds(row.watchers), row.owner_id ? String(row.owner_id) : ''].filter(Boolean));
  audience.delete(opts.actorId);
  return [...audience].filter((userId) => !!get(
    `SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND deleted_at IS NULL`,
    row.workspace_id, userId,
  ));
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
