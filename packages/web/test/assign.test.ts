/**
 * A line of a page that belongs to somebody: `{@richard}`.
 *
 * Three things are pinned here, each a sentence in `docs/markdown.md`:
 * who a handle names (and that two people are nobody), where a marker is
 * written so the line still renders as what it was, and that the renderer
 * numbers exactly the lines a marker can go on — because the page turns a
 * selection into those numbers and hands them straight to `assignLines`.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  addOwner, assignLines, assignedLines, assignmentCounts, excerpt, handleFor, markdownAsText, removeOwner, renderMarkdown,
  resolveHandle, withoutAssignees,
} from '@kolibri/shared';

const ada = { id: 'u-ada', name: 'Ada Lovelace', email: 'ada@example.com' };
const roe = { id: 'u-roe', name: 'Richard Roe', email: 'rr@example.com' };
const miles = { id: 'u-miles', name: 'Richard Miles', email: 'richard@example.com' };
const jorg = { id: 'u-jorg', name: 'Jörg Weiß', email: 'jw@example.com' };

describe('who a handle names', () => {
  it('answers to the address, its local part, the joined name and the first name', () => {
    for (const handle of ['ada@example.com', 'ada', 'adalovelace', 'ADA']) {
      assert.equal(resolveHandle([ada, roe], handle)?.id, 'u-ada', handle);
    }
  });

  it('names nobody when two people answer at the same tier', () => {
    // `findMentions` would give `richard` to whoever is listed first. For an
    // owner that is the wrong answer: it has to be nobody, visibly.
    const twoRichards = [roe, { id: 'u-rx', name: 'Richard X', email: 'rx@example.com' }];
    assert.equal(resolveHandle(twoRichards, 'richard'), null);
  });

  it('lets a more specific tier decide before a less specific one is read', () => {
    // `richard` is Miles's local part and Roe's first name: the address wins.
    assert.equal(resolveHandle([roe, miles], 'richard')?.id, 'u-miles');
  });

  it('writes the most readable handle that comes back as the same person', () => {
    assert.equal(handleFor(ada, [ada, roe]), 'ada');
    assert.equal(handleFor(roe, [roe, miles]), 'richardroe');
    assert.equal(handleFor(miles, [roe, miles]), 'richard');
    for (const person of [ada, roe, miles, jorg]) {
      const handle = handleFor(person, [ada, roe, miles, jorg])!;
      assert.equal(resolveHandle([ada, roe, miles, jorg], handle)?.id, person.id, handle);
    }
  });

  it('keeps a name outside ASCII whole', () => {
    assert.equal(handleFor(jorg, [jorg]), 'jörg');
    assert.equal(assignedLines('- fix it {@jörg}', [jorg])[0].people[0], 'u-jorg');
  });

  it('is never one character', () => {
    assert.equal(resolveHandle([{ id: 'u-a', name: 'A', email: 'a@x.io' }], 'a'), null);
  });
});

describe('reading a page for its owners', () => {
  const audit = [
    '# Audit {@ada}',
    '',
    '- [ ] **F-01** SQL injection in `users.ts` {@richardroe}',
    '- [x] F-02 secrets in the log {@ada}',
    '- F-03 nobody yet',
    '',
    '```',
    'example {@ada}',
    '```',
    '',
    '| Finding | Severity |',
    '| --- | --- |',
    '| F-04 open redirect | high {@ada} |',
    'Code: `{@ada}` is how you write it',
  ].join('\n');

  it('finds every marked line, with its number, words, people and box', () => {
    const lines = assignedLines(audit, [ada, roe]);
    assert.deepEqual(lines.map((line) => line.line), [0, 2, 3, 12]);
    assert.deepEqual(lines[1], {
      line: 2, text: 'F-01 SQL injection in users.ts', handles: ['richardroe'], people: ['u-roe'], done: false,
    });
    assert.equal(lines[2].done, true);
    assert.equal(lines[0].done, null);
    assert.equal(lines[0].text, 'Audit');
    assert.equal(lines[3].text, 'F-04 open redirect · high');
  });

  it('does not read a marker in code as an assignment', () => {
    assert.ok(!assignedLines(audit, [ada]).some((line) => line.line === 7 || line.line === 13));
  });

  it('keeps an unknown handle as written, naming nobody', () => {
    const [line] = assignedLines('- typo {@richrd}', [roe]);
    assert.deepEqual(line.handles, ['richrd']);
    assert.deepEqual(line.people, []);
  });

  it('counts lines per person, which is what the server compares', () => {
    assert.deepEqual([...assignmentCounts(audit, [ada, roe])], [['u-ada', 3], ['u-roe', 1]]);
  });

  it('takes the markers out of the text a mention is looked for in', () => {
    assert.equal(withoutAssignees('fix {@richard} and tell @ada'), 'fix   and tell @ada');
    assert.equal(withoutAssignees('ask @{@x}ada'), 'ask @ ada', 'and what stood around one makes no name');
  });
});

describe('giving lines away', () => {
  const at = (source: string, line: number, handle: string | null) => assignLines(source, [line], handle);

  it('writes the marker at the end of what the line says', () => {
    assert.equal(at('- [ ] fix it', 0, 'ada'), '- [ ] fix it {@ada}');
    assert.equal(at('A paragraph.', 0, 'ada'), 'A paragraph. {@ada}');
    assert.equal(at('## Title', 0, 'ada'), '## Title {@ada}');
  });

  it('puts it inside a table row, before the closing pipe', () => {
    assert.equal(at('| F-04 | high |', 0, 'ada'), '| F-04 | high {@ada} |');
    assert.match(renderMarkdown(`| a | b |\n|---|---|\n${at('| F-04 | high |', 0, 'ada')}`), /<td>high \{@ada\}<\/td><\/tr>/);
  });

  it('keeps a heading\'s closing hashes last, and a hard break asking', () => {
    assert.equal(at('## Title ##', 0, 'ada'), '## Title {@ada} ##');
    assert.equal(at('line  ', 0, 'ada'), 'line {@ada}  ');
    assert.equal(at('line\\', 0, 'ada'), 'line {@ada}\\');
    assert.equal(at('line\r', 0, 'ada'), 'line {@ada}\r');
  });

  it('sets exactly the owners it is given: earlier ones are replaced, not joined', () => {
    assert.equal(at('- fix it {@richard}', 0, 'ada'), '- fix it {@ada}');
    assert.equal(at('- fix it {@richard} {@ada}', 0, 'ada'), '- fix it {@ada}');
    assert.equal(at('| a | b {@richard} |', 0, 'ada'), '| a | b {@ada} |');
    assert.equal(assignLines('- fix it {@roe}', [0], ['ada', 'richard']), '- fix it {@ada} {@richard}');
    assert.equal(assignLines('- fix it {@roe}', [0], []), '- fix it');
  });

  it('adds a second owner behind the first, and none twice', () => {
    const people = [ada, roe, miles];
    assert.equal(addOwner('- fix it {@ada}', [0], 'richardroe', people), '- fix it {@ada} {@richardroe}');
    assert.equal(addOwner('| a | high {@ada} |', [0], 'richardroe', people), '| a | high {@ada} {@richardroe} |');
    // Already there under another spelling: the same person, so nothing moves.
    assert.equal(addOwner('- fix it {@adalovelace} and more', [0], 'ada', people), '- fix it {@adalovelace} and more');
    assert.equal(addOwner('- a {@ada}\n- b', [0, 1], 'ada', people), '- a {@ada}\n- b {@ada}');
  });

  it('takes one person off, whatever handle names them, and leaves the rest', () => {
    const people = [ada, roe, miles];
    assert.equal(removeOwner('- fix it {@adalovelace} {@richardroe}', [0], 'u-ada', people), '- fix it {@richardroe}');
    assert.equal(removeOwner('- fix it {@ada}', [0], 'u-ada', people), '- fix it');
    // A typo is the author's to see, not this function's to tidy away.
    assert.equal(removeOwner('- fix it {@ada} {@nobdy}', [0], 'u-ada', people), '- fix it {@nobdy}');
  });

  it('leaves a line alone when its owners do not change — a marker mid-sentence included', () => {
    const people = [ada, roe];
    const line = '- ask {@ada} about the cache';
    assert.equal(removeOwner(line, [0], 'u-roe', people), line);
    assert.equal(addOwner(line, [0], 'ada', people), line);
    assert.equal(addOwner(line, [0], 'richardroe', people), '- ask about the cache {@ada} {@richardroe}');
  });

  it('takes it back without leaving a space behind', () => {
    assert.equal(at('- fix it {@ada}', 0, null), '- fix it');
    assert.equal(at(at(at('- fix it', 0, 'ada'), 0, 'roe'), 0, null), '- fix it');
  });

  it('leaves an example in a code span where it is', () => {
    assert.equal(at('write `{@ada}` like so', 0, 'roe'), 'write `{@ada}` like so {@roe}');
  });

  it('refuses lines nobody can own, and lines that are not there', () => {
    const source = ['```', 'code', '```', '', 'Title', '---', '| a |', '| --- |', '***'].join('\n');
    assert.equal(assignLines(source, [0, 1, 2, 3, 5, 7, 8, 42, -1, 1.5], 'ada'), source);
    assert.equal(assignLines(source, [4, 6], 'ada').split('\n')[4], 'Title {@ada}');
  });

  it('gives several lines at once, each its own marker', () => {
    assert.equal(assignLines('- a\n- b\n- c', [0, 2], 'ada'), '- a {@ada}\n- b\n- c {@ada}');
  });
});

describe('the renderer', () => {
  const people = [ada, roe];
  const options = {
    lines: true,
    person: (handle: string) => {
      const found = resolveHandle(people, handle);
      return found ? { id: found.id, name: found.name, me: found.id === 'u-ada' } : null;
    },
  };

  it('draws a marker as the person it names, louder when it is the reader', () => {
    const html = renderMarkdown('- fix {@richardroe}\n- and {@ada}', options);
    // Focusable and carrying the id: who "Richard Roe" is, is the person card's to say.
    assert.match(html, /<span class="md-assignee" data-user="u-roe" tabindex="0"><span class="md-assignee-face" aria-hidden="true">R<\/span>Richard Roe<\/span>/);
    assert.match(html, /class="md-assignee md-assignee-me" data-user="u-ada"/);
  });

  it('leaves a marker as text where nobody is asked, or nobody answers', () => {
    assert.match(renderMarkdown('- fix {@ada}'), /\{@ada\}/);
    assert.match(renderMarkdown('- fix {@nobody}', options), /\{@nobody\}/);
  });

  it('never draws one inside code, a link, or an address', () => {
    assert.match(renderMarkdown('`{@ada}`', options), /<code>\{@ada\}<\/code>/);
    const linked = renderMarkdown('[x](https://e.com/{@ada}) https://e.com/a{@ada}', options);
    assert.doesNotMatch(linked, /md-assignee/);
  });

  it('keeps a name with underscores a name', () => {
    const odd = { id: 'u-odd', name: 'a_b_c', email: 'odd@example.com' };
    const html = renderMarkdown('x {@odd}', { person: (h: string) => (resolveHandle([odd], h) ? { id: 'u-odd', name: 'a_b_c' } : null) });
    assert.match(html, />a_b_c<\/span>/);
    assert.doesNotMatch(html, /<em>/);
  });

  it('numbers exactly the lines a marker can go on', () => {
    const source = [
      '# Title', //               0
      '', //                      1
      'one', //                   2
      'paragraph', //             3 — numbered by its last line
      '', //                      4
      '- item', //                5
      '  - nested', //            6
      '- [ ] box', //             7
      '', //                      8
      '> quoted', //              9
      '> - in a quote', //       10
      '', //                     11
      '| a | b |', //            12
      '|---|---|', //            13
      '| c | d |', //            14
      '', //                     15
      'Setext', //               16
      '---', //                  17
      '', //                     18
      '```', //                  19
      'code', //                 20
      '```', //                  21
    ].join('\n');
    const numbered = [...renderMarkdown(source, { lines: true }).matchAll(/<(\w+)[^>]*data-line="(\d+)"/g)]
      .map((match) => `${match[1]}:${match[2]}`);
    assert.deepEqual(numbered, ['h1:0', 'p:3', 'li:5', 'li:6', 'li:7', 'p:9', 'li:10', 'tr:12', 'tr:14', 'h2:16']);
  });

  it('numbers nothing unless asked, so every other surface renders as before', () => {
    assert.doesNotMatch(renderMarkdown('# a\n\n- b\n\n| c |\n|---|\n| d |'), /data-line/);
  });

  it('reads as the handle in a card and in plain text', () => {
    assert.equal(excerpt('Fix the login {@ada}'), 'Fix the login @ada');
    assert.equal(markdownAsText('Fix the login {@ada}'), 'Fix the login @ada');
  });
});
