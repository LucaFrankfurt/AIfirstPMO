/**
 * Coming back from signing in.
 *
 * The single sign-on button used to ask the provider to return to `/` whatever
 * had sent somebody to the sign-in screen, so a connector's consent screen —
 * the one page that sends people here and waits for them — was lost on the way
 * back. These pin both ways in to the same rule.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { returnPath, ssoStartHref } from '../src/kernel/identity/return-to.ts';

const consent = '/oauth/authorize?response_type=code&client_id=kc_1&redirect_uri=https%3A%2F%2Fclaude.ai%2Fcb&state=s';
const from = (next: string) => `?next=${encodeURIComponent(next)}`;
const target = (href: string) => new URL(href, 'https://kolibri.invalid').searchParams.get('next');

describe('where a sign-in returns to', () => {
  it('takes the provider back to the consent screen that sent somebody here, query and all', () => {
    assert.equal(target(ssoStartHref(from(consent))), consent);
    assert.equal(returnPath(from(consent)), consent, 'and the password form goes to the same place');
  });

  it('prefers the consent screen to an invite, and an invite to the start page', () => {
    assert.equal(target(ssoStartHref(from(consent), 'inv1')), consent);
    assert.equal(target(ssoStartHref('', 'inv1')), '/invite/inv1');
    assert.equal(target(ssoStartHref('')), '/');
  });

  it('asks for nothing outside `/oauth/`, which is the app router\'s business or somebody else\'s', () => {
    for (const next of ['https://evil.example/oauth/x', '//evil.example/oauth/x', '/projects', '/\\evil.example', '']) {
      assert.equal(returnPath(from(next)), null, next);
      assert.equal(target(ssoStartHref(from(next))), '/', next);
    }
  });
});
