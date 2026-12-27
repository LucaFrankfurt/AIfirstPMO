import { createContext, useCallback, useContext, useRef } from 'react';
import { useLocation, useNavigate, type Location } from 'react-router-dom';
import type { Task } from '@kolibri/shared';
import { byId, list, useQuery } from '../sync/store';
import { nextTaskState } from './task-stack.ts';

/**
 * Tasks live at `/t/:id` so they can be linked and shared, but they open as a
 * sheet over whatever you were looking at. We remember that screen in the
 * router state; a direct link (no state) falls back to "My work" behind it.
 *
 * The stack arithmetic lives in `task-stack.ts` — no imports, so it can be
 * tested without a browser.
 */
export function useOpenTask(): (task: Task | { id: string }, how?: { reply?: boolean }) => void {
  const navigate = useNavigate();
  const location = useLocation();
  const shown = useContext(ShownTask);
  // A screen with a task open beside it is rendered at its *own* address, so
  // its `useLocation` does not know the task is there. Pressing another row
  // then pushed a second first step, and closing went back to the task before
  // instead of to the list. It takes the open one's place in the history: one
  // task is open, whichever it is, and one Back leaves it.
  const beside = shown && !location.pathname.startsWith('/t/') ? shown.location : undefined;
  return useCallback(
    (task, how) => {
      // `reply` puts the keyboard in the comment box; see `CommentBar`.
      const more = how?.reply ? { reply: true } : undefined;
      navigate(`/t/${task.id}`, beside
        ? { state: { ...beside.state as object, reply: undefined, ...more }, replace: true }
        : { state: { ...nextTaskState(location), ...more } });
    },
    [navigate, location, beside],
  );
}

/**
 * The task that is open, and the address it is open at — set by the router
 * around everything it renders, or nothing when no task is.
 */
export const ShownTask = createContext<{ id: string; location: Location } | null>(null);

/** The id of the open task, for the row that should say so. */
export const useOpenedTask = (): string | undefined => useContext(ShownTask)?.id;

export const backgroundOf = (location: Location): Location | undefined =>
  (location.state as { background?: Location } | null)?.background;

export { stackDepth } from './task-stack.ts';

/**
 * The task a `/t/...` link names, whether that is a row id or `WEB-42`.
 *
 * Both are worth supporting for the same reason: the id is what the app links
 * to internally and never changes, and the identifier is what people actually
 * write — in a chat message, in a commit, in a note to themselves. A reference
 * typed as `WEB-42` has to land on the same sheet as a link clicked in a list,
 * or it is decoration.
 *
 * Unknown either way, the ref is handed back unchanged so the detail view can
 * say it cannot find it, rather than opening something else. One that has been
 * found stays the task it was: the task can go while it is open, or get another
 * number in another project, and the pane still has what is being written on it.
 */
export function useTaskRef(ref: string): string {
  const found = useRef({ ref: '', id: '' });
  const id = useQuery(
    () => (byId('task', ref) ? ref : list('task', (task) => task.identifier === ref)[0]?.id ?? ref),
    [ref],
  );
  if (id !== ref) found.current = { ref, id };
  return found.current.ref === ref ? found.current.id : id;
}
