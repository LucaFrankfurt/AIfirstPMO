/**
 * A filter you can write down.
 *
 * Three things are worth pinning: it parses what people type, it prints back to
 * something that parses to the same thing, and — the one that matters most —
 * it says *no* clearly. A query language whose failure mode is "returns
 * nothing" is one people stare at; the errors below are the feature.
 *
 * A fourth since the free text became a search rather than a substring: what is
 * not a clause reaches `filters.text` as written, quotes and all, because
 * `parseTerms` is what reads it from there. The round trip is what that rests
 * on — a phrase that loses its quotes on the way through the printer is a
 * phrase that quietly stops being one the next time the box is opened.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { countFilters, matchesTerms, parseQuery, parseQuickAdd, parseTerms, printQuery, termsKey, type Filters, type QueryVocabulary } from '@kolibri/shared';

const vocabulary: QueryVocabulary = {
  meId: 'u-me',
  states: [
    { id: 's-todo', name: 'Todo', group_key: 'unstarted' },
    { id: 's-doing', name: 'In Progress', group_key: 'started' },
    { id: 's-done', name: 'Done', group_key: 'completed' },
  ],
  people: [
    { id: 'u-me', name: 'Grace Hopper', email: 'grace@example.com' },
    { id: 'u-ada', name: 'Ada Lovelace', email: 'ada@example.com' },
  ],
  labels: [{ id: 'l-design', name: 'design' }, { id: 'l-ops', name: 'ops' }],
  cycles: [{ id: 'c-1', name: 'Sprint 1' }],
  modules: [{ id: 'm-1', name: 'Launch' }],
  projects: [{ id: 'p-web', key: 'WEB', name: 'Website' }],
};

const parse = (text: string) => parseQuery(text, vocabulary);

describe('what a query can ask', () => {
  it('reads a conjunction of the obvious things', () => {
    const { filters, errors } = parse('assignee = me AND priority in (urgent, high) AND state = "In Progress"');
    assert.deepEqual(errors, []);
    assert.deepEqual(filters.assignee, ['u-me']);
    assert.deepEqual(filters.priority, ['urgent', 'high']);
    assert.deepEqual(filters.state, ['s-doing']);
  });

  it('reads a negation, which is the second thing anybody wants', () => {
    const { filters, errors } = parse('state != Done');
    assert.deepEqual(errors, []);
    assert.deepEqual(filters.not?.state, ['s-done']);
    assert.equal(filters.state, undefined, 'a negation is not also an inclusion');
  });

  it('reads `not in` for a list', () => {
    const { filters } = parse('priority not in (low, none)');
    assert.deepEqual(filters.not?.priority, ['low', 'none']);
  });

  it('takes a colon as well as an equals, because people type both', () => {
    assert.deepEqual(parse('label: design').filters.label, ['l-design']);
    assert.deepEqual(parse('label = design').filters.label, ['l-design']);
  });

  it('resolves a person by name or by address', () => {
    assert.deepEqual(parse('assignee = "Ada Lovelace"').filters.assignee, ['u-ada']);
    assert.deepEqual(parse('assignee = ada@example.com').filters.assignee, ['u-ada']);
  });

  it('takes an `@` for somebody, by the names a new task is typed with', () => {
    for (const typed of ['@ada', '@Ada', '@"Ada Lovelace"', '@adalovelace', '@ada@example.com']) {
      assert.deepEqual(parse(typed), { filters: { assignee: ['u-ada'] }, errors: [] }, typed);
      const quick = parseQuickAdd(typed, { today: '2030-01-01', people: vocabulary.people });
      assert.deepEqual(quick.assignees, ['u-ada'], `${typed} on a new task`);
    }
    assert.deepEqual(parse('@me').filters, { assignee: ['u-me'] });
    assert.deepEqual(parse('@me @ada state != Done kiosk').filters, { assignee: ['u-me', 'u-ada'], not: { state: ['s-done'] }, text: 'kiosk' });
    assert.deepEqual(parse('reviewer = @ada AND assignee in (@me, none)').filters, { reviewer: ['u-ada'], assignee: ['u-me', ''] });
    // Only where it begins a word, and not in quotes: an address is an address.
    assert.deepEqual(parse('mail ada@example.com').filters, { text: 'mail ada@example.com' });
    assert.deepEqual(parse('"@media" print').filters, { text: '"@media" print' });
    assert.deepEqual(parse('@').filters, {}, 'a name somebody is about to type');
  });

  it('leaves somebody out with a minus before the `@`, and takes a whole name in a clause', () => {
    for (const typed of ['-@ada', '-@"Ada Lovelace"', 'assignee != @"Ada Lovelace"']) {
      assert.deepEqual(parse(typed), { filters: { not: { assignee: ['u-ada'] } }, errors: [] }, typed);
    }
    assert.deepEqual(parse('reviewer in (@"Ada Lovelace", @me) label = #design'), { filters: { reviewer: ['u-ada', 'u-me'], label: ['l-design'] }, errors: [] });
    assert.deepEqual(parse('-@nobody').errors.map((error) => error.code), ['person']);
    assert.deepEqual(parse('-"@media" print').filters, { text: '-"@media" print' }, 'in quotes it is a word');
  });

  it('asks who reviews it in the same words as who is on it', () => {
    assert.deepEqual(parse('reviewer = me').filters.reviewer, ['u-me']);
    assert.deepEqual(parse('reviewer in (ada@example.com, none)').filters.reviewer, ['u-ada', '']);
    assert.deepEqual(parse('reviewer != "Ada Lovelace"').filters.not?.reviewer, ['u-ada']);
    assert.equal(parse('reviewer = Nobodyknown').errors.length, 1);
  });

  it('resolves a project by key or by name', () => {
    assert.deepEqual(parse('project = WEB').filters.project, ['p-web']);
    assert.deepEqual(parse('project = Website').filters.project, ['p-web']);
  });

  it('knows the empty answer, which no name can express', () => {
    assert.deepEqual(parse('assignee = none').filters.assignee, ['']);
    assert.deepEqual(parse('cycle = none').filters.cycle, ['']);
  });

  it('reads `is:` as a state group, in the words people use', () => {
    assert.deepEqual(parse('is: done').filters.group, ['completed']);
    assert.deepEqual(parse('is: open').filters.group, ['backlog', 'unstarted', 'started'], 'what nobody has finished, begun or not');
    assert.deepEqual(parse('is != open').filters.not?.group, ['backlog', 'unstarted', 'started']);
    assert.deepEqual(parse('is != done').filters.not?.group, ['completed']);
  });

  it('reads the four due buckets, and the comparisons people write for them', () => {
    assert.equal(parse('due = overdue').filters.due, 'overdue');
    assert.equal(parse('due < today').filters.due, 'overdue');
    assert.equal(parse('due <= 7d').filters.due, 'week');
    assert.equal(parse('due in (today)').filters.due, 'today', 'a list of one is one answer');
    assert.equal(parse('due = none').filters.due, 'none');
  });

  it('asks what stands in the way, and how long work has lain there', () => {
    assert.equal(parse('blocked = yes').filters.blocked, true);
    assert.equal(parse('blocked: no').filters.blocked, false);
    assert.equal(parse('is: blocked').filters.blocked, true, 'which is how people ask for it');
    assert.equal(parse('is != blocked').filters.blocked, false);
    assert.equal(parse('in_review = yes').filters.in_review, true);
    assert.equal(parse('in_review: no').filters.in_review, false);
    assert.deepEqual(parse('is: review').filters, { in_review: true });
    // Elapsed time: past fourteen days and at least fourteen days part ways for
    // an instant, and both are the fourteen whole days the filter counts.
    for (const said of ['quiet > 14', 'quiet >= 14', 'quiet: 14', 'untouched > 14d', 'quiet > 2w']) {
      assert.deepEqual(parse(said), { filters: { quiet: 14 }, errors: [] }, said);
    }
    assert.equal(parse('waiting > 3').filters.waiting, 3);
    assert.equal(parse('subtasks = open').filters.subtasks, 'open');
    assert.equal(parse('subtasks != open').filters.subtasks, 'none');
  });

  it('asks who wrote it down, which is not who is on it', () => {
    assert.deepEqual(parse('created_by = me').filters, { created_by: ['u-me'] });
    assert.deepEqual(parse('creator in (me, "Ada Lovelace")').filters.created_by, ['u-me', 'u-ada']);
    assert.deepEqual(parse('author = none').filters.created_by, ['']);
  });

  it('treats bare words as a text search, which is what a filter box is for', () => {
    const { filters, errors } = parse('login loop');
    assert.deepEqual(errors, []);
    assert.equal(filters.text, 'login loop');
  });

  it('mixes a text search with a clause', () => {
    const { filters } = parse('login assignee = me');
    assert.equal(filters.text, 'login');
    assert.deepEqual(filters.assignee, ['u-me']);
  });

  it('keeps the quotes a phrase was written with', () => {
    // The scanner takes them off as delimiters. Without putting them back the
    // one thing they were for is gone before anything reads the text.
    assert.equal(parse('"design review"').filters.text, '"design review"');
    assert.equal(parse('text ~ "design review"').filters.text, '"design review"');
    assert.equal(parse('rechnung "design review" -entwurf').filters.text, 'rechnung "design review" -entwurf');
  });

  it('keeps the minus with the phrase it is in front of', () => {
    // Apart, the minus is nothing and the phrase is what the list then shows.
    assert.equal(parse('rechnung -"design review"').filters.text, 'rechnung -"design review"');
    assert.equal(parse('title ~ -"design review"').filters.text, '-"design review"');
  });

  it('adds what a clause searches for to the words around it', () => {
    assert.equal(parse('rechnung title ~ entwurf').filters.text, 'rechnung entwurf');
  });

  it('takes an apostrophe for a letter of the word it stands in', () => {
    for (const word of ["l'équipe", "aujourd'hui", "it's", "Anna's"]) assert.equal(parse(word).filters.text, word);
    assert.equal(parse("'l'équipe de vente'").filters.text, `"l'équipe de vente"`, 'and at the start of one it still quotes');
    assert.deepEqual(parse("state='In Progress'").filters.state, ['s-doing']);
  });

  it('lets a quoted word be a word rather than a connector', () => {
    // `and` joins clauses; `"and"` is something somebody is looking for. The
    // check could not tell them apart and ate the second one.
    assert.equal(parse('"and"').filters.text, '"and"');
    assert.equal(parse('salt and pepper').filters.text, 'salt pepper');
  });

  it('takes an exclamation mark for a mark of the word it ends', () => {
    for (const text of ['wow!', '!', 'Achtung! Baustelle', '!!! a !b']) assert.deepEqual(parse(text), { filters: { text }, errors: [] });
    assert.deepEqual(parse('Achtung! state!=Done').filters, { text: 'Achtung!', not: { state: ['s-done'] } });
  });

  it('does not need spaces around the operator', () => {
    const { filters, errors } = parse('state!=Done');
    assert.deepEqual(errors, []);
    assert.deepEqual(filters.not?.state, ['s-done']);
  });

  it('is case-insensitive about fields, operators and names', () => {
    const { filters, errors } = parse('STATE In (todo, DONE) and Priority = URGENT');
    assert.deepEqual(errors, []);
    assert.deepEqual(filters.state, ['s-todo', 's-done']);
    assert.deepEqual(filters.priority, ['urgent']);
  });
});

describe('what it refuses, and how', () => {
  it('names the value it could not find rather than returning nothing', () => {
    const { errors } = parse('state = Dnoe');
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /No state here is called "Dnoe"/);
    // And points at it, so an editor can underline the right word.
    assert.equal(errors[0].at, 8);
    assert.equal(errors[0].length, 4);
  });

  it('says that nobody is called that, or that two people are, and searches for neither', () => {
    const nobody = parse('@alan kiosk');
    assert.match(nobody.errors[0].message, /Nobody here is called "alan"/);
    assert.deepEqual(nobody.filters, { assignee: ['alan'], text: 'kiosk' }, 'kept, like any name nothing answers to: a list of everything would be the wrong answer');
    const two = parseQuery('@alex', { people: [{ id: 'u-1', name: 'Alex Stone' }, { id: 'u-2', name: 'Alex Rivers' }] });
    assert.deepEqual([two.errors.length, two.errors[0].message], [1, '"alex" could be Alex Stone, Alex Rivers — write the whole name']);
    assert.equal(parseQuery('@me', {}).errors.length, 1);
  });

  it('explains that OR between fields is not something a view can hold', () => {
    const { errors } = parse('assignee = me OR priority = urgent');
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /put the alternatives in one field/);
  });

  it('lists the priorities when one is wrong', () => {
    const { errors } = parse('priority = blocker');
    assert.match(errors[0].message, /not a priority — try urgent, high, medium, low, none/);
  });

  it('says a date comparison is not a thing a saved view holds', () => {
    const { errors } = parse('due < 2026-09-01');
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /overdue, today, week or none/);
  });

  it('names a filter word nobody knows, and the one that was probably meant', () => {
    // All of these used to become a search for their own words, find nothing,
    // and look like an answer.
    for (const [said, meant] of [
      ['priorty = high', 'priority'], ['asignee in (me, none)', 'assignee'], ['priorty: high', 'priority'],
      ['lable != bug', 'label'], ['updated < 14d', 'quiet'], ['reporter = me', 'created_by'], ['owner not in (me)', 'assignee'],
    ]) {
      const { filters, errors } = parse(`login ${said} AND due = today`);
      assert.deepEqual(errors.map((error) => [error.code, error.vars.near]), [['unknownNear', meant]], said);
      assert.match(errors[0].message, /^Unknown filter: \w+; did you mean \w+\?$/);
      assert.equal(errors[0].at, 6, 'and points at the word');
      assert.deepEqual(filters, { text: 'login', due: 'today' }, `${said}: its words are not a search, and the rest still counts`);
    }
  });

  it('says what there is when nothing is near', () => {
    const { filters, errors } = parse('zebra = 5');
    assert.deepEqual(filters, {});
    assert.equal(errors[0].code, 'unknown');
    assert.match(errors[0].message, /Unknown filter: zebra\. There are state, .*quiet.* quotes to search/);
  });

  it('leaves a title alone, colon and all', () => {
    for (const said of [
      'login in safari', 'blocked in review', 'waiting in the queue', 'Fix: login', 'https://example.com/a', '"priorty = high"',
      'author in residence', 'quiet not working',
    ]) {
      const { filters, errors } = parse(said);
      assert.deepEqual(errors, [], said);
      assert.deepEqual(Object.keys(filters), ['text'], said);
    }
  });

  it('refuses what a view cannot hold, for the questions with one answer', () => {
    const wrong = (text: string) => {
      const { filters, errors } = parse(text);
      assert.deepEqual(filters, {}, `${text} asked something all the same`);
      return errors.map((error) => error.code);
    };
    assert.deepEqual(wrong('quiet < 3'), ['days'], 'touched lately is not something it can ask');
    assert.deepEqual(wrong('quiet > soon'), ['days']);
    assert.deepEqual(wrong('waiting > 0'), ['days']);
    assert.deepEqual(wrong('blocked = maybe'), ['yesNo']);
    assert.deepEqual(wrong('subtasks = 3'), ['subtasks']);
    assert.deepEqual(wrong('created_by != me'), ['exclude']);
    assert.deepEqual(wrong('in_review = me'), ['yesNo']);
  });

  it('refuses a question it would answer with the opposite, or with half of it', () => {
    const wrong = (text: string) => {
      const { filters, errors } = parse(text);
      assert.deepEqual(filters, {}, `${text} asked something all the same`);
      assert.equal(errors.length, 1, text);
      return [errors[0].code, errors[0].vars.like];
    };
    assert.deepEqual(wrong('due != none'), ['exclude', 'due = overdue']);
    assert.deepEqual(wrong('due not in (overdue)'), ['exclude', 'due = overdue']);
    assert.deepEqual(wrong('due in (overdue, today)'), ['single', undefined]);
    assert.deepEqual(wrong('due > today'), ['compare', 'due = today']);
    assert.deepEqual(wrong('due <= today'), ['compare', 'due = today'], 'which would be the late ones too');
    assert.deepEqual(wrong('priority >= high'), ['compare', 'priority in (urgent, high)']);
    assert.deepEqual(wrong('state < Done'), ['compare', 'state = Done']);
    assert.deepEqual(wrong('label ~ design'), ['compare', 'label = design']);
    assert.deepEqual(wrong('title != Entwurf'), ['minus', '-Entwurf']);
    assert.deepEqual(wrong('title != "design review"'), ['minus', '-"design review"']);
    assert.deepEqual(wrong('title in (a, b)'), ['single', undefined], 'two words are both, and `in` is either');
    assert.match(parse('priority >= high').errors[0].message, /^`priority` does not go with `>=` — name .* `priority in \(urgent, high\)`$/);
    // A minus belongs to the search. In front of a name it is part of the name.
    assert.deepEqual(parse('label = -"design"').errors.map((error) => error.vars.value), ['-design']);
  });

  it('notices a clause with nothing after the operator', () => {
    const { errors } = parse('state =');
    assert.match(errors[0].message, /needs something after/);
  });

  it('notices an unclosed list', () => {
    const { errors } = parse('priority in (urgent, high');
    assert.match(errors[0].message, /missing its closing bracket/);
  });

  it('keeps the clauses it understood alongside the ones it did not', () => {
    // Half a query is more useful than none: the good clause still applies and
    // the error says which word to fix.
    const { filters, errors } = parse('assignee = me AND state = Nowhere');
    assert.deepEqual(filters.assignee, ['u-me']);
    assert.equal(errors.length, 1);
    // The unresolved one is kept rather than dropped. Dropping it would widen
    // the filter silently, which is worse than one that matches nothing and
    // says which word is wrong.
    assert.deepEqual(filters.state, ['Nowhere']);
  });
});

describe('printing one back', () => {
  const round = (text: string) => {
    const { filters, errors } = parse(text);
    assert.deepEqual(errors, [], `"${text}" did not parse`);
    const printed = printQuery(filters, vocabulary);
    const again = parseQuery(printed, vocabulary);
    assert.deepEqual(again.errors, [], `"${printed}" did not parse back`);
    assert.deepEqual(again.filters, filters, `"${text}" printed as "${printed}"`);
    return printed;
  };

  it('survives the round trip', () => {
    round('assignee = me AND priority in (urgent, high)');
    round('state != Done');
    round('project = WEB AND label in (design, ops)');
    round('is: done');
    round('due = overdue');
    round('cycle = none');
    round('reviewer in (me, none) AND reviewer != ada@example.com');
    assert.equal(
      round('subtasks = none AND waiting > 3 AND quiet >= 2w AND is: blocked AND creator in (me, none)'),
      'created_by in (me, none) AND blocked = yes AND quiet > 14 AND waiting > 3 AND subtasks = none',
    );
    round('blocked = no AND created_by = "Ada Lovelace"');
    assert.equal(round('is: open AND is: review'), 'group = open AND in_review = yes');
    round('in_review = no AND is != open');
  });

  it('survives it with a search in it, quotes and minus and all', () => {
    // Printed as bare words rather than wrapped in `text ~ "…"`: a second pair
    // of quotes around `"design review"` is a different search, and the scanner
    // has no escape to spell its way back out of one.
    assert.equal(round('"design review"'), '"design review"');
    assert.equal(round('rechnung -entwurf'), 'rechnung -entwurf');
    assert.equal(round('state != Done AND "design review"'), 'state != Done AND "design review"');
    assert.equal(round('assignee = me AND WEB-12'), 'assignee = me AND WEB-12');
    round('"and"');
    assert.equal(round('"salt and pepper" -"to do"'), '"salt and pepper" -"to do"', 'an `and` inside a phrase is in no danger');
    round("l'équipe AND state = Todo");
  });

  it('gives back words that look like a filter as the words they are', () => {
    // Saved before there was a filter called `waiting`, or stored by a screen
    // that only knew text. Read as a clause they would be an error, and the
    // list would show everything.
    for (const text of ['Waiting : customer', 'Stage = prod', 'due : friday', 'priorty : high', 'blocked in ( review )', 'login "waiting" > 3']) {
      const printed = printQuery({ text }, vocabulary);
      const again = parse(printed);
      assert.deepEqual(again.errors, [], printed);
      assert.deepEqual(Object.keys(again.filters), ['text'], printed);
      assert.equal(termsKey(parseTerms(again.filters.text!)).replace(/\*/g, ''), termsKey(parseTerms(text)).replace(/\*/g, ''), printed);
      assert.equal(printQuery(again.filters, vocabulary), printed, 'and settles there');
    }
    assert.equal(printQuery({ text: 'Waiting : customer' }, vocabulary), 'Waiting ":" customer');
    assert.equal(parse('Waiting ":" customer').filters.text, 'Waiting : customer', 'nothing about the stored words has changed');
  });

  it('does not hand a connector back to the parser as a join', () => {
    // A filter written before the text was a search: `text ~ "salt and pepper"`
    // stored the three words unquoted, and printing them bare would lose the
    // middle one. Quoted on the way out, it stays the word it was.
    const printed = printQuery({ text: 'salt and pepper' }, vocabulary);
    assert.equal(printed, 'salt "and" pepper');
    assert.equal(parse(printed).filters.text, 'salt "and" pepper');
    assert.equal(printQuery(parse(printed).filters, vocabulary), printed, 'and settles there');
  });

  it('gives back a word with an `@` in front as the word it was saved as', () => {
    const printed = printQuery({ text: '@media print' }, vocabulary);
    assert.equal(printed, '"@media" print');
    assert.deepEqual(parse(printed).errors, []);
    assert.equal(printQuery(parse(printed).filters, vocabulary), printed, 'and settles there');
    assert.equal(round('@ada kiosk'), 'assignee = "Ada Lovelace" AND kiosk');
    assert.equal(printQuery({ text: 'print -@media' }, vocabulary), 'print -"@media"');
    assert.deepEqual(parse('print -"@media"'), { filters: { text: 'print -"@media"' }, errors: [] });
  });

  it('says `me` rather than an id, and quotes what needs quoting', () => {
    const { filters } = parse('assignee = me AND state = "In Progress"');
    const printed = printQuery(filters, vocabulary);
    assert.match(printed, /assignee = me/);
    assert.match(printed, /state = "In Progress"/);
  });

  it('prints an id that no longer resolves, because an id parses as itself', () => {
    const printed = printQuery({ state: ['s-deleted'] }, vocabulary);
    assert.equal(printed, 'state = s-deleted');
    assert.deepEqual(parseQuery(printed, vocabulary).filters.state, ['s-deleted']);
  });

  it('prints nothing at all for no filters', () => {
    assert.equal(printQuery({}, vocabulary), '');
  });

  it('prints in a fixed order, so two equal filters are the same text', () => {
    // Canonical rather than as-typed: it is what makes one of these diffable
    // against last week's, and what stops the box rewriting itself differently
    // every time somebody opens it.
    const a = parse('state != Done AND assignee = me').filters;
    const b = parse('assignee = me AND state != Done').filters;
    assert.equal(printQuery(a, vocabulary), printQuery(b, vocabulary));
    assert.equal(printQuery(a, vocabulary), 'assignee = me AND state != Done');
  });
});

/**
 * The other half: what the list does with the text once it has it.
 *
 * `useVisibleTasks` reads `filters.text` through `parseTerms` and asks
 * `matchesTerms`, so the two calls below are the filter box's search, minus
 * React. Each case is one the old `toLowerCase().includes()` got wrong.
 */
describe('the text a filter searches for', () => {
  const finds = (query: string, task: string): boolean =>
    matchesTerms(task, parseTerms(parse(query).filters.text ?? ''));

  const TASK = 'WEB-3 Ship dark mode across the marketing site';

  it('is not stopped by an umlaut somebody did not type', () => {
    assert.ok(finds('prufen', 'WEB-9 Rechnung prüfen'));
  });

  it('does not need the words adjacent, or in order', () => {
    assert.ok(finds('marketing dark', TASK));
    assert.ok(finds('des rev', 'WEB-4 Design review'));
    assert.ok(finds("l'équip", "WEB-5 Planning de l'équipe"), 'and a word is found before it is complete, apostrophe or not');
  });

  it('does need them adjacent and in order when they are quoted', () => {
    assert.ok(finds('"dark mode"', TASK));
    assert.ok(!finds('"mode dark"', TASK));
  });

  it('leaves out what a minus names', () => {
    assert.ok(finds('dark', TASK));
    assert.ok(!finds('dark -mode', TASK));
  });

  it('finds a task by its number, hyphen or no hyphen', () => {
    assert.ok(finds('WEB-3', TASK));
    assert.ok(finds('web 3', TASK));
    assert.ok(!finds('WEB-4', TASK));
  });
});

/**
 * Counting what a filter asks, which the header draws as a badge.
 *
 * The case that matters is the one that used to throw: a `Filters` is a partial
 * and a spread can write a key with nothing under it. `Object.entries` reports
 * that key, and the branch for `field` handed it to `Object.values`, which does
 * not take `undefined`. Every Apply in the query box did exactly that.
 */
describe('counting what a filter asks', () => {
  it('counts a key that is there and skips one that is only named', () => {
    assert.equal(countFilters({}), 0);
    assert.equal(countFilters({ state: ['s-done'], due: 'overdue' }), 2);
    assert.equal(countFilters({ state: [] }), 0, 'an empty list asks nothing');
    assert.equal(countFilters({ field: undefined }), 0);
    assert.equal(countFilters({ state: ['s-done'], field: undefined }), 1);
  });

  it('counts a “no” as the answer it is', () => {
    assert.equal(countFilters({ blocked: false }), 1);
    assert.equal(countFilters({ blocked: true, quiet: 14, subtasks: 'open' }), 3);
  });

  it('counts each custom field rather than the object holding them', () => {
    assert.equal(countFilters({ field: { 'f-1': ['a'], 'f-2': ['b'] } }), 2);
    assert.equal(countFilters({ field: { 'f-1': [] } }), 0);
  });

  it('survives what the query box hands it', () => {
    // `{ ...parsed.filters, field: filters.field }` with no custom field in
    // sight: the key is written, the value is not, and this is what read it.
    const applied = { ...parse('state != Done AND rechnung').filters, field: undefined };
    assert.equal(countFilters(applied), 2);
  });
});

/**
 * A name two rows share.
 *
 * The picked half of this language has always answered "both" — `useFacetOptions`
 * merges them into one chip carrying both ids. The typed half used to answer
 * with an error, which nobody could act on once clauses reached a screen that
 * sees every project at once: there is a Done in each of them, and no id on
 * screen to use instead.
 */
describe('a name more than one row answers to', () => {
  const twins: QueryVocabulary = {
    states: [
      { id: 's-done-a', name: 'Done', group_key: 'completed' },
      { id: 's-done-b', name: 'Done', group_key: 'completed' },
      { id: 's-todo', name: 'Todo', group_key: 'unstarted' },
    ],
    labels: [{ id: 'l-a', name: 'Bug' }, { id: 'l-b', name: 'Bug' }],
  };

  it('means all of them, as the picked name does', () => {
    assert.deepEqual(parseQuery('state = Done', twins).filters.state, ['s-done-a', 's-done-b']);
    assert.deepEqual(parseQuery('label = Bug', twins).filters.label, ['l-a', 'l-b']);
  });

  it('says nothing is wrong, because nothing is', () => {
    assert.deepEqual(parseQuery('state = Done', twins).errors, []);
  });

  it('still excludes all of them when the clause is a negation', () => {
    assert.deepEqual(parseQuery('state != Done', twins).filters.not?.state, ['s-done-a', 's-done-b']);
  });

  it('leaves a name nobody answers to as the error it was', () => {
    const parsed = parseQuery('state = Dnoe', twins);
    assert.equal(parsed.errors.length, 1);
    assert.match(parsed.errors[0].message, /Dnoe/);
  });
});

/**
 * The round trip, where a name is not enough.
 *
 * `printQuery` writes names because names are readable, and `parseQuery` now
 * reads a shared name as all the rows that answer to it. Those two are only
 * compatible while the printer never writes a name that would come back wider
 * than it went out — which it did, and the board's filter stopped clearing:
 * the menu set one cycle, the field read it back as two, and toggling it off
 * removed the one the menu knew about and left the twin.
 */
describe('printing a name two rows answer to', () => {
  const twins: QueryVocabulary = {
    cycles: [
      { id: 'c-web', name: 'Cycle 2026-10' },
      { id: 'c-app', name: 'Cycle 2026-10' },
      { id: 'c-old', name: 'Cycle 2026-09' },
    ],
  };
  const back = (filters: Parameters<typeof printQuery>[0]) =>
    parseQuery(printQuery(filters, twins), twins).filters;

  it('writes the id when the filter holds only one of them', () => {
    assert.equal(printQuery({ cycle: ['c-web'] }, twins), 'cycle = c-web');
    assert.deepEqual(back({ cycle: ['c-web'] }).cycle, ['c-web']);
  });

  it('writes the name once when the filter holds all of them', () => {
    assert.equal(printQuery({ cycle: ['c-web', 'c-app'] }, twins), 'cycle = "Cycle 2026-10"');
    assert.deepEqual(back({ cycle: ['c-web', 'c-app'] }).cycle, ['c-web', 'c-app']);
  });

  it('still writes a name nobody shares', () => {
    assert.equal(printQuery({ cycle: ['c-old'] }, twins), 'cycle = "Cycle 2026-09"');
    assert.deepEqual(back({ cycle: ['c-old'] }).cycle, ['c-old']);
  });

  it('never says the same word twice and means two things by it', () => {
    assert.ok(!printQuery({ cycle: ['c-web', 'c-app'] }, twins).includes('", "'));
  });

  it('round-trips a mixture', () => {
    assert.deepEqual(back({ cycle: ['c-web', 'c-old'] }).cycle, ['c-web', 'c-old']);
  });
});

/**
 * A name that is something else as well.
 *
 * What a menu ticks is printed into the box and read back out of it a moment
 * later, so a name that comes back as another row, or as a word of the language
 * itself, turned the filter into a different one under the reader's hands.
 */
describe('a name that also means something else', () => {
  const words: QueryVocabulary = {
    meId: 'u-ada',
    // "Website" got the key WEB when it was made; "Web" came later.
    projects: [{ id: 'p-website', key: 'WEB', name: 'Website' }, { id: 'p-web', key: 'WB2', name: 'Web' }],
    labels: [{ id: 'l-none', name: 'None' }, { id: 'l-bug', name: 'Bug' }, { id: 'l-mark', name: ',' }, { id: 'l-both', name: `5" 'wide'` }],
    people: [
      { id: 'u-ada', name: 'Ada', email: 'ada@example.com' }, { id: 'u-me', name: 'Me', email: 'me@example.com' },
      { id: 'u-jo', name: 'José', email: 'jo@example.com' }, { id: 'u-jose', name: 'Jose', email: 'jose@example.com' },
    ],
  };
  const there = (filters: Filters, printed: string) => {
    assert.equal(printQuery(filters, words), printed);
    const back = parseQuery(printed, words);
    assert.deepEqual(back.errors, [], printed);
    assert.deepEqual(back.filters, filters, printed);
  };

  it('comes back as what was ticked', () => {
    there({ project: ['p-web'] }, 'project = Web');
    there({ project: ['p-website'] }, 'project = Website');
    there({ label: ['l-none'] }, 'label = "None"');
    there({ label: [''] }, 'label = none');
    there({ label: ['l-none', '', 'l-mark'] }, 'label in ("None", none, ",")');
    there({ assignee: ['u-me'] }, 'assignee = "Me"');
    there({ assignee: ['u-ada'] }, 'assignee = me');
    there({ label: ['l-both'] }, 'label = l-both');
  });

  it('is told apart by an address or a key where two rows are called the same', () => {
    there({ assignee: ['u-jose'] }, 'assignee = jose@example.com');
    there({ assignee: ['u-jo', 'u-jose'] }, 'assignee = "José"');
    const twins = { projects: [{ id: 'p-a', key: 'CAF', name: 'Café' }, { id: 'p-b', key: 'CAF2', name: 'Cafe' }] };
    assert.equal(printQuery({ project: ['p-b'] }, twins), 'project = CAF2');
    assert.deepEqual(parseQuery('project = CAF2', twins).filters.project, ['p-b']);
  });

  it('is the row spelt exactly like that, and otherwise the name', () => {
    const asked = (text: string) => parseQuery(text, words).filters.project;
    assert.deepEqual(asked('project = WEB'), ['p-website'], 'the key, as it is written');
    assert.deepEqual(asked('project = Web'), ['p-web']);
    assert.deepEqual(asked('project = web'), ['p-web']);
    assert.deepEqual(asked('project = wb2'), ['p-web']);
  });

  it('is the word of the language in quotes too, where nothing is called that', () => {
    assert.deepEqual(parseQuery('assignee = "none"', words).filters.assignee, ['']);
    assert.deepEqual(parseQuery('assignee = "me"', { ...words, people: [] }).filters.assignee, ['u-ada']);
  });
});
