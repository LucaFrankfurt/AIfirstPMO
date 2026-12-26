/** Which columns and labels a rule means, on this side of the wire: when its project is changed in the builder, and when one of them has gone. */
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import type { Automation, RuleDefinition, Task } from '@kolibri/shared';
import { installBrowser } from './browser.ts';

installBrowser();

const { applyChanges, byId, reset } = await import('../src/kernel/sync/store');
const { holds, inScope, look } = await import('../src/modules/automation/mirror');
const { backText } = await import('../src/modules/automation/paused');
const { problemsOf } = await import('@kolibri/shared');
const { translate } = await import('../src/kernel/i18n/i18n');

const row = (over: Record<string, unknown>) => ({ workspace_id: 'w', created_at: 1, updated_at: 1, seq: 1, sort_order: 'V', ...over });
const project = (id: string, visibility = 'public') => row({ id, name: id, key: id.toUpperCase(), visibility, archived: 0, is_container: 0 });
const state = (id: string, project_id: string, name: string, sort_order: string) => row({ id, project_id, name, group_key: 'started', sort_order });
const label = (id: string, project_id: string | null, name: string) => row({ id, project_id, name, color: '#888888', applies_to: 'all' });
const problems = (definition: RuleDefinition, projectId: string | null) =>
  problemsOf(definition, { project: projectId, admin: true, look }).map((problem) => `${problem.at} ${problem.code} ${problem.id}`);
const rule = (over: Partial<RuleDefinition>): RuleDefinition => ({ v: 1, when: { on: 'commented' }, if: [], then: [{ do: 'priority', to: 'high' }], options: {}, ...over });

beforeEach(() => {
  reset();
  applyChanges({
    project: [project('app'), project('site'), project('secret', 'private')],
    state: [
      state('app-doing', 'app', 'Doing', 'A'), state('app-lab', 'app', 'Lab', 'B'),
      state('site-doing', 'site', 'doing', 'A'), state('site-live', 'site', 'Live', 'B'),
    ],
    label: [label('app-bug', 'app', 'Bug'), label('site-bug', 'site', 'Bug'), label('all', null, 'Everywhere'), label('all-bug', null, 'Bug'), label('secret-bug', 'secret', 'Bug')],
  } as never);
});

describe('a rule moved to another project', () => {
  const written = rule({
    when: { on: 'entered', states: ['app-doing', 'app-lab'] },
    if: [{ label: ['app-bug', 'all'], not: { state: ['app-lab'] } }],
    then: [{ do: 'label', add: ['app-bug'] }, { do: 'move', state: 'app-doing' }, { do: 'move', project: 'site', state: 'site-live' }],
  });

  it('takes its columns and labels along by name, and says what is not there', () => {
    const moved = inScope(written, 'site');
    assert.deepEqual(moved.when, { on: 'entered', states: ['site-doing', 'app-lab'] });
    assert.deepEqual(moved.if, [{ label: ['site-bug', 'all'], not: { state: ['app-lab'] } }]);
    assert.deepEqual(moved.then, [{ do: 'label', add: ['site-bug'] }, { do: 'move', state: 'site-doing' }, { do: 'move', project: 'site', state: 'site-live' }]);
    assert.deepEqual(problems(moved, 'site'), ['when elsewhere app-lab', 'if elsewhere app-lab']);
    assert.deepEqual(inScope(moved, 'app'), written, 'and back again nothing is lost');
  });

  it('or to every project, where each name is offered once', () => {
    const wide = inScope(rule({ when: { on: 'entered', states: ['site-doing', 'site-live'] } }), null);
    assert.deepEqual(wide.when, { on: 'entered', states: ['app-doing', 'site-live'] });
    assert.deepEqual(problems(wide, null), []);
  });

  it('keeps the column of another project a step moves the task to', () => {
    assert.deepEqual(problems(written, 'app'), []);
    assert.deepEqual(problems(rule({ then: [{ do: 'move', project: 'site', state: 'app-lab' }] }), 'app'), ['0 elsewhere app-lab']);
  });
});

describe('a rule for every project', () => {
  it('goes on by the name of a column that has gone, as long as a project has it', () => {
    const old = rule({ when: { on: 'entered', states: ['deleted'] }, names: { deleted: 'Doing' } });
    assert.deepEqual(problems(old, null), []);
    assert.deepEqual(inScope(old, null).when, { on: 'entered', states: ['app-doing'] }, 'and the builder shows the one there is');
    assert.deepEqual(problems({ ...old, names: { deleted: 'Nowhere' } }, null), ['when foreign deleted']);
    assert.deepEqual(problems(old, 'app'), ['when gone deleted'], 'one project’s own rule means that very column');
  });

  it('means every label of a name that a project has', () => {
    const wide = { id: 'r', project_id: null } as Automation;
    const definition = rule({ if: [{ label: ['all-bug'] }] });
    applyChanges({ task: ['all-bug', 'secret-bug', 'all'].map((id) => row({ id: `t-${id}`, title: 'Work', project_id: 'secret', state_id: 'x', labels: [id], assignees: [], archived: 0 })) } as never);
    const fits = (id: string) => holds(wide, definition, byId('task', id) as Task);
    assert.deepEqual([fits('t-all-bug'), fits('t-secret-bug'), fits('t-all')], [true, true, false]);
  });
});

describe('a rule that is brought back', () => {
  it('says so, and why it is off where something has gone meanwhile', () => {
    const t = ((key: never, vars: never) => translate('en', key, vars)) as never;
    assert.equal(backText({ name: 'Look', enabled: 1, paused_reason: null } as never, t), '“Look” is back');
    assert.equal(backText({ name: 'Look', enabled: 0, paused_reason: null } as never, t), '“Look” is back');
    assert.match(backText({ name: 'Look', enabled: 0, paused_reason: 'gone:state:Lab' } as never, t), /^“Look” is back\. Switched off: .*“Lab” is missing\.$/);
  });
});
