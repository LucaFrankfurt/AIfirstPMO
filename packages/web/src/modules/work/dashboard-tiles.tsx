/**
 * What the work area shows on a dashboard: the person's own open tasks, and
 * the ones of those whose date has passed. Loaded only when a dashboard
 * draws one — see `install-tiles.ts` beside this for how they are offered.
 */
import { Link } from 'react-router-dom';
import { isDoneGroup, type Task } from '@kolibri/shared';
import { useT } from '../../kernel/i18n/i18n';
import { list, useQuery } from '../../kernel/sync/store';
import { useMe, useSession } from '../../kernel/identity/session';
import { shortDate, today } from '../../kernel/design-system/format';

/** How many rows a tile lists before it says how many more there are. */
const SHOWN = 6;

/** This person's open tasks, soonest due first and the undated last. */
function useMyOpenTasks(): Task[] {
  const me = useMe();
  const { workspaceId } = useSession();
  return useQuery(() => {
    const groups = new Map(list('state').map((state) => [state.id, state.group_key]));
    return list('task', (task) => task.workspace_id === workspaceId && !task.archived
      && Array.isArray(task.assignees) && task.assignees.includes(me) && !isDoneGroup(groups.get(task.state_id)))
      .sort((a, b) => (a.due_date ?? '9999-12-31').localeCompare(b.due_date ?? '9999-12-31') || a.title.localeCompare(b.title));
  }, [workspaceId, me]);
}

function TaskList({ tasks }: { tasks: Task[] }) {
  const t = useT();
  const now = today();
  if (!tasks.length) return <p className="text-label text-muted">{t('dashboard.none')}</p>;
  return (
    <>
      <ul className="grid grid-cols-1 gap-0.5">
        {tasks.slice(0, SHOWN).map((task) => (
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
      {tasks.length > SHOWN && <p className="text-label text-muted">{t('dashboard.more', { n: String(tasks.length - SHOWN) })}</p>}
    </>
  );
}

export function MyTasksTile() {
  return <TaskList tasks={useMyOpenTasks()} />;
}

export function OverdueTile() {
  const now = today();
  return <TaskList tasks={useMyOpenTasks().filter((task) => !!task.due_date && task.due_date < now)} />;
}
