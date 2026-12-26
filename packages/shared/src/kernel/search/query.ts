/**
 * A filter you can write down.
 *
 * `assignee = me AND priority in (urgent, high) AND state != Done` — the one
 * thing people leaving Jira ask for by name, and the reason is not expressive
 * power. It is that a filter made of dropdowns cannot be pasted into a message,
 * kept in a page, diffed against last week's, or read out loud. A filter that
 * is text can be all of those.
 *
 * **This is a surface over `Filters` and nothing more.** Every query parses to
 * the same structure the dropdowns produce, and every `Filters` prints back to
 * a query — so the text box and the menus are two views of one thing and can
 * never disagree. What that costs is honesty about the edges: `Filters` is a
 * conjunction of "is one of" and "is not one of", so `OR` between two different
 * fields is **not** expressible, and asking for it is an error with a sentence
 * explaining why rather than a query that quietly means something else.
 *
 * The other rule is that an unresolvable name is an error, not an empty set.
 * `state = Dnoe` filtering everything away is a query somebody stares at for
 * five minutes; `no state here is called "Dnoe"` is one they fix in five
 * seconds. That goes for the *word* as well as for the value: `priorty = high`
 * used to become a search for three words nobody wrote anywhere, and
 * `updated < 14d` answered "nothing here" to somebody looking for exactly the
 * work that was lying there. See `unknownFilter`.
 *
 * **The free text is not a field of its own dialect.** Whatever is not a clause
 * lands in `filters.text` and is read by `parseTerms` in `kernel/search` — the
 * same grammar as the search box and the index, so `"eine wortfolge"`, `-nicht`
 * and `FEE-1` mean here exactly what they mean there. The filter box used to
 * hand its text to a `toLowerCase().includes()`, which meant `prufen` missed
 * `prüfen`, `des rev` missed `Design review`, and two words had to be adjacent
 * and in order to find anything at all. Three ways of saying "that is not how
 * anybody types", in the one box that is shown a filter and asked to search.
 */
import { PRIORITIES, STATE_GROUPS, type Filters, type Priority, type StateGroup } from '../registry/types.ts';

/** What names mean, in this workspace, in this project. */
export interface QueryVocabulary {
  states?: { id: string; name: string; group_key?: string }[];
  people?: { id: string; name: string; email?: string | null }[];
  labels?: { id: string; name: string }[];
  cycles?: { id: string; name: string }[];
  modules?: { id: string; name: string }[];
  projects?: { id: string; key?: string | null; name: string }[];
  fields?: { id: string; name: string }[];
  /** Who `me` is. */
  meId?: string;
}

/**
 * What can be wrong with a line, each sentence once.
 *
 * In English, because the readers without a screen — an assistant, a log — get
 * these as they are. A screen has the `code` and says the same thing in its
 * reader's language: `query.error.*` in the client's locales.
 */
const SAYS = {
  or: 'OR between clauses is not something a saved view can hold — put the alternatives in one field instead, like `priority in (urgent, high)`',
  bracket: 'This list is missing its closing bracket',
  empty: '`{word}` needs something after `{op}`',
  unknown: 'Unknown filter: {word}. There are {list} — or put the words in quotes to search for them',
  unknownNear: 'Unknown filter: {word}; did you mean {near}?',
  due: '`due` can be overdue, today, week or none — not "{value}". A date comparison is not something a saved view holds',
  priority: '`{value}` is not a priority — try {list}',
  group: '`{value}` is not a state group — try {list}, or done / open',
  yesNo: '`{word}` is yes or no, not "{value}"',
  subtasks: '`subtasks` is open or none, not "{value}"',
  days: '`{word}` counts whole days, at least that many — write it like `{word} > {days}`',
  exclude: 'A saved view cannot leave out what `{word}` names — only ask for it, like `{word} = me`',
  me: '`me` needs a signed-in person, and there is not one here',
  name: 'No {word} here is called "{value}"',
} as const;

export type QueryErrorCode = keyof typeof SAYS;

export interface QueryError {
  message: string;
  /** The same sentence by name, with what it speaks of, for a screen with a language of its own. */
  code: QueryErrorCode;
  vars: Record<string, string>;
  /** Where in the text, so an editor can point at it. */
  at: number;
  length: number;
}

export interface QueryResult {
  filters: Filters;
  errors: QueryError[];
}

/* ------------------------------------------------------------- the fields */

/** Every name a clause may start with, and the `Filters` key it writes. */
const FIELDS = {
  state: 'state', status: 'state',
  group: 'group', is: 'group',
  priority: 'priority', p: 'priority',
  assignee: 'assignee', assigned: 'assignee',
  reviewer: 'reviewer',
  label: 'label', tag: 'label',
  cycle: 'cycle', sprint: 'cycle',
  module: 'module', milestone: 'module',
  project: 'project',
  created_by: 'created_by', creator: 'created_by', author: 'created_by',
  due: 'due',
  blocked: 'blocked',
  quiet: 'quiet', untouched: 'quiet',
  waiting: 'waiting',
  subtasks: 'subtasks',
  text: 'text', title: 'text', summary: 'text',
} as const;

type FilterKey = (typeof FIELDS)[keyof typeof FIELDS];

/** Which vocabulary list resolves a name for each field. */
const LOOKUP: Partial<Record<FilterKey, keyof QueryVocabulary>> = {
  state: 'states', assignee: 'people', reviewer: 'people', created_by: 'people',
  label: 'labels', cycle: 'cycles', module: 'modules', project: 'projects',
};

/**
 * Filter words that are ordinary words of a title as well.
 *
 * "blocked in review" and "waiting not needed" are things somebody searches
 * for, so after one of these `in` and `not` only join when a bracket follows.
 * The older words read them more loosely, and people have saved that.
 */
const PROSE = new Set<FilterKey>(['created_by', 'blocked', 'quiet', 'waiting', 'subtasks']);

/** What people type for a filter that is called something else. */
const MEANT: Record<string, keyof typeof FIELDS> = {
  updated: 'quiet', touched: 'quiet', stale: 'quiet', idle: 'quiet', silent: 'quiet', age: 'waiting', since: 'waiting',
  owner: 'assignee', person: 'assignee', reporter: 'created_by', requester: 'created_by', created: 'created_by',
  column: 'state', blocker: 'blocked', children: 'subtasks', deadline: 'due',
};

/** How many letters apart two words are; a swapped pair is one mistake. */
function apart(a: string, b: string): number {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_v, j) => (i ? (j ? 0 : i) : j)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + Number(a[i - 1] !== b[j - 1]));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
    }
  }
  return rows[a.length][b.length];
}

/** The filter word somebody probably meant, `within` a number of slips. */
function nearest(word: string, within: number): string | undefined {
  const [best] = Object.keys(FIELDS)
    .map((name) => ({ name, off: apart(word, name) }))
    .filter(({ name, off }) => off <= Math.min(within, Math.floor(name.length / 3)))
    .sort((a, b) => a.off - b.off);
  return best?.name;
}

/** Operators nobody writes by accident between two words of a title. A colon is the other kind. */
const COMPARES = new Set(['=', '!=', '<', '>', '<=', '>=', '~']);

const DAYS = /^(\d{1,4})(d|w)?$/;

const DUE_WORDS = new Set(['overdue', 'today', 'week', 'none']);

const fold = (value: string): string =>
  value.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();

/* ------------------------------------------------------------ the scanner */

interface Token { text: string; at: number; quoted: boolean }

/**
 * Words, quoted strings, operators and brackets.
 *
 * Written out rather than a regex with alternation, because the operator
 * characters are also the ones that end a word and getting that boundary wrong
 * makes `state!=Done` parse as a single word called `state!=Done`.
 */
function scan(input: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const char = input[i];
    if (/\s/.test(char)) { i++; continue; }

    if (char === '"' || char === "'") {
      const end = input.indexOf(char, i + 1);
      const stop = end === -1 ? input.length : end;
      out.push({ text: input.slice(i + 1, stop), at: i, quoted: true });
      i = stop + 1;
      continue;
    }

    if (char === '(' || char === ')' || char === ',') {
      out.push({ text: char, at: i, quoted: false });
      i++;
      continue;
    }

    // Two-character operators first, or `!=` scans as `!` then `=`.
    const two = input.slice(i, i + 2);
    if (two === '!=' || two === '<=' || two === '>=') {
      out.push({ text: two, at: i, quoted: false });
      i += 2;
      continue;
    }
    if ('=<>~:'.includes(char)) {
      out.push({ text: char, at: i, quoted: false });
      i++;
      continue;
    }

    let end = i;
    // `!` ends a word too, or `state!=Done` scans as one word called `state!`
    // and falls through to a text search — which is exactly the shape somebody
    // types when they are in a hurry.
    while (end < input.length && !/[\s(),=<>~:!"']/.test(input[end])) end++;
    out.push({ text: input.slice(i, end), at: i, quoted: false });
    i = end;
  }
  return out;
}

/* ------------------------------------------------------------- the parser */

const NEGATIVE = new Set(['!=', 'not in', 'not']);

/**
 * A token on its way into `filters.text`, with its quotes back on.
 *
 * `filters.text` is not a string to look for any more — it is a search, read by
 * `parseTerms` in the kernel, the same one the search box and the index use. So
 * `"design review"` has to still *be* quoted when it gets there, or the one
 * thing the quotes were for is gone by the time anybody asks: the scanner takes
 * them off as delimiters, and this is what says they were meaningful.
 *
 * Everything else travels as written. `-entwurf` is a word to the scanner and
 * an exclusion to `parseTerms`, and `FEE-1` is a word here and an identifier
 * there — neither needs anything from this.
 */
const asSearch = (token: Token): string => (token.quoted ? quote(token.text) : token.text);

export function parseQuery(input: string, vocabulary: QueryVocabulary = {}): QueryResult {
  const filters: Filters = {};
  const errors: QueryError[] = [];
  const tokens = scan(input);

  const fail = (code: QueryErrorCode, token: Token, vars: Record<string, string> = {}) =>
    errors.push({
      message: SAYS[code].replace(/\{(\w+)\}/g, (_, name: string) => vars[name] ?? ''),
      code, vars, at: token.at, length: token.text.length || 1,
    });

  const add = (key: FilterKey, values: string[], negated: boolean) => {
    if (negated) {
      const not = (filters.not ??= {});
      const current = (not as Record<string, string[]>)[key] ?? [];
      (not as Record<string, string[]>)[key] = [...new Set([...current, ...values])];
    } else {
      const current = (filters as Record<string, unknown>)[key] as string[] | undefined;
      (filters as Record<string, unknown>)[key] = [...new Set([...(current ?? []), ...values])];
    }
  };

  let i = 0;
  const peek = () => tokens[i];
  const next = () => tokens[i++];
  const plain = (at: number, word: string) => tokens[at] && !tokens[at].quoted && fold(tokens[at].text) === word;
  /** `in (` or `not in (`: a list, whatever the word before it is. */
  const listAhead = () => (plain(i, 'in') ? plain(i + 1, '(') : plain(i, 'not') && plain(i + 1, 'in') && plain(i + 2, '('));

  /**
   * Whether this is a clause about something there is no filter for.
   *
   * It has to look like one: a word, then a comparison or a list. "login in
   * Safari" does not, and neither does "Fix: login" — a title with a colon in
   * it is a title. Only where the word before the colon is a filter with one
   * slip in it was a filter clearly meant.
   */
  const unknownFilter = (token: Token, word: string): boolean => {
    if (token.quoted || !/^[a-z][\w-]*$/.test(word)) return false;
    const operator = peek();
    if (!operator || operator.quoted) return false;
    return COMPARES.has(operator.text) || listAhead() || (operator.text === ':' && !!nearest(word, 1));
  };

  while (i < tokens.length) {
    const start = next()!;
    const word = fold(start.text);

    // Unquoted only. `"and"` is a word somebody is searching for — it reaches
    // the text search below, where the quotes now mean something, and a
    // connector check that could not tell the two apart ate it silently.
    if (!start.quoted && (word === 'and' || word === '&&')) continue;
    if (!start.quoted && (word === 'or' || word === '||')) {
      fail('or', start);
      continue;
    }

    // A bare word with no operator after it is a text search, which is what
    // somebody typing into a filter box means nine times in ten.
    const key: FilterKey | undefined = Object.hasOwn(FIELDS, word) ? FIELDS[word as keyof typeof FIELDS] : undefined;
    const operator = peek();
    const isOperator = operator && !operator.quoted && ['=', '!=', ':', '<', '>', '<=', '>=', '~'].includes(operator.text);
    const isIn = operator && !operator.quoted && (key && PROSE.has(key) ? listAhead() : ['in', 'not'].includes(fold(operator.text)));

    if (!(key ? isOperator || isIn : unknownFilter(start, word))) {
      filters.text = `${filters.text ? `${filters.text} ` : ''}${asSearch(start)}`;
      continue;
    }

    let negated = false;
    let op = next()!.text;
    if (fold(op) === 'not') {
      negated = true;
      const after = peek();
      if (after && fold(after.text) === 'in') { next(); op = 'not in'; } else op = '!=';
    } else if (NEGATIVE.has(op)) {
      negated = true;
    }

    // The values: one word, or a bracketed list.
    const values: Token[] = [];
    if (peek()?.text === '(') {
      next();
      while (i < tokens.length && peek()!.text !== ')') {
        const value = next()!;
        if (value.text === ',') continue;
        values.push(value);
      }
      if (peek()?.text === ')') next();
      else fail('bracket', start);
    } else if (peek()) {
      values.push(next()!);
    }

    // The whole clause goes, and the sentence says so. What it asked is not
    // known, so there is nothing to keep — and its words were never a search.
    if (!key) {
      const near = MEANT[word] ?? nearest(word, 2);
      if (near) fail('unknownNear', start, { word: start.text, near });
      else fail('unknown', start, { word: start.text, list: [...new Set(Object.values(FIELDS))].join(', ') });
      continue;
    }

    if (!values.length) {
      fail('empty', start, { word: start.text, op });
      continue;
    }

    /* ---------------------------------------------------- the special ones */

    if (key === 'text') {
      filters.text = values.map(asSearch).join(' ');
      continue;
    }

    if (key === 'due') {
      const raw = fold(values[0].text);
      // `due < today` is what somebody types for overdue, and `due <= 7d` for
      // the coming week. The model holds four buckets rather than a date
      // comparison, so those are the four this can honestly mean.
      const word_ = raw === 'today' && (op === '<' || op === '<=') ? 'overdue'
        : /^(7d|1w|week)$/.test(raw) && (op === '<' || op === '<=' || op === '=' || op === ':') ? 'week'
          : DUE_WORDS.has(raw) ? raw : null;
      if (!word_) {
        fail('due', values[0], { value: values[0].text });
        continue;
      }
      filters.due = word_ as Filters['due'];
      continue;
    }

    if (key === 'priority') {
      const resolved: string[] = [];
      for (const value of values) {
        const priority = PRIORITIES.find((entry) => entry === fold(value.text));
        if (priority) resolved.push(priority);
        else fail('priority', value, { value: value.text, list: PRIORITIES.join(', ') });
      }
      if (resolved.length) add('priority', resolved as Priority[], negated);
      continue;
    }

    // "Blocked" is what somebody calls a task, not a group its state is in, and
    // `is: blocked` is how they ask for it.
    if (key === 'blocked' || (key === 'group' && values.length === 1 && fold(values[0].text) === 'blocked')) {
      const raw = key === 'group' ? 'yes' : fold(values[0].text);
      const yes = /^(yes|true|1)$/.test(raw);
      if (values.length === 1 && (yes || /^(no|false|0)$/.test(raw))) filters.blocked = yes !== negated;
      else fail('yesNo', values[0], { word: start.text, value: values[0].text });
      continue;
    }

    if (key === 'subtasks') {
      const raw = fold(values[0].text);
      if (values.length === 1 && /^(open|none|done)$/.test(raw)) filters.subtasks = (raw === 'open') !== negated ? 'open' : 'none';
      else fail('subtasks', values[0], { value: values[0].text });
      continue;
    }

    if (key === 'quiet' || key === 'waiting') {
      // Time goes on, so "more than 14 days" and "at least 14 days" part ways
      // for one instant and are the same question for the rest of it: both are
      // the fourteen whole days `Filters` holds. Fewer than so many days is a
      // question it cannot hold.
      const [, count, unit] = DAYS.exec(fold(values[0].text)) ?? [];
      const days = Number(count ?? 0) * (unit === 'w' ? 7 : 1);
      if (values.length === 1 && days > 0 && ['>', '>=', '=', ':'].includes(op)) filters[key] = days;
      else fail('days', start, { word: start.text, days: String(days || 14) });
      continue;
    }

    if (key === 'created_by' && negated) {
      fail('exclude', start, { word: start.text });
      continue;
    }

    if (key === 'group') {
      const resolved: string[] = [];
      for (const value of values) {
        const raw = fold(value.text);
        // `is:done` and `is:open` are what people type; neither is a group name.
        const group = raw === 'done' ? 'completed' : raw === 'open' ? 'unstarted'
          : STATE_GROUPS.find((entry) => entry === raw);
        if (group) resolved.push(group);
        else fail('group', value, { value: value.text, list: STATE_GROUPS.join(', ') });
      }
      if (resolved.length) add('group', resolved as StateGroup[], negated);
      continue;
    }

    /* ------------------------------------------------------ the named ones */

    const list = (vocabulary[LOOKUP[key]!] ?? []) as { id: string; name: string; key?: string | null; email?: string | null }[];
    const resolved: string[] = [];
    for (const value of values) {
      const want = fold(value.text);

      if (LOOKUP[key] === 'people' && want === 'me') {
        if (vocabulary.meId) resolved.push(vocabulary.meId);
        else fail('me', value);
        continue;
      }
      // "Nobody is on it" and "nothing is set" — the empty answer, which every
      // filter of this kind needs and no name can express.
      if (want === 'none' || want === 'empty' || want === 'nobody') {
        resolved.push('');
        continue;
      }

      const matches = list.filter((entry) => fold(entry.name) === want
        || (entry.key && fold(String(entry.key)) === want)
        || (entry.email && fold(String(entry.email)) === want)
        || entry.id === value.text);
      if (matches.length) {
        // A name several rows share means *all* of them, which is the rule the
        // picked half of this language has always followed: `useFacetOptions`
        // merges two projects' "Bug" into one chip carrying both ids, because
        // "a search that silently picked one of the two would be wrong in a way
        // nobody could see". Typing the same name used to be an error instead —
        // `More than one state is called "Done" — use its id, or rename one` —
        // which was survivable while clauses only ever ran inside one project,
        // where there is one Done. The moment the search screen started reading
        // them, the most ordinary sentence anybody types became an error with
        // no id on screen to follow the advice with, and `#Bug` and
        // `label = Bug` meant different things in the same box.
        resolved.push(...matches.map((entry) => entry.id));
      } else {
        fail('name', value, { word: key, value: value.text });
        // Reported *and* kept. Dropping the clause would quietly widen the
        // filter — "everything except Done" becoming "everything" is a worse
        // answer than one that matches nothing and says why. It also makes the
        // round trip total: `printQuery` writes an id for a name that no longer
        // resolves, and this is what reads it back.
        resolved.push(value.text);
      }
    }
    if (resolved.length) add(key, resolved, negated);
  }

  return { filters, errors };
}

/**
 * How many questions a filter is asking, for the badge that says why a list is
 * short.
 *
 * Down here rather than inside the header that draws it, because it is a fact
 * about `Filters` and because the version that lived up there threw. `Filters`
 * is a partial: every key may be missing, and a spread that writes
 * `field: undefined` puts the key there anyway — `Object.entries` then hands a
 * reader that expected an object exactly nothing. Pressing Apply in the query
 * box did that on every filter without a custom field in it, which is nearly
 * all of them, and took the whole screen down with it. An absent value is
 * counted as what it is: nothing asked.
 *
 * A field filter is one entry holding several, and counting it as one would
 * under-report the badge.
 */
export function countFilters(filters: Filters): number {
  return Object.entries(filters).reduce((count, [key, value]) => {
    // `blocked: false` asks something. It is the one `false` in here.
    if (value === false) return count + 1;
    if (!value) return count;
    if (key === 'field') return count + Object.values(value as Record<string, string[]>).filter((one) => one?.length).length;
    // `not` counts as one however many negations it holds, as it always has.
    // Widening that is a decision about what the badge means, and this is a
    // repair.
    return count + (Array.isArray(value) ? (value.length ? 1 : 0) : 1);
  }, 0);
}

/* ------------------------------------------------------------ the printer */

/** Words the scanner reads as joins rather than as words. */
const CONNECTORS = new Set(['and', '&&', 'or', '||']);

/**
 * The search, written so that reading it back gives the same search.
 *
 * Only one thing needs saying, and it is for filters written before the text
 * was a search: `text ~ "salt and pepper"` stored those three words unquoted,
 * and printing them bare would hand `and` back to the parser as a join and lose
 * it. Quoted here, it stays the word it was. Splitting on spaces is safe
 * because the pieces were joined with single ones, and a quote inside one
 * travels with its piece — `"design` is not a connector and never will be.
 */
const printSearch = (text: string): string =>
  text.split(' ').map((piece) => (CONNECTORS.has(piece.toLowerCase()) ? quote(piece) : piece)).join(' ');

/**
 * Quotes that the scanner will take off again.
 *
 * Single quotes when the value holds a double one, because the scanner accepts
 * either as a delimiter and has no escape for the one it is delimited by. A
 * value holding both cannot be written down at all; it loses the inner single
 * quotes rather than producing something that scans as three tokens.
 */
const quote = (value: string): string => (value.includes('"') ? `'${value.replace(/'/g, '')}'` : `"${value}"`);

/** A value that needs no quotes: no space, no bracket, no operator. */
const bare = (value: string): string => (/^[\w.@-]+$/.test(value) ? value : quote(value));

/**
 * The words for a set of ids — each one chosen so that reading it back lands
 * on exactly this set again.
 *
 * A name is the readable form and the one anybody wants to see. It is only
 * safe, though, when it belongs to one row: two projects each have a cycle
 * called "Cycle 2026-10", and a reader that resolves a shared name to all of
 * them (which is what the picked `#Bug` has always meant) would turn a filter
 * on *one* of them into a filter on both. That is not a cosmetic difference —
 * the box and the menus are supposed to be two views of one thing, and the
 * board's own filter stopped being clearable the moment this widened: toggling
 * a cycle off removed the id the menu knew about and left the twin behind.
 *
 * So a shared name is printed only when the filter holds *every* row that
 * answers to it, where reading it back is exact. Otherwise the id is printed:
 * uglier, and the only form that survives.
 *
 * It also stops a set of twins printing as `in ("X", "X")`, which said the
 * same word twice and meant two different things by it.
 */
const namesFor = (
  ids: string[],
  rows: { id: string; name: string }[] | undefined,
  meId: string | undefined,
): string[] => {
  const chosen = new Set(ids);
  const covered = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    if (id === '') { out.push('none'); continue; }
    if (id === meId) { out.push('me'); continue; }
    const entry = rows?.find((row) => row.id === id);
    if (!entry) { out.push(id); continue; }
    const twins = rows!.filter((row) => fold(row.name) === fold(entry.name));
    if (twins.length === 1) { out.push(entry.name); continue; }
    if (!twins.every((row) => chosen.has(row.id))) { out.push(id); continue; }
    const name = fold(entry.name);
    if (!covered.has(name)) { covered.add(name); out.push(entry.name); }
  }
  return out;
};

/**
 * A `Filters` as text.
 *
 * The round trip is the point: what this prints must parse back to the same
 * filters, so the text box can show what the dropdowns did and a person can
 * edit either. A value whose name no longer resolves prints as its id, which
 * still parses — an id is always a valid name for itself.
 */
export function printQuery(filters: Filters, vocabulary: QueryVocabulary = {}): string {
  const clauses: string[] = [];

  const emit = (key: FilterKey, ids: string[] | undefined, negated: boolean) => {
    if (!ids?.length) return;
    const words = key === 'priority' || key === 'group'
      ? ids
      : namesFor(ids, vocabulary[LOOKUP[key]!] as { id: string; name: string }[] | undefined, vocabulary.meId);
    if (!words.length) return;
    const value = words.length === 1 ? bare(words[0]) : `(${words.map(bare).join(', ')})`;
    const operator = words.length === 1 ? (negated ? '!=' : '=') : (negated ? 'not in' : 'in');
    clauses.push(`${key} ${operator} ${value}`);
  };

  const ORDER: FilterKey[] = ['project', 'state', 'group', 'priority', 'assignee', 'reviewer', 'created_by', 'label', 'cycle', 'module'];
  for (const key of ORDER) emit(key, (filters as Record<string, unknown>)[key] as string[], false);
  for (const key of ORDER) emit(key, (filters.not as Record<string, string[]> | undefined)?.[key], true);

  if (filters.due) clauses.push(`due = ${filters.due}`);
  if (filters.blocked !== undefined) clauses.push(`blocked = ${filters.blocked ? 'yes' : 'no'}`);
  if (filters.quiet) clauses.push(`quiet > ${filters.quiet}`);
  if (filters.waiting) clauses.push(`waiting > ${filters.waiting}`);
  if (filters.subtasks) clauses.push(`subtasks = ${filters.subtasks}`);

  // Custom fields have no syntax of their own yet: a field is named by an id
  // and printing `field.7f3a… = x` would be text nobody could read or retype.
  // They are kept in the filters and simply not printed, which the interface
  // says out loud rather than pretending the query is the whole picture.

  // The search goes last, and as written. It used to be wrapped in
  // `text ~ "…"`, which was fine while the value was a plain string and is not
  // now: a second pair of quotes around `"design review"` is a different
  // search, and the scanner has no escape to spell its way out of. Bare words
  // *are* the text search — the parser has always read them that way — so
  // printing them as themselves is both shorter and the only form that
  // survives the round trip.
  if (filters.text) clauses.push(printSearch(filters.text));

  return clauses.join(' AND ');
}

/** Whether a `Filters` holds anything the printer cannot show. */
export const hasUnprintable = (filters: Filters): boolean =>
  Object.values(filters.field ?? {}).some((values) => values?.length);
