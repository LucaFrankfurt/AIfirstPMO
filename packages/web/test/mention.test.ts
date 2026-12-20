/**
 * A mention, drawn as the person it reaches.
 *
 * The renderer is handed `answering` by the screen — the rule the notification
 * is decided by — so what is drawn is who was told. These pin what it draws in
 * each case, and the places it must not draw anything at all: inside code, a
 * link or an address, and in `{@ada}`, which is a line's owner rather than a
 * mention.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { answering, handleFor, renderMarkdown } from '@kolibri/shared';

const elvir = { id: 'u-elvir', name: 'elvirsin', email: 'elvir@example.com' };
const roe = { id: 'u-roe', name: 'Richard Roe', email: 'rr@example.com' };
const miles = { id: 'u-miles', name: 'Richard Miles', email: 'rm@example.com' };
const jorg = { id: 'u-jorg', name: 'Jörg Weiß', email: 'jw@example.com' };
const team = [elvir, roe, miles, jorg];

const md = (source: string, me = 'u-roe') => renderMarkdown(source, {
  mention: (handle) => answering(team, handle).map((person) => ({ id: person.id, me: person.id === me })),
  mentionSeveral: 'shared',
});

describe('a mention, drawn', () => {
  it('as the person it reaches, by the address when the name does not say it', () => {
    // `@Elvir` reaches the account called "elvirsin": the case this was built for.
    assert.match(md('ask @Elvir'), /ask <span class="md-mention" data-user="u-elvir" tabindex="0">@Elvir<\/span>/);
  });

  it('louder when it is the reader', () => {
    assert.match(md('ask @richardroe'), /class="md-mention md-mention-me" data-user="u-roe"/);
  });

  it('as shared when several people answer, carrying all of them', () => {
    assert.match(md('ask @richard'), /<span class="md-mention md-mention-several" data-users="u-roe u-miles" tabindex="0" title="shared">@richard<\/span>/);
  });

  it('with the full stop of its sentence left outside', () => {
    assert.match(md('Over to you, @Elvir.'), /@Elvir<\/span>\.<\/p>/);
  });

  it('not at all for a handle nobody answers to', () => {
    assert.equal(md('ask @nobody'), '<p>ask @nobody</p>');
  });

  it('not inside code, a link, an image, or an address in prose', () => {
    assert.doesNotMatch(md('`@Elvir`'), /md-mention/);
    assert.doesNotMatch(md('[@Elvir](https://e.com/@Elvir)'), /md-mention/);
    assert.doesNotMatch(md('https://medium.com/@Elvir'), /md-mention/);
    assert.doesNotMatch(md('![@Elvir](/files/a.png)'), /md-mention/);
    assert.doesNotMatch(md('mail elvir@example.com'), /md-mention/);
  });

  it('not in a line\'s owner, which is another statement about the same person', () => {
    assert.doesNotMatch(md('fix it {@elvir}'), /md-mention/);
  });

  it('not at all where nobody asked — a share link has no people', () => {
    assert.equal(renderMarkdown('ask @Elvir'), '<p>ask @Elvir</p>');
  });
});

describe('the handle a card suggests for a mention', () => {
  it('is one a sentence can carry', () => {
    // `@jörg` is a fine owner and not a mention, whose pattern is ASCII.
    assert.equal(handleFor(jorg, team), 'jörg');
    assert.equal(handleFor(jorg, team, { mention: true }), 'jw');
    assert.equal(handleFor(elvir, team, { mention: true }), 'elvirsin');
    assert.equal(handleFor(roe, team, { mention: true }), 'richardroe');
  });
});
