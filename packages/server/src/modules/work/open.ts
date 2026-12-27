/**
 * What stands in a task's way, asked of the database: something it waits for,
 * and a part of it that is not done.
 *
 * Beside the work rules rather than beside the rules engine, where they were
 * written first, because a column that asks for them is work's own business.
 * The browser asks its mirror the same two; see `modules/work/lookup.ts` there.
 */
import { get } from '../../kernel/platform/db/index.ts';

/** Whether an unfinished task stands in this one's way. `blocked_by` rows are the same sentence the other way round. */
const BLOCKED = `SELECT 1 FROM task_relations r
    JOIN tasks b ON b.id = CASE r.kind WHEN 'blocks' THEN r.task_id ELSE r.related_task_id END
    LEFT JOIN states s ON s.id = b.state_id
   WHERE r.deleted_at IS NULL AND b.deleted_at IS NULL AND b.archived = 0
     AND ((r.kind = 'blocks' AND r.related_task_id = ?1) OR (r.kind = 'blocked_by' AND r.task_id = ?1))
     AND (s.group_key IS NULL OR s.group_key NOT IN ('completed', 'cancelled')) LIMIT 1`;

export const isBlocked = (taskId: string): boolean => !!get(BLOCKED, taskId);

export const hasOpenSubtasks = (taskId: string): boolean => !!get(
  `SELECT 1 FROM tasks t LEFT JOIN states s ON s.id = t.state_id
    WHERE t.parent_id = ? AND t.deleted_at IS NULL AND t.archived = 0
      AND (s.group_key IS NULL OR s.group_key NOT IN ('completed', 'cancelled')) LIMIT 1`,
  taskId,
);
