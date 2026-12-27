/** Using a template by hand: which project the task goes to, when somebody has to be asked, and what they had written already. */
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import type { Template } from '@kolibri/shared';
import { installBrowser } from './browser.ts';

installBrowser();

const { applyChanges, reset } = await import('../src/kernel/sync/store');
const { fromTemplate, projectOf, projectsForTasks, standsIn } = await import('../src/modules/work/from-template');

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

describe('where a new task goes that names no project', () => {
  const stands = (...asked: (string | null | undefined)[]) => standsIn(projectsForTasks('w'), ...asked);

  it('is where the screen is, then where the last one went, then the first there is', () => {
    assert.equal(stands('web', 'api'), 'web');
    assert.equal(stands(undefined, 'web'), 'web');
    assert.equal(stands(undefined, null), 'api');
  });

  it('is never a project that takes none, or that this person cannot open any more', () => {
    for (const gone of ['old', 'folder', 'elsewhere', 'closed-since']) {
      assert.equal(stands(undefined, gone), 'api', gone);
      assert.equal(stands(gone, 'web'), 'web', gone);
    }
    assert.equal(standsIn([], 'web'), '', 'and nowhere where there is none');
  });
});

describe('what was on the sheet when a template was picked', () => {
  const nothing = { title: '', description: '', assignees: [], labels: [] };

  it('goes along under the names a task has', () => {
    assert.deepEqual(fromTemplate('web', {
      title: ' Sign-in is empty ', description: 'Since today', priority: 'high', assignees: ['ada'], labels: ['bug'], due: '2031-04-01',
      stateId: 'doing', cycleId: 'c', recurrence: 'weekly',
    }), {
      project_id: 'web', title: 'Sign-in is empty', description: 'Since today', priority: 'high', assignees: ['ada'], labels: ['bug'],
      due_date: '2031-04-01', state_id: 'doing', cycle_id: 'c', recurrence: 'weekly',
    });
  });

  it('is the template’s to say where nobody has', () => {
    assert.deepEqual(fromTemplate('web', nothing), { project_id: 'web', assignees: [] });
    assert.equal(fromTemplate('web', { ...nothing, priority: 'none' }).priority, 'none', 'and no priority is something somebody can say');
  });
});
