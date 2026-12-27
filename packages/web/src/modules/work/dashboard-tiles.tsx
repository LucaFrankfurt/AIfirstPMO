/**
 * What the work area shows on a dashboard: the person's own open tasks, the
 * ones of those whose date has passed, and everybody's in the five lists *All
 * work* has a tab for. Loaded only when a dashboard
 * draws one — see `install-tiles.ts` beside this for how they are offered.
 */
import { Link } from 'react-router-dom';
import type { ComponentType } from 'react';
import { DEFAULT_DASHBOARD_ROWS, WORK_LISTS, byDueDate, isDoneGroup, type Task, type WorkList } from '@kolibri/shared';
import type { TileProps } from '../../kernel/dashboard/tiles';
import { useT } from '../../kernel/i18n/i18n';
import { list, useQuery } from '../../kernel/sync/store';
import { useMe, useSession } from '../../kernel/identity/session';
import { shortDate, today } from '../../kernel/design-system/format';
import { useMinute } from '../../kernel/design-system/minute';
import { workListTasks } from './visible';

/** This person's open tasks — in one project, if the tile is set to one — in the order `my_work` gives them (`byDueDate`). */
function useMyOpenTasks(project?: string | null): Task[] {
  const me = useMe();
  const { workspaceId } = useSession();
  return useQuery(() => {
    const groups = new Map(list('state').map((state) => [state.id, state.group_key]));
    return list('task', (task) => task.workspace_id === workspaceId && !task.archived
      && (!project || task.project_id === project)
      && Array.isArray(task.assignees) && task.assignees.includes(me) && !isDoneGroup(groups.get(task.state_id)))
      .sort(byDueDate);
  }, [workspaceId, me, project]);
}

function TaskList({ tasks, shown }: { tasks: Task[]; shown: number }) {
  const t = useT();
  const now = today();
  if (!tasks.length) return <p className="text-label text-muted">{t('dashboard.none')}</p>;
  return (
    <>
      <ul className="grid grid-cols-1 gap-0.5">
        {tasks.slice(0, shown).map((task) => (
          <li key={task.id}>
            <Link className="flex min-h-6 items-center gap-2 text-fg hover:text-accent" to={`/t/${task.id}`}>
              <span className="text-caption text-muted">{task.identifier}</span>
              <span className="min-w-0 flex-1 truncate text-body">{task.title}</span>
              {task.due_date && (
                <span className={task.due_date < now ? 'text-label text-warn' : 'text-label text-muted'}>{shortDate(task.due_date)}</span>
              )}
            </Link>
          </li>
        ))}
      </ul>
      {tasks.length > shown && <p className="text-label text-muted">{t('dashboard.more', { n: String(tasks.length - shown) })}</p>}
    </>
  );
}

export function MyTasksTile({ options }: TileProps) {
  return <TaskList tasks={useMyOpenTasks(options.project)} shown={options.rows ?? DEFAULT_DASHBOARD_ROWS} />;
}

export function OverdueTile({ options }: TileProps) {
  const now = today();
  return (
    <TaskList
      tasks={useMyOpenTasks(options.project).filter((task) => !!task.due_date && task.due_date < now)}
      shown={options.rows ?? DEFAULT_DASHBOARD_ROWS}
    />
  );
}

/**
 * One of the ready lists: how many, and the first of them.
 *
 * The number leads, because it is what the tile is there for — somebody looks
 * at it on a Monday to see whether it has gone down — and it is the number on
 * the tab this opens: both count what `workListTasks` answers.
 */
function WorkListTile({ one, options }: TileProps & { one: WorkList }) {
  const { workspaceId } = useSession();
  const minute = useMinute(); // fourteen days are over at any time of day — `design-system/minute.ts`
  const tasks = useQuery(() => workListTasks(one, workspaceId, options.project), [one, workspaceId, options.project, today(), minute]);
  return (
    <>
      {tasks.length > 0 && <p className="m-0 mb-1 text-headline font-semibold tabular-nums">{tasks.length}</p>}
      <TaskList tasks={tasks} shown={options.rows ?? DEFAULT_DASHBOARD_ROWS} />
    </>
  );
}

export const WORK_LIST_TILES = Object.fromEntries(
  WORK_LISTS.map((one) => [one, (props: TileProps) => <WorkListTile one={one} {...props} />]),
) as Record<WorkList, ComponentType<TileProps>>;
