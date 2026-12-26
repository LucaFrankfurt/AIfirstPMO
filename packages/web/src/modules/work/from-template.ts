/**
 * A task from a template, by hand: which project it goes to.
 *
 * One answer for *Use* in the settings and for *From template* in quick-add.
 * Each had its own, and the settings sent no project at all — so the template
 * every workspace starts with, which belongs to none, could not be used there.
 *
 * A `.ts` file on its own so a test can drive it over the local mirror.
 */
import type { Project, Template } from '@kolibri/shared';
import { byId, list } from '../../kernel/sync/store';

/** A container holds projects and an archived one is put away: neither takes a task. */
const takesTasks = (project: Project | undefined): project is Project =>
  !!project && !project.archived && !project.is_container;

/** The projects a new task can go to. Of the private ones a device only holds those its person is in. */
export const projectsForTasks = (workspaceId: string): Project[] =>
  list('project', (project) => project.workspace_id === workspaceId && takesTasks(project))
    .sort((a, b) => a.name.localeCompare(b.name));

/**
 * The project a template names itself: where it says its tasks go, or the one
 * it belongs to. Nothing where it names none that is open here, and then
 * whoever uses it is asked.
 */
export const projectOf = (template: Template): string | undefined =>
  [template.target_project_id, template.project_id].find((id) => takesTasks(byId('project', id))) ?? undefined;
