/**
 * Who waits for whom, read off one link.
 *
 * `blocks` from A to B and `blocked_by` from B to A are the same sentence. The
 * importer, the MCP tool and the task pane all store the first, and rows from
 * before the pane did are still there as the second — displayed correctly, so
 * nobody would ever go and fix one. A reader that asks for `kind = 'blocks'`
 * calls such a task free while its own pane says what it is waiting for.
 */
import type { RelationKind } from '../../kernel/registry/types.ts';

export interface Wait {
  /** The task that has to finish first. */
  blocker: string;
  /** The task that waits. */
  waiting: string;
}

export function waitOf(link: { kind: RelationKind | string; task_id: string; related_task_id: string }): Wait | null {
  if (link.kind === 'blocks') return { blocker: link.task_id, waiting: link.related_task_id };
  if (link.kind === 'blocked_by') return { blocker: link.related_task_id, waiting: link.task_id };
  return null;
}
