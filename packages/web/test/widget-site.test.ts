/**
 * The support window in a site's colour: whatever colour that is, it reads.
 *
 * A widget takes any `#rrggbb` its admin picks, so this walks the cube rather
 * than a handful of favourites — the yellow that could not be read on white was
 * nobody's favourite until a site was yellow.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { contrast, inkFor, siteColours } from '../src/adapters/widget/site.ts';

const STEPS = [0, 51, 102, 153, 204, 255];
const CUBE = STEPS.flatMap((r) => STEPS.flatMap((g) => STEPS.map((b) => `#${[r, g, b].map((part) => part.toString(16).padStart(2, '0')).join('')}`)));

/** The window's grounds and its own words, as `app.css` has them. */
const PAGE = { light: { bg: '#ffffff', soft: '#405155' }, dark: { bg: '#12272c', soft: '#bdccd0' } } as const;

describe('a site\'s colour in the chat window', () => {
  it('carries its ink on every colour there is', () => {
    for (const hex of CUBE) assert.ok(contrast(hex, inkFor(hex)) >= 4.5, hex);
  });

  for (const [mode, { bg, soft }] of Object.entries(PAGE)) {
    it(`reads as words, on its tint and on the page, in ${mode}`, () => {
      for (const hex of CUBE) {
        const colours = siteColours(hex, mode === 'dark');
        assert.ok(contrast(colours['--accent'], colours['--accent-soft']) >= 4.5, `${hex}: its words on its tint`);
        assert.ok(contrast(colours['--accent-fg'], colours['--accent']) >= 4.5, `${hex}: words on it`);
        assert.ok(contrast(colours['--thread-accent-fg'], colours['--thread-accent']) >= 4.5, `${hex}: the ink on its buttons`);
        assert.ok(contrast(colours['--thread-accent'], bg) >= 1.25, `${hex}: its buttons, seen on the page`);
        assert.ok(contrast(colours['--thread-ring'], bg) >= 3, `${hex}: its ring on the page`);
        assert.ok(contrast(soft, colours['--accent-soft']) >= 4.5, `${hex}: the window's own words on its tint`);
      }
    });
  }

  it('keeps a pale colour for the lines and the tint, and not for the buttons', () => {
    const pale = siteColours('#fff7ed', false);
    assert.equal(pale['--thread-mine-bg'], '#fff7ed');
    assert.equal(pale['--accent-soft'], '#fff7ed');
    assert.ok(contrast(pale['--thread-accent'], '#ffffff') >= 4.5);
    assert.equal(siteColours('#1f6f4a', false)['--thread-accent'], '#1f6f4a', 'a colour that can be seen is used as it is');
  });

  it('sets nothing for a widget without one', () => assert.deepEqual(siteColours(null, false), {}));
});
