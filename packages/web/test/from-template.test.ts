/** Using a template by hand: which project the task goes to, and when somebody has to be asked. */
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import type { Template } from '@kolibri/shared';
import { installBrowser } from './browser.ts';

installBrowser();

const { applyChanges, reset } = await import('../src/kernel/sync/store');
const { projectOf, projectsForTasks } = await import('../src/modules/work/from-template');

const project = (id: string, extra: object = {}) => ({ id, name: id, key: id.toUpperCase(), workspace_id: 'w', archived: 0, is_container: 0, ...extra });
const template = (extra: Partial<Template> = {}) => ({ id: 't', workspace_id: 'w', project_id: null, target_project_id: null, ...extra }) as Template;

beforeEach(() => {
  reset();
  applyChanges({
    project: [project('web'), project('api'), project('old', { archived: 1 }), project('folder', { is_container: 1 }), project('elsewhere', { workspace_id: 'x' })],
  } as never);
});

describe('where a template used by hand goes', () => {
  it('is where the template says, and then the project it belongs to', () => {
    assert.equal(projectOf(template({ project_id: 'web' })), 'web');
    assert.equal(projectOf(template({ project_id: 'web', target_project_id: 'api' })), 'api');
  });

  it('is asked where the template is for the whole workspace', () => {
    assert.equal(projectOf(template()), undefined);
    assert.deepEqual(projectsForTasks('w').map((row) => row.id), ['api', 'web'], 'out of the ones a task can go to');
  });

  it('is asked where the project it names is put away, or not open to this person', () => {
    assert.equal(projectOf(template({ project_id: 'old' })), undefined);
    assert.equal(projectOf(template({ target_project_id: 'somebody-elses' })), undefined);
    assert.equal(projectOf(template({ project_id: 'web', target_project_id: 'somebody-elses' })), 'web');
  });
});
