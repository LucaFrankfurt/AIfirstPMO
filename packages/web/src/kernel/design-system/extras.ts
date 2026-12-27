/**
 * What else can be done with a task, a selection, or a column.
 *
 * The buttons a workspace builds itself appear beside the ones the app was
 * born with: on a task's pane, over a selection, in the search palette, in a
 * column's menu. Those places belong to `work`, and the buttons to
 * `automation`, which leans on `work` — so `work` cannot ask it. This is the
 * shape they meet in; the wiring hands it over.
 */
import { useSyncExternalStore } from 'react';
import type { State, Task } from '@kolibri/shared';
import { useQuery } from '../sync/store';
import { connected, subscribeSync } from '../sync/sync';

export interface Extra {
  id: string;
  label: string;
  /** An emoji somebody chose, or nothing. */
  icon?: string;
  run: () => void;
  /** Without a connection only a part of it happens now. What becomes of the rest, in the reader's words. */
  later?: string;
}

export interface Extras {
  /** For these tasks together: what every one of them offers. */
  forTasks: (tasks: Task[]) => Extra[];
  forColumn: (state: State) => Extra[];
  /** For one task's own menu: not something to do with it, something to find out. A guest is told less. */
  about: (task: Task, canWrite: boolean) => Extra[];
}

let extras: Extras | null = null;

/** @port what a workspace added to its tasks and columns itself */
export function provideExtras(own: Extras): void {
  extras = own;
}

/** Read from the mirror, so a button somebody just built is there without a reload; and again when the connection comes or goes. */
export function useTaskExtras(tasks: Task[]): Extra[] {
  const online = useSyncExternalStore(subscribeSync, connected, connected);
  return useQuery(() => (tasks.length ? extras?.forTasks(tasks) ?? [] : []), [tasks, online]);
}

/** Not a hook either, for the same reason: it is asked while a menu is being put together. */
export const extrasAbout = (task: Task, canWrite: boolean): Extra[] => extras?.about(task, canWrite) ?? [];

/** Not a hook: a board asks it for each of its columns, in a loop, and nothing in the answer is read from the mirror. */
export const columnExtras = (state: State | undefined): Extra[] => (state ? extras?.forColumn(state) ?? [] : []);

/**
 * Tasks that have just left the list somebody was working through.
 *
 * Said by whoever moved them, heard by the open pane, which then shows the
 * next one: accepting ten ideas is ten presses and not ten trips back to the
 * list. The pane cannot find out by itself — by the time the task is gone from
 * the list it has no neighbours any more.
 */
const leaving = new Set<(ids: string[]) => void>();
export function onLeaving(hear: (ids: string[]) => void): () => void {
  leaving.add(hear);
  return () => { leaving.delete(hear); };
}
export const announceLeaving = (ids: string[]): void => { for (const hear of leaving) hear(ids); };
