/**
 * A task from a template, by hand: which project it goes to, and what of it
 * somebody has said already.
 *
 * One answer for *Use* in the settings and for *From template* in quick-add.
 * Each had its own, and the settings sent no project at all — so the template
 * every workspace starts with, which belongs to none, could not be used there.
 *
 * A `.ts` file on its own so a test can drive it over the local mirror.
 */
import type { Priority, Project, Template, Task } from '@kolibri/shared';
import { byId, list } from '../../kernel/sync/store';

/** A container holds projects and an archived one is put away: neither takes a task. */
const takesTasks = (project: Project | undefined): project is Project =>
  !!project && !project.archived && !project.is_container;

/** The projects a new task can go to. Of the private ones a device only holds those its person is in. */
export const projectsForTasks = (workspaceId: string): Project[] =>
  list('project', (project) => project.workspace_id === workspaceId && takesTasks(project))
    .sort((a, b) => a.name.localeCompare(b.name));

/**
 * Where the new-task sheet stands when it opens: in the project of the screen,
 * in the one used last, or in the first there is. Only ever in one a task can go
 * to: what this device remembers may have been put away since, or closed to its
 * person, and a task filed there is one nobody finds.
 */
export const standsIn = (projects: Project[], ...asked: (string | null | undefined)[]): string =>
  asked.find((id) => projects.some((project) => project.id === id)) ?? projects[0]?.id ?? '';

/**
 * The project a template names itself: where it says its tasks go, or the one
 * it belongs to. Nothing where it names none that is open here, and then
 * whoever uses it is asked.
 */
export const projectOf = (template: Template): string | undefined =>
  [template.target_project_id, template.project_id].find((id) => takesTasks(byId('project', id))) ?? undefined;

/** The new-task sheet at the moment a template is picked on it. */
export interface Written {
  title: string;
  description: string;
  /** Undefined where nobody has chosen one: "none" is an answer as well, and the template's is not. */
  priority?: Priority;
  assignees: string[];
  labels: string[];
  due?: string;
  stateId?: string;
  cycleId?: string;
  recurrence?: string;
}

/**
 * What is sent along with a template: everything somebody has written, under
 * the names a task has, and nothing they have not. The sheet used to send a
 * project and the people from its menu, so a sentence typed before the template
 * was picked was gone, and the task was called "Bug:".
 */
export const fromTemplate = (projectId: string, written: Written): Partial<Task> => ({
  project_id: projectId,
  assignees: written.assignees,
  ...(written.title.trim() ? { title: written.title.trim() } : {}),
  ...(written.description.trim() ? { description: written.description.trim() } : {}),
  ...(written.priority ? { priority: written.priority } : {}),
  ...(written.labels.length ? { labels: written.labels } : {}),
  ...(written.due ? { due_date: written.due } : {}),
  ...(written.stateId ? { state_id: written.stateId } : {}),
  ...(written.cycleId ? { cycle_id: written.cycleId } : {}),
  ...(written.recurrence ? { recurrence: written.recurrence } : {}),
});
