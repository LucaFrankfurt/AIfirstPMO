/** The rules the knowledge screen says a widget's assistant answers by. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Widget } from '@kolibri/shared';
import { assistantOf, rulesOf } from '../src/modules/pages/widget-rules.ts';

const full = {
  assistant: 'answer', identity: 'signed', assistant_budget: 500, assistant_style: ' Say du. ',
  app_screens: [{ name: 'Staff', path: '/staff' }], app_actions: [{ name: 'campaign', label: 'Create a campaign', fields: [] }],
  terms: { de: { Staff: 'Mitarbeiter', Settings: 'Einstellungen' } }, context_fields: [{ key: 'plan', label: 'Plan' }],
} as unknown as Widget;
const read = (more: Record<string, unknown> = {}) => rulesOf({ ...full, ...more } as Widget, (key) => key, 'en');
const set = (more: Record<string, unknown> = {}) => read(more).filter((rule) => !rule.faint).map((rule) => rule.id.slice(5));

describe('the rules of a widget', () => {
  it('are each there with what was set, in its own words', () => {
    assert.deepEqual(set(), ['kolibri', 'style', 'terms', 'screens', 'actions', 'fields', 'budget']);
    const [, style, terms, screens] = read();
    assert.equal(style.kids[0].text, 'Say du.');
    assert.deepEqual([terms.note, terms.kids.map((kid) => [kid.label, kid.note])], ['2', [['German', '2']]]);
    assert.deepEqual(screens.kids.map((kid) => [kid.label, kid.note]), [['Staff', '/staff']]);
  });

  it('leave out what does not apply: a draft has no screens or actions, a stranger no details', () => {
    assert.deepEqual(set({ assistant: 'suggest' }), ['kolibri', 'style', 'terms', 'fields']);
    assert.ok(read({ assistant: 'suggest' })[0].kids.some((kid) => kid.text === 'page.ruleDrafts'));
    assert.ok(!read({ identity: 'anonymous' }).some((rule) => rule.id === 'rule:fields'));
  });

  it('are said to be unset on a widget from before the columns, whose assistant is off', () => {
    const old = { identity: 'anonymous' } as Widget;
    assert.equal(assistantOf(old), 'off');
    assert.deepEqual(rulesOf(old, (key) => key, 'en').filter((rule) => rule.faint).map((rule) => [rule.id, rule.note]),
      [['rule:style', 'page.ruleNone'], ['rule:terms', 'page.ruleNone'], ['rule:screens', 'page.ruleNone'], ['rule:actions', 'page.ruleNone']]);
  });
});
