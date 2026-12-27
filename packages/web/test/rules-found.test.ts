/**
 * Rules where somebody looks for one: by name in the search palette, and in
 * the list, where one an assistant wrote has to say that it waits.
 *
 * What is pinned is what each entry opens. A rule somebody may not change is
 * found all the same, and opens nothing by itself: the palette then goes to
 * the list, which says what the rule does.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { installBrowser } from './browser.ts';

installBrowser();

const { applyChanges, reset } = await import('../src/kernel/sync/store');
const { loadLocale, translate } = await import('../src/kernel/i18n/i18n');
const { builtIn } = await import('../src/modules/automation/built');
const { onRuleRequest } = await import('../src/modules/automation/host-events');
const { installRuleExtras } = await import('../src/modules/automation/install-extras');
const { extrasAbout } = await import('../src/kernel/design-system/extras');
const { mayEdit } = await import('../src/modules/automation/may-edit');
const { pausedText } = await import('../src/modules/automation/paused');

const WS = 'ws';
const row = (id: string, extra: Record<string, unknown>) => ({ id, workspace_id: WS, project_id: null, name: id, enabled: 1, archived: 0, sort_order: 'a0', created_at: 1, ...extra });
const says = (when: Record<string, unknown>) => ({ v: 1, when, if: [], then: [{ do: 'archive' }], options: {} });

beforeEach(() => {
  reset();
  applyChanges({
    automation: [
      row('r1', { name: 'Review waiting', project_id: 'web', definition: says({ on: 'created' }), trigger_kind: 'definition' }),
      row('r2', { name: 'Accept', definition: says({ on: 'button', icon: '✅' }), trigger_kind: 'definition', created_by: 'ada' }),
      row('r3', { name: 'Off', enabled: 0, definition: says({ on: 'created' }), trigger_kind: 'definition', created_by: 'ada' }),
      row('r4', { name: 'Thrown away', deleted_at: 5, definition: says({ on: 'created' }), trigger_kind: 'definition' }),
      row('r5', { name: 'Elsewhere', workspace_id: 'other', definition: says({ on: 'created' }), trigger_kind: 'definition' }),
      row('r6', { name: 'From tomorrow', project_id: 'web', trigger_kind: 'telepathy' }),
    ],
    template: [
      row('t1', { name: 'Feedback request', icon: '🔍', project_id: 'web' }),
      row('t2', { name: 'Put away', archived: 1 }),
    ],
  } as never);
});

describe('what a workspace built, by name', () => {
  const lin = (it: { project_id: string | null; created_by?: string | null }) => mayEdit({ me: 'lin', admin: false, canWrite: true }, it);

  it('is its rules, on or off, its buttons with their own icon, and its templates', () => {
    assert.deepEqual(
      builtIn(WS, () => true).map((entry) => [entry.name, entry.what, entry.icon, entry.project]),
      [
        ['Review waiting', 'rule', null, 'web'], ['Accept', 'button', '✅', null], ['Off', 'rule', null, null],
        ['From tomorrow', 'rule', null, 'web'], ['Feedback request', 'template', '🔍', 'web'],
      ],
    );
  });

  it('opens what it names, and only for somebody who may change it', () => {
    const asked: unknown[] = [];
    const stop = onRuleRequest((request) => { asked.push(request); });
    const found = new Map(builtIn(WS, lin).map((entry) => [entry.name, entry.open]));
    found.get('Review waiting')!();
    found.get('Feedback request')!();
    stop();
    assert.deepEqual(asked, [{ open: 'editor', ruleId: 'r1' }, { open: 'template', templateId: 't1' }]);
    assert.equal(found.get('Accept'), null, 'Ada’s, for every project: found, and read in the list');
    assert.equal(found.get('From tomorrow'), null, 'a rule this app cannot read is not drawn as an empty form');
  });
});

describe('who may change a rule, on this side', () => {
  it('is the server’s answer', () => {
    const wide = { project_id: null, created_by: 'ada' };
    const own = { project_id: 'web', created_by: 'ada' };
    const who = (me: string, admin = false, canWrite = true) => ({ me, admin, canWrite });
    assert.deepEqual([mayEdit(who('lin'), own), mayEdit(who('lin'), wide), mayEdit(who('ada'), wide), mayEdit(who('lin', true), wide)], [true, false, true, true]);
    assert.equal(mayEdit(who('ada', false, false), own), false, 'somebody who only reads');
    assert.equal(mayEdit(who('lin'), { project_id: null, created_by: null }), false, 'nobody on record: the administrators’');
  });
});

describe('why a rule is off', () => {
  it('tells waiting for somebody apart from having broken', async () => {
    await Promise.all([loadLocale('de'), loadLocale('fr')]);
    const said = (reason: string, locale: 'en' | 'de' | 'fr' = 'en') => pausedText(reason, (key, vars) => translate(locale, key, vars));
    assert.deepEqual(said('drafted'), { text: 'Drafted by an assistant, not on yet', waits: true });
    assert.equal(said('redrafted').waits, true);
    assert.deepEqual([said('failed').waits, said('gone:state:To: Review').waits], [false, false]);
    assert.match(said('gone:state:To: Review').text, /“To: Review” is missing/, 'a name with a colon in it is a whole name');
    for (const locale of ['de', 'fr'] as const) for (const reason of ['drafted', 'redrafted', 'failed']) assert.notEqual(said(reason, locale).text, said(reason).text);
  });
});

describe('what rules did to a task', () => {
  it('is offered to members, and not to a guest, whom the server would refuse', () => {
    installRuleExtras();
    const task = { id: 't', project_id: 'web' } as never;
    assert.deepEqual(extrasAbout(task, true).map((extra) => extra.id), ['rule-runs']);
    assert.deepEqual(extrasAbout(task, false), []);
  });
});
