/**
 * What the screens say about a call from another system.
 *
 * The server sends codes and paths, and a code nobody has words for shows up as
 * `rule.why.something` in front of somebody who came to find out why nothing
 * happened. So every answer a rule can give is asked for its sentence here, in
 * every language, beside the few things the screen decides by itself: which
 * fields of a call are worth showing first, and what the alert starter begins
 * with.
 */
import assert from 'node:assert/strict';
import { before, beforeEach, describe, it } from 'node:test';
import { entriesOf, fillText, fits, problemsOf, type HookResult } from '@kolibri/shared';
import { installBrowser } from './browser.ts';

installBrowser();

const { applyChanges, reset } = await import('../src/kernel/sync/store');
const { loadLocale, translate } = await import('../src/kernel/i18n/i18n');
const { answered } = await import('../src/modules/automation/outcome');
const { fieldsOf } = await import('../src/modules/automation/samples');
const { startFrom, STARTERS } = await import('../src/modules/automation/starters');
const { arrivalWords } = await import('../src/adapters/webhooks/arrival');

type Say = Parameters<typeof arrivalWords>[1];
const LOCALES = ['en', 'de', 'fr'] as const;
const speaking = (locale: (typeof LOCALES)[number]): Say => ((key: never, vars: never) => translate(locale, key, vars)) as Say;
const en = speaking('en');

before(async () => { for (const locale of LOCALES) await loadLocale(locale); });
beforeEach(() => reset());

describe('what a rule made of a call', () => {
  // `CallResult['skipped']` in `automation/calls.ts`, which a client cannot import.
  const REASONS = [
    '', 'failed', 'conditions', 'nothing', 'no-recipients', 'already-run', 'generated-task', 'no-template', 'again', 'loop', 'limit', 'broken',
    'off', 'no-task', 'not-open',
  ];
  const names = () => undefined;

  it('is a sentence in every language, whatever the reason', () => {
    for (const locale of LOCALES) {
      const t = speaking(locale);
      const say = (answer: Parameters<typeof answered>[0]) => answered(answer, names, locale, t);
      const said = [
        ...REASONS.map((skipped) => say({ skipped })),
        ...['opened', 'merged', 'closed'].map((what) => say({ skipped: 'other', missed: { path: '', is: [what], was: 'closed' } })),
        say({ skipped: 'nothing', detail: { skipped: [{ index: 0, why: 'known' }] } }),
        say({ skipped: '', detail: { changed: [{ field: 'title', from: 'a', to: 'b' }, { field: 'description', from: null, to: null }] } }),
      ];
      for (const sentence of said) assert.ok(sentence && !/rule\.|undefined|\{/.test(sentence), `${locale}: ${sentence}`);
    }
  });

  it('names the field that did not fit, and what stood there', () => {
    const say = (was: string | null) => answered({ skipped: 'match', missed: { path: 'status', is: ['down'], was } }, names, 'en', en);
    assert.equal(say('up'), 'did not fit: status is “up”, not “down”');
    assert.equal(say(null), 'did not fit: there is no status in it');
    assert.match(answered({ skipped: 'limit', detail: { often: 10 } }, names, 'en', en), /10 times in ten minutes/);
  });
});

describe('the one line on a hook’s card', () => {
  const words = (result: Partial<HookResult>, t = en) => arrivalWords({ outcome: 'no-commits', linked: 0, closed: 0, held: 0, ...result }, t).join(', ');

  it('says what the commits and the rules did, and why nothing came of a call', () => {
    assert.equal(words({ outcome: 'done', linked: 1, closed: 1 }), '1 comment left, 1 task finished');
    assert.equal(words({ rules: 1 }), 'a rule did something');
    assert.equal(words({ asked: 2 }), 'the rules for it had nothing to do');
    assert.equal(words({}), 'no commits in it, and no rule was waiting for it');
    // The row of a device from before rules heard calls.
    assert.equal(words({ outcome: 'done', rules: undefined }), en('hooks.arrivedNothingNew'));
    for (const locale of LOCALES) assert.doesNotMatch(words({ outcome: 'repeat' }, speaking(locale)), /hooks\./);
  });
});

describe('the fields of a call', () => {
  it('start with what somebody would build a rule on', () => {
    const user = { login: 'grace', id: 2, node_id: 'x', avatar_url: 'https://a', html_url: 'https://github.com/grace', repos_url: 'https://api', site_admin: false };
    const body = {
      action: 'closed',
      pull_request: { node_id: 'x', html_url: 'https://github.com/acme/shop/pull/41', issue_url: 'https://api', title: 'Add a limit', user, head: { ref: 'a', sha: 'f00' }, _links: { self: { href: 'https://api' } }, merged: true },
    };
    const { shown, rest } = fieldsOf(body, 1000);
    assert.deepEqual(shown.map(({ path }) => path), [
      'action', 'pull_request.html_url', 'pull_request.title', 'pull_request.user.login', 'pull_request.user.id', 'pull_request.user.html_url', 'pull_request.head.ref', 'pull_request.merged',
    ]);
    assert.ok(rest.some(({ path }) => path === 'pull_request.user.repos_url'), 'and a search still finds the others');
    // The same ending in a monitor's call is the one link its task needs.
    const alert = { alerts: [{ annotations: { runbook_url: 'https://wiki' }, generatorURL: 'https://grafana' }] };
    assert.deepEqual(fieldsOf(alert, 1000).rest, []);
  });
});

describe('the starter for alerts', () => {
  it('is a whole rule once there is an address, and reads each alert of a call', () => {
    applyChanges({ webhook: [
      { id: 'gh', workspace_id: 'ws', name: 'GitHub', direction: 'in', enabled: 1, created_at: 1, updated_at: 1 },
      { id: 'gr', workspace_id: 'ws', name: 'Grafana', direction: 'in', enabled: 1, created_at: 2, updated_at: 2 },
    ] } as never);
    const { definition } = startFrom(STARTERS.find((starter) => starter.id === 'alert')!, 'p1', en);
    assert.deepEqual(problemsOf(definition, { project: 'p1', admin: true }), []);
    const { when, then: [step] } = definition;
    assert.ok(when.on === 'call' && step.do === 'task');
    assert.equal(when.hook, 'gr', 'the address named after a monitor, not the first one');

    const alert = (alertname: string, status: string) => ({ status, labels: { alertname }, annotations: { summary: 'less than 5 % free' }, generatorURL: 'https://grafana.example/1', fingerprint: alertname });
    const read = entriesOf({ status: 'firing', alerts: [alert('DiskFull', 'firing'), alert('Slow', 'resolved')] }, when).entries
      .map((entry) => [fillText(step.title, {}, entry), fillText(step.body!, {}, entry), fits(entry, when.done!)]);
    assert.deepEqual(read, [
      ['DiskFull', 'less than 5 % free\n\nhttps://grafana.example/1', false],
      ['Slow', 'less than 5 % free\n\nhttps://grafana.example/1', true],
    ]);
  });
});
