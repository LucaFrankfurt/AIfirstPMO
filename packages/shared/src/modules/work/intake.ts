/**
 * What has become of a report from outside, as far as the reporter is concerned.
 *
 * One function, asked by the task pane to know whether there is something to
 * write back about, and by the server for the words. "Accepted" is not a
 * column and not a button, because teams accept in different ways: some press
 * *Accept* and mean it, some take everything in and move what they will do out
 * of the column it arrived in, some hand it to another project. So it is read
 * off where the task is.
 */
import type { ID, Intake, IntakeAnswer, Project, StateGroup, Task } from '../../kernel/registry/types.ts';

/** Null while nothing has been decided: still a report, or still where reports arrive. */
export function reportOutcome(
  intake: Pick<Intake, 'status' | 'project_id'>,
  task: Pick<Task, 'project_id' | 'state_id'> & { deleted_at?: number | null } | undefined,
  group: StateGroup | undefined,
  home: Pick<Project, 'arrival_state_id'> | undefined,
): IntakeAnswer['about'] | null {
  if (intake.status !== 'accepted' || !task || task.deleted_at) return null;
  if (group === 'completed') return 'finished';
  if (group === 'cancelled') return 'dropped';
  const arrivals: ID | null = home?.arrival_state_id ?? null;
  return task.project_id === intake.project_id && arrivals && task.state_id === arrivals ? null : 'accepted';
}
