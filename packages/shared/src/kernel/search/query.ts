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
 * **An `@` is somebody**, by the names the line a new task is typed on knows:
 * `@me`, `@ada`, `@"Ada Lovelace"`. It is `assignee =` with less to type, and
 * wrong in the same way: `@alan` used to be a search for the word when only
 * the full name would have done, and "nothing here" was the answer.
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
import { peopleCalled } from '../identity/handles.ts';
import { isDoneGroup, PRIORITIES, STATE_GROUPS, type Filters, type Priority, type StateGroup } from '../registry/types.ts';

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
  exclude: 'A saved view cannot leave out what `{word}` names — only ask for it, like `{like}`',
  minus: 'To leave out words, put a minus in front of them: `{like}`',
  compare: '`{word}` does not go with `{op}` — name what you are looking for, like `{like}`',
  single: '`{word}` takes one answer, not several',
  me: '`me` needs a signed-in person, and there is not one here',
  name: 'No {word} here is called "{value}"',
  person: 'Nobody here is called "{value}" — or put it in quotes to search for the word',
  people: '"{value}" could be {list} — write the whole name',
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
  in_review: 'in_review',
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
const PROSE = new Set<FilterKey>(['created_by', 'blocked', 'in_review', 'quiet', 'waiting', 'subtasks']);

/** The questions with one answer at a time. */
const SINGLE = new Set<FilterKey>(['text', 'due', 'blocked', 'in_review', 'quiet', 'waiting', 'subtasks']);

/** What `is: open` stands for, everywhere else in the app as well: work nobody has finished or given up. */
const OPEN = STATE_GROUPS.filter((group) => !isDoneGroup(group));

/** The empty answer: nobody on it, nothing set. */
const EMPTY = new Set(['none', 'empty', 'nobody']);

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

/** Whether a filter can be asked with `<`, `>` or `~`. Read as `=`, `priority >= high` left the urgent ones out. */
const compares = (key: FilterKey, op: string): boolean =>
  !/[<>~]/.test(op) || key === 'quiet' || key === 'waiting' || (op === '~' ? key === 'text' : key === 'due');

const DAYS = /^(\d{1,4})(d|w)?$/;

/** What `is:` says of a task that is a question of its own. */
const IS: Record<string, 'blocked' | 'in_review'> = { blocked: 'blocked', review: 'in_review' };

const DUE_WORDS = new Set(['overdue', 'today', 'week', 'none']);

const fold = (value: string): string =>
  value.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();

/* ------------------------------------------------------------ the scanner */

interface Token {
  text: string;
  at: number;
  quoted: boolean;
  /** `-"design review"`: the minus belongs to the phrase, and on its own it is nothing. */
  minus?: boolean;
}

/**
 * Where a quotation ends. An apostrophe inside one is a letter of its word, so
 * `'l'équipe'` holds three of them and one word.
 */
function closing(input: string, mark: string, from: number): number {
  let end = input.indexOf(mark, from);
  while (mark === "'" && end !== -1 && /[\p{L}\p{N}]/u.test(input[end + 1] ?? '')) end = input.indexOf(mark, end + 1);
  return end === -1 ? input.length : end;
}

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

    const minus = char === '-' && /["']/.test(input[i + 1] ?? '');
    if (minus || char === '"' || char === "'") {
      const open = minus ? i + 1 : i;
      const stop = closing(input, input[open], open + 1);
      out.push({ text: input.slice(open + 1, stop), at: i, quoted: true, ...(minus ? { minus } : {}) });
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
    // `!=` ends a word too, or `state!=Done` scans as one word called `state!`
    // and falls through to a text search — which is exactly the shape somebody
    // types when they are in a hurry. A `!` on its own is a mark of its word,
    // like any other: whatever stops this loop has been taken above, so there
    // is always a word here to take. And so is an apostrophe: `l'équipe` and
    // `it's` are words, and read as an opening quote it closed the search for
    // "l'équip" to everything until the last letter was typed.
    while (end < input.length && !/[\s(),=<>~:"]/.test(input[end]) && !input.startsWith('!=', end)) end++;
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
const asSearch = (token: Token): string =>
  // A mark on its own finds nothing with or without quotes; they were there to
  // keep it from being read as an operator. See `printSearch`.
  (token.quoted && !MARK.test(token.text) ? `${token.minus ? '-' : ''}${quote(token.text)}` : token.text);

const MARK = /^(?:[(),=<>~:]|[!<>]=)$/;

/** Whether a word is somebody's name rather than one of a search. In quotes it is a word. */
const isPerson = (token: Token): boolean => !token.quoted && token.text.startsWith('@');

/** `-@ada`: the same name, and what is hers is left out. */
const isNotPerson = (token: Token): boolean => !token.quoted && token.text.startsWith('-@');

/** What a name of each kind is opened with in the box, where the clause is about that kind. */
const OPENS: Partial<Record<FilterKey, string>> = { label: '#', project: '+' };

/** Whether the token there is this word, and not somebody's quotation of it. */
const plain = (tokens: Token[], at: number, word: string): boolean =>
  !!tokens[at] && !tokens[at].quoted && fold(tokens[at].text) === word;

/** `in (` or `not in (`: a list, whatever the word before it is. */
const listAt = (tokens: Token[], at: number): boolean => (plain(tokens, at, 'in')
  ? plain(tokens, at + 1, '(')
  : plain(tokens, at, 'not') && plain(tokens, at + 1, 'in') && plain(tokens, at + 2, '('));

/**
 * What a clause starting at this token would ask: one of the filters, something
 * there is no filter for, or nothing, because it is a word of a search.
 *
 * A bare word with no operator after it is a text search, which is what
 * somebody typing into a filter box means nine times in ten. To be about
 * something there is no filter for it has to look like a clause: a word, then a
 * comparison or a list. "login in Safari" does not, and neither does "Fix:
 * login" — a title with a colon in it is a title. Only where the word before
 * the colon is a filter with one slip in it was a filter clearly meant.
 *
 * Asked by the parser and by the printer, which has to write a search down so
 * that it is not taken for one of these.
 */
function clauseAt(tokens: Token[], at: number): FilterKey | 'unknown' | undefined {
  const [start, operator] = [tokens[at], tokens[at + 1]];
  if (start.quoted || !operator || operator.quoted) return undefined;
  const word = fold(start.text);
  const compared = COMPARES.has(operator.text);
  if (Object.hasOwn(FIELDS, word)) {
    const key = FIELDS[word as keyof typeof FIELDS];
    const listed = PROSE.has(key) ? listAt(tokens, at + 1) : plain(tokens, at + 1, 'in') || plain(tokens, at + 1, 'not');
    return compared || operator.text === ':' || listed ? key : undefined;
  }
  if (!/^[a-z][\w-]*$/.test(word)) return undefined;
  return compared || listAt(tokens, at + 1) || (operator.text === ':' && nearest(word, 1)) ? 'unknown' : undefined;
}

/**
 * Whether what is typed next is a value of the clause before it: behind
 * `reviewer =`, or inside the brackets of `reviewer in (`.
 *
 * Asked by the box, which lifts a picked name out of the line as a filter of
 * its own. Lifted out of a clause it left one without a value behind, and
 * `reviewer = @ada` looked for the tasks assigned to her.
 */
export function insideClause(before: string): boolean {
  const tokens = scan(before);
  const open = tokens.findLastIndex((_, at) => plain(tokens, at, '('));
  const end = open < 0 || tokens.some((_, at) => at > open && plain(tokens, at, ')')) ? tokens.length : open;
  const asks = (at: number): boolean => at >= 0 && !!clauseAt(tokens, at);
  // `reviewer =` and `reviewer in` are two words, `reviewer not in` is three.
  return asks(end - 2) || (asks(end - 3) && plain(tokens, end - 2, 'not') && plain(tokens, end - 1, 'in'));
}

/** A row a clause can name, and the other two things some are known by. */
type Named = { id: string; name: string; key?: string | null; email?: string | null };

/**
 * Every row a word means.
 *
 * Its own id first, so that an id is always a name for itself. Then what is
 * called that: a name several rows share means *all* of them, which is the rule
 * the picked half of this language has always followed — `useFacetOptions`
 * merges two projects' "Bug" into one chip carrying both ids, because "a search
 * that silently picked one of the two would be wrong in a way nobody could
 * see", and there is no id on screen to choose with. Then a project's key and a
 * person's address.
 *
 * A project called "Web" beside a website whose key is WEB is two answers to
 * two questions, and never both at once: what is spelt exactly like that is
 * meant, and otherwise the name.
 */
function rowsCalled(rows: readonly Named[], said: string): Named[] {
  const itself = rows.filter((row) => row.id === said);
  if (itself.length) return itself;
  const want = fold(said);
  const named = rows.filter((row) => fold(row.name) === want);
  const known = rows.filter((row) => [row.key, row.email].some((one) => one && fold(String(one)) === want));
  if (!named.length || !known.length) return named.length ? named : known;
  const exactly = known.some((row) => row.key === said || row.email === said) && !named.some((row) => row.name === said);
  return exactly ? known : named;
}

export function parseQuery(input: string, vocabulary: QueryVocabulary = {}): QueryResult {
  const filters: Filters = {};
  const errors: QueryError[] = [];
  const tokens = scan(input);

  const fail = (code: QueryErrorCode, token: Token, vars: Record<string, string> = {}) =>
    errors.push({
      message: SAYS[code].replace(/\{(\w+)\}/g, (_, name: string) => vars[name] ?? ''),
      code, vars, at: token.at, length: token.text.length || 1,
    });

  const search = (...words: Token[]) => { filters.text = [filters.text, ...words.map(asSearch)].filter(Boolean).join(' '); };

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

  /** Who an `@` names. Said where it is nobody, or more than one, and kept like any other name nothing answers to. */
  const person = (token: Token, called: string): string => {
    if (fold(called) === 'me' && vocabulary.meId) return vocabulary.meId;
    const found = peopleCalled(vocabulary.people ?? [], called);
    if (!found.length) fail('person', token, { value: called });
    if (found.length > 1) fail('people', token, { value: called, list: found.map((row) => row.name).join(', ') });
    return found.length === 1 ? found[0].id : called;
  };

  let i = 0;
  const peek = (): Token | undefined => tokens[i];
  const next = (): Token => tokens[i++];
  /** `@"Ada Lovelace"` is two tokens with nothing between them, and one name. */
  const nameAt = (token: Token): Token => {
    const then = peek();
    const one = !token.quoted && /^-?[@#+]$/.test(token.text) && then?.quoted && !then.minus && then.at === token.at + token.text.length;
    return one ? { ...token, text: token.text + next().text } : token;
  };

  while (i < tokens.length) {
    const start = next();
    const word = fold(start.text);

    // Unquoted only. `"and"` is a word somebody is searching for — it reaches
    // the text search below, where the quotes now mean something, and a
    // connector check that could not tell the two apart ate it silently.
    if (!start.quoted && (word === 'and' || word === '&&')) continue;
    if (!start.quoted && (word === 'or' || word === '||')) {
      fail('or', start);
      continue;
    }

    const key = clauseAt(tokens, i - 1);
    if (!key && (isPerson(start) || isNotPerson(start))) {
      // An `@` alone is a name somebody is about to type.
      const spelt = nameAt(start).text.replace(/^-?@/, '');
      if (spelt) add('assignee', [person(start, spelt)], isNotPerson(start));
      continue;
    }
    if (!key) {
      search(start);
      continue;
    }

    let negated = false;
    let op = next().text;
    if (fold(op) === 'not') {
      negated = true;
      if (plain(tokens, i, 'in')) { next(); op = 'not in'; } else op = '!=';
    } else if (NEGATIVE.has(op)) {
      negated = true;
    }

    // The values: one word, or a bracketed list.
    const values: Token[] = [];
    // Only a search can leave out; a label called `-"Bug"` is a name nobody has.
    const take = (value: Token) => values.push(value.minus && key !== 'text' ? { ...value, text: `-${value.text}` } : value);
    if (plain(tokens, i, '(')) {
      next();
      while (i < tokens.length && !plain(tokens, i, ')')) {
        if (plain(tokens, i, ',')) next();
        else take(nameAt(next()));
      }
      if (peek()) next();
      else fail('bracket', start);
    } else if (peek()) {
      take(nameAt(next()));
    }

    // The whole clause goes, and the sentence says so. What it asked is not
    // known, so there is nothing to keep — and its words were never a search.
    if (key === 'unknown') {
      const near = MEANT[word] ?? nearest(word, 2);
      if (near) fail('unknownNear', start, { word: start.text, near });
      else fail('unknown', start, { word: start.text, list: [...new Set(Object.values(FIELDS))].join(', ') });
      continue;
    }

    if (!values.length) {
      fail('empty', start, { word: start.text, op });
      continue;
    }

    // What a view cannot hold is said, and not read as the nearest thing it
    // can: `due != none` used to answer with exactly the tasks without a date.
    if (!compares(key, op)) {
      fail('compare', start, { word: start.text, op, like: key === 'priority' ? 'priority in (urgent, high)' : `${start.text} = ${bare(values[0].text)}` });
      continue;
    }
    if (values.length > 1 && SINGLE.has(key)) {
      fail('single', start, { word: start.text });
      continue;
    }

    /* ---------------------------------------------------- the special ones */

    if (key === 'text') {
      if (negated) fail('minus', start, { like: `-${bare(values[0].text)}` });
      else search(...values);
      continue;
    }

    if (key === 'due') {
      const raw = fold(values[0].text);
      // `due < today` is what somebody types for overdue, and `due <= 7d` for
      // the coming week. The model holds four buckets rather than a date
      // comparison, so those are the four this can honestly mean.
      const named = /^(7d|1w)$/.test(raw) ? 'week' : raw;
      const bucket = op === '<' && raw === 'today' ? 'overdue'
        : (op[0] === '<' ? named === 'week' : op[0] !== '>' && DUE_WORDS.has(named)) ? named : null;
      if (negated) fail('exclude', start, { word: start.text, like: `${start.text} = overdue` });
      else if (bucket) filters.due = bucket as Filters['due'];
      else if (DUE_WORDS.has(raw)) fail('compare', start, { word: start.text, op, like: `${start.text} = ${raw}` });
      else fail('due', values[0], { value: values[0].text });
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

    // "Blocked" and "in review" are what somebody calls a task, not a group its
    // state is in, and `is: blocked` is how they ask for it.
    const called = key === 'group' && values.length === 1 ? IS[fold(values[0].text)] : undefined;
    if (key === 'blocked' || key === 'in_review' || called) {
      const raw = called ? 'yes' : fold(values[0].text);
      const yes = /^(yes|true|1)$/.test(raw);
      if (yes || /^(no|false|0)$/.test(raw)) filters[called ?? (key as 'blocked' | 'in_review')] = yes !== negated;
      else fail('yesNo', values[0], { word: start.text, value: values[0].text });
      continue;
    }

    if (key === 'subtasks') {
      const raw = fold(values[0].text);
      if (/^(open|none|done)$/.test(raw)) filters.subtasks = (raw === 'open') !== negated ? 'open' : 'none';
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
      if (days > 0 && ['>', '>=', '=', ':'].includes(op)) filters[key] = days;
      else fail('days', start, { word: start.text, days: String(days || 14) });
      continue;
    }

    if (key === 'created_by' && negated) {
      fail('exclude', start, { word: start.text, like: `${start.text} = me` });
      continue;
    }

    if (key === 'group') {
      const resolved: string[] = [];
      for (const value of values) {
        const raw = fold(value.text);
        // `is:done` and `is:open` are what people type; neither is a group name.
        const groups = raw === 'open' ? OPEN : STATE_GROUPS.filter((entry) => entry === (raw === 'done' ? 'completed' : raw));
        if (groups.length) resolved.push(...groups);
        else fail('group', value, { value: value.text, list: STATE_GROUPS.join(', ') });
      }
      if (resolved.length) add('group', resolved as StateGroup[], negated);
      continue;
    }

    /* ------------------------------------------------------ the named ones */

    const rows = (vocabulary[LOOKUP[key]!] ?? []) as Named[];
    const resolved: string[] = [];
    for (const value of values) {
      const want = fold(value.text);
      if (LOOKUP[key] === 'people' && isPerson(value) && value.text.length > 1) {
        resolved.push(person(value, value.text.slice(1)));
        continue;
      }
      const called = rowsCalled(rows, value.text);
      const found = called.length || value.quoted || value.text[0] !== OPENS[key] ? called : rowsCalled(rows, value.text.slice(1));
      // `me` and `none` are words of this language, unless somebody put them in
      // quotes and something here is called that: a label can be named "None".
      const spoken = !(value.quoted && found.length);

      if (spoken && LOOKUP[key] === 'people' && want === 'me') {
        if (vocabulary.meId) resolved.push(vocabulary.meId);
        else fail('me', value);
        continue;
      }
      // "Nobody is on it" and "nothing is set" — the empty answer, which every
      // filter of this kind needs and no name can express.
      if (spoken && EMPTY.has(want)) {
        resolved.push('');
        continue;
      }

      if (found.length) {
        resolved.push(...found.map((row) => row.id));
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
 * Two things in it would not come back. A word that joins: `text ~ "salt and
 * pepper"` once stored those three words unquoted, and `and` printed bare is
 * handed to the parser as a join and lost. And a word that is a filter: a view
 * saved with the words `Waiting : customer`, before there was a `waiting`, would
 * open as a clause that is wrong, and its list would widen to everything. The
 * first is quoted, as is a word with an `@` in front, which would be somebody;
 * and of the second what makes it a clause: the mark after the
 * word, which finds nothing either way, so the words stay as they were stored.
 */
function printSearch(text: string): string {
  const tokens = scan(text);
  const out: string[] = [];
  for (let at = 0; at < tokens.length; at++) {
    const token = tokens[at];
    if (isNotPerson(token)) out.push(`-${quote(token.text.slice(1))}`);
    else out.push(isPerson(token) || (!token.quoted && CONNECTORS.has(token.text.toLowerCase())) ? quote(token.text) : asSearch(token));
    if (clauseAt(tokens, at)) out.push(quote(tokens[++at].text));
  }
  return out.join(' ');
}

/**
 * Quotes that the scanner will take off again.
 *
 * Single quotes when the value holds a double one, because the scanner accepts
 * either as a delimiter and has no escape for the one it is delimited by. A
 * value holding both cannot be written down at all; it loses the inner single
 * quotes rather than producing something that scans as three tokens.
 */
const quote = (value: string): string => (value.includes('"') ? `'${unquoted(value)}'` : `"${value}"`);

/** What is left of a value once it has been written down and read again. */
const unquoted = (value: string): string => (value.includes('"') ? value.replace(/'/g, '') : value);

/** A value that needs no quotes: no space, no bracket, no operator. */
const bare = (value: string): string => (/^[\w.@-]+$/.test(value) ? value : quote(value));

/** A name, in quotes also where it is a word that means something here. */
const nameAs = (name: string): string => (EMPTY.has(fold(name)) || fold(name) === 'me' ? quote(name) : bare(name));

/**
 * The words for a set of ids — each one chosen so that reading it back lands
 * on exactly this set again.
 *
 * A name is the readable form and the one anybody wants to see. It is only
 * safe, though, while everything it means is in the filter: two projects each
 * have a cycle called "Cycle 2026-10", and a reader that resolves a shared name
 * to all of them (which is what the picked `#Bug` has always meant) would turn
 * a filter on *one* of them into a filter on both. That is not a cosmetic
 * difference — the box and the menus are supposed to be two views of one thing,
 * and the board's own filter stopped being clearable the moment this widened:
 * toggling a cycle off removed the id the menu knew about and left the twin
 * behind.
 *
 * So each name is asked what it would be read as, by the function that reads
 * it. Where that is more than the filter holds, the project's key or the
 * person's address is tried, and then the id: uglier, and the only form that
 * survives.
 *
 * It also stops a set of twins printing as `in ("X", "X")`, which said the
 * same word twice and meant two different things by it.
 */
const namesFor = (ids: string[], rows: readonly Named[], meId: string | undefined): string[] => {
  const chosen = new Set(ids);
  const covered = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    if (covered.has(id)) continue;
    if (id === '') { out.push('none'); continue; }
    if (id === meId) { out.push('me'); continue; }
    const row = rows.find((one) => one.id === id);
    const said = [row?.name, row?.key, row?.email].find((name) => {
      const means = name ? rowsCalled(rows, unquoted(String(name))) : [];
      return means.some((one) => one.id === id) && means.every((one) => chosen.has(one.id));
    });
    if (!said) { out.push(bare(id)); continue; }
    for (const one of rowsCalled(rows, unquoted(said))) covered.add(one.id);
    out.push(nameAs(said));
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
    const words = key === 'group' && ids.length === OPEN.length && OPEN.every((group) => ids.includes(group)) ? ['open']
      : key === 'priority' || key === 'group' ? ids
        : namesFor(ids, (vocabulary[LOOKUP[key]!] ?? []) as Named[], vocabulary.meId);
    if (!words.length) return;
    const value = words.length === 1 ? words[0] : `(${words.join(', ')})`;
    const operator = words.length === 1 ? (negated ? '!=' : '=') : (negated ? 'not in' : 'in');
    clauses.push(`${key} ${operator} ${value}`);
  };

  const ORDER: FilterKey[] = ['project', 'state', 'group', 'priority', 'assignee', 'reviewer', 'created_by', 'label', 'cycle', 'module'];
  for (const key of ORDER) emit(key, (filters as Record<string, unknown>)[key] as string[], false);
  for (const key of ORDER) emit(key, (filters.not as Record<string, string[]> | undefined)?.[key], true);

  if (filters.due) clauses.push(`due = ${filters.due}`);
  if (filters.blocked !== undefined) clauses.push(`blocked = ${filters.blocked ? 'yes' : 'no'}`);
  if (filters.in_review !== undefined) clauses.push(`in_review = ${filters.in_review ? 'yes' : 'no'}`);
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
