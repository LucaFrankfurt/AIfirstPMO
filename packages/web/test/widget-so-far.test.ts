/**
 * An answer shown while it is written, held to one rule: at no point of it
 * does the reader see its markings. Every prefix of a whole answer is asked,
 * because the one that shows a row of asterisks is never the one somebody
 * thought of.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderMarkdown } from '@kolibri/shared';
import { soFar, wordEnd } from '../src/adapters/widget/so-far.ts';

const ANSWER = [
  'So legst du einen Mitarbeiter an:', '',
  '1. Öffne [**Mitarbeiter**](app:/admin/staff).',
  '2. Klicke oben rechts auf **Mitarbeiter hinzufügen**.', '',
  'Die Preise im Vergleich:', '',
  '| Paket | Preis |', '| --- | --- |', '| **Basis** | 29 € |', '| Studio | 59 € |', '',
  '```chart', '{"type":"bar","title":"Preis","labels":["Basis","Studio"],"series":[{"name":"€","values":[29,59]}]}', '```', '',
  '- Mehr dazu in der [Hilfe](https://example.com/hilfe) oder mit `Strg+K`.',
].join('\n');

/** The words on the page: the tags gone, and what a table or a chart draws with them. */
const seen = (source: string) => renderMarkdown(source, { untrusted: true, breaks: true, chartTableLabel: 'Tabelle', locale: 'de' })
  .replace(/<[^>]*>/g, ' ').replaceAll('&nbsp;', ' ');

describe('an answer that is still being written', () => {
  it('never shows its markings, at any point of it', () => {
    for (let at = 0; at <= ANSWER.length; at += 1) {
      const shown = soFar(ANSWER.slice(0, at)).replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, '$1');
      const words = seen(shown);
      assert.doesNotMatch(words, /\*|`|\||\]\(|\[|app:|https:|"type"/, `after ${at} characters: ${JSON.stringify(ANSWER.slice(Math.max(0, at - 30), at))}`);
    }
  });

  it('shows no less as it grows, but for a word it was only guessing at', () => {
    let longest = 0;
    for (let at = 0; at <= ANSWER.length; at += 1) {
      const length = soFar(ANSWER.slice(0, at)).length;
      assert.ok(length >= longest - 48, `after ${at} characters it went from ${longest} back to ${length}`);
      longest = Math.max(longest, length);
    }
    assert.equal(soFar(ANSWER), ANSWER, 'and the whole of it is the whole of it');
  });

  it('draws a bold name bold from its first letter', () => {
    assert.equal(soFar('Klicke auf **Mitarb'), 'Klicke auf **Mitarb**');
    assert.equal(soFar('Klicke auf **'), 'Klicke auf');
    assert.equal(soFar('Öffne [**Mitarb'), 'Öffne **Mitarb**');
  });

  it('holds back a chart until it is whole, and a table until it has a row', () => {
    assert.equal(soFar('Hier:\n```chart\n{"type":"bar"'), 'Hier:');
    assert.equal(soFar('Hier:\n\n| A | B |\n| --- | --- |\n| 1'), 'Hier:');
    assert.equal(soFar('Hier:\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3'), 'Hier:\n\n| A | B |\n| --- | --- |\n| 1 | 2 |');
  });

  it('stops between two words, and wherever it is in a script without spaces', () => {
    assert.equal('Klicke oben rechts'.slice(0, wordEnd('Klicke oben rechts', 9)), 'Klicke ');
    assert.equal(wordEnd('Klicke oben', 11), 11);
    assert.equal(wordEnd('ก'.repeat(80), 50), 50);
  });
});
