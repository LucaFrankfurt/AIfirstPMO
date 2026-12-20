/**
 * The checks, checked.
 *
 * `modules.mjs`, `figures.mjs` and `openapi.mjs` are the only things standing
 * between this repository's architecture, its description of itself and the API
 * document clients are generated from. Nothing stood behind *them*: every rule
 * here was proved once, by breaking the tree by hand and watching the check
 * complain, and then the proof was thrown away. A regression in any of the
 * three — a regex that stops matching, a walk that returns nothing — would
 * leave every check passing and every table quietly wrong, which is precisely
 * the failure they exist to prevent.
 *
 * So each proof is a case here. A case copies the tree, breaks one thing in
 * the copy, runs the checker against the copy, and asserts it says so. The
 * copies are separate directories, so the cases cannot interfere and the real
 * tree is never touched — `--fix` inside a case rewrites the copy's documents.
 *
 * Two of the cases break the *script* rather than the tree, which is the point
 * of the file: sabotage the capability walk or the port scan and the generated
 * tables stop matching what they describe, so the check fails rather than
 * agreeing with itself.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const made = [];
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/**
 * A copy of everything the two checkers read, and nothing they do not.
 *
 * `data` is a running instance's database and `dist` is skipped by the walker
 * anyway: leaving them out is most of the bytes, and the cases run a few dozen
 * times. `test` is copied — `openapi.mjs` does not read it, but leaving a
 * directory out of a tree that claims to be a copy is how the last three
 * omissions were found, one failure at a time.
 */
const SKIP = /[/\\](node_modules|dist|data|public)([/\\]|$)/;
const SITES_SKIP = /[/\\](node_modules|dist|out|assets)([/\\]|$)/;

function tree() {
  const dir = mkdtempSync(join(tmpdir(), 'kolibri-checks-'));
  made.push(dir);
  // Every top-level document rather than a list of them: `figures.mjs` grew a
  // claim against `CLAUDE.md` and the named list did not, so ten cases failed
  // on a missing file instead of on what they were testing.
  const top = readdirSync(ROOT).filter((name) => name.endsWith('.md'));
  // `package.json` is in the list because `openapi.mjs` reads the version out of
  // it: a copy without it failed on ENOENT rather than on the break under test.
  for (const entry of ['scripts', 'docs', 'package.json', ...top]) {
    cpSync(join(ROOT, entry), join(dir, entry), { recursive: true });
  }
  cpSync(join(ROOT, 'packages'), join(dir, 'packages'), { recursive: true, filter: (src) => !SKIP.test(src) });
  // `sites` is here for one file: `figures.mjs` grew a claim against
  // `sites/video/src/product.ts`, which is where the MCP tool count reaches a
  // marketing slide. Its own filter rather than `SKIP`, because the three sites
  // together are 540 MB of rendered video, screen captures and dependencies on
  // top of 1.9 MB of source, and these cases build the tree a few dozen times.
  cpSync(join(ROOT, 'sites'), join(dir, 'sites'), { recursive: true, filter: (src) => !SITES_SKIP.test(src) });
  // Linked rather than copied: `openapi.mjs` reads the tree with the TypeScript
  // compiler, so a copy that cannot resolve `typescript` fails on the import
  // instead of on the thing the case is about. A link costs nothing and lets
  // the copied scripts resolve exactly what the real ones do.
  symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'), 'dir');

  const read = (file) => readFileSync(join(dir, file), 'utf8');
  const write = (file, text) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  };
  return {
    dir,
    read,
    write,
    /** Replace `from` with `to`, and fail loudly if the text has moved. */
    edit(file, from, to) {
      const text = read(file);
      assert.ok(text.includes(from), `${file} no longer contains:\n${from}`);
      write(file, text.replace(from, to));
    },
    /**
     * Put a different number inside a claim, without naming what it says today.
     *
     * A case that spells out "There are **18** capabilities" is itself a figure
     * in prose, and it rots exactly the way `figures.mjs` exists to stop prose
     * rotting: the eighteenth capability made five of these cases fail on the
     * literal rather than on the rule they were written for. So the words
     * around the number are the fixture and the number is *found* — the case
     * proves that a wrong figure is reported, which is a fact about the checker
     * rather than about this month's module count.
     *
     * `pattern` must capture the figure and nothing else; `wrong` is handed
     * what is there and returns something that is not.
     */
    restate(file, pattern, wrong) {
      const text = read(file);
      const found = text.match(pattern);
      assert.ok(found, `${file} no longer contains anything matching ${pattern}`);
      const [whole, was] = found;
      const now = wrong(was);
      assert.notEqual(now, was, `${pattern} was already ${was}`);
      write(file, text.replace(whole, whole.replace(was, now)));
      return { was, now };
    },
    prepend(file, text) {
      write(file, text + read(file));
    },
    /** The checker, against this copy. A non-zero exit is an answer, not a throw. */
    async run(script, ...args) {
      try {
        const { stdout, stderr } = await run('node', [join(dir, 'scripts', script), ...args], { cwd: dir });
        return { code: 0, out: `${stdout}${stderr}` };
      } catch (failed) {
        return { code: failed.code ?? 1, out: `${failed.stdout ?? ''}${failed.stderr ?? ''}` };
      }
    },
  };
}

/*
 * A figure that is not the one in the document, written the way that one was.
 *
 * `figures.mjs` reads a claim spelled or in digits, spaced over a thousand or
 * not, and writes the correction back in the same form. A case that broke a
 * spelled figure with digits would therefore be testing the wrong half of it.
 */
const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine',
  'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen',
  'nineteen', 'twenty'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
/** `figures.mjs` spells to ninety-nine, hyphenated; so does every case that writes one. */
const spell = (n) => (n < WORDS.length ? WORDS[n] : TENS[Math.floor(n / 10)] + (n % 10 ? `-${WORDS[n % 10]}` : ''));
const spaced = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const otherNumeral = (was) => {
  const next = Number(was.replace(/\s/g, '')) + 1;
  return /\s/.test(was) ? spaced(next) : String(next);
};
const otherWord = (was) => {
  let at = 0;
  while (at < 99 && spell(at) !== was.toLowerCase()) at += 1;
  const next = spell((at + 1) % 99);
  return was[0] === was[0].toUpperCase() ? next[0].toUpperCase() + next.slice(1) : next;
};

const STRAY = 'packages/server/src/stray.ts';
const S3 = 'packages/server/src/adapters/s3/backend.ts';

/*
 * One break each, and what the checker has to say about it. Every one of these
 * was run by hand when the rule it exercises was written; this is that same
 * run, kept.
 */
const BREAKS = [
  {
    what: 'a source file that belongs to no module',
    script: 'modules.mjs',
    break: (t) => t.write(STRAY, 'export const stray = 1;\n'),
    says: /unplaced: server\/src\/stray\.ts/,
  },
  {
    // The build that failed on a Mac: `./PageTree` found `pagetree.ts`.
    what: 'a component and a helper whose names differ only in case',
    script: 'modules.mjs',
    break: (t) => t.write('packages/web/src/modules/pages/pagetree.ts', 'export const shadow = 1;\n'),
    says: /shadowed: packages\/web\/src\/modules\/pages\/PageTree\.tsx and packages\/web\/src\/modules\/pages\/pagetree\.ts/,
  },
  {
    what: 'a module directory nothing describes',
    script: 'modules.mjs',
    break: (t) => t.write('packages/server/src/modules/telepathy/telepathy.ts', 'export const soon = 1;\n'),
    says: /undescribed: the telepathy directory exists but ABOUT says nothing about it/,
  },
  {
    what: 'a description for a module that is not there',
    script: 'modules.mjs',
    break: (t) => t.edit('scripts/modules.mjs', "const ABOUT = {\n", "const ABOUT = {\n  'telepathy': ['Reading the room.'],\n"),
    says: /stale description: ABOUT still describes telepathy/,
  },
  {
    what: 'shared reaching into server',
    script: 'modules.mjs',
    break: (t) => t.prepend('packages/shared/src/index.ts',
      "import { env as __probe } from '../../server/src/kernel/platform/env.ts';\nvoid __probe;\n"),
    says: /package boundary: shared\/src\/index\.ts -> server\/src\/kernel\/platform\/env\.ts/,
  },
  {
    what: 'something other than the shell importing a routes file',
    script: 'modules.mjs',
    break: (t) => t.prepend('packages/server/src/kernel/platform/http.ts',
      "import { registerAuthRoutes as __probe } from '../identity/routes/auth.ts';\nvoid __probe;\n"),
    says: /layering: server\/src\/kernel\/platform\/http\.ts -> server\/src\/kernel\/identity\/routes\/auth\.ts/,
  },
  {
    what: 'two files that can reach each other',
    script: 'modules.mjs',
    break: (t) => {
      t.prepend('packages/server/src/kernel/platform/ids.ts', "import { csp as __a } from './csp.ts';\nvoid __a;\n");
      t.prepend('packages/server/src/kernel/platform/csp.ts', "import { newId as __b } from './ids.ts';\nvoid __b;\n");
    },
    says: /import knot: server\/src\/kernel\/platform\/csp\.ts \+ server\/src\/kernel\/platform\/ids\.ts/,
  },
  {
    what: 'the kernel reaching for an adapter',
    script: 'modules.mjs',
    break: (t) => t.prepend('packages/server/src/kernel/platform/settings.ts',
      "import { headerSafe as __probe } from '../../adapters/mail/headers.ts';\nvoid __probe;\n"),
    says: /ring points outward: server\/src\/kernel\/platform\/settings\.ts -> server\/src\/adapters\/mail\/headers\.ts/,
  },
  {
    what: 'two capabilities that lean on each other',
    script: 'modules.mjs',
    break: (t) => t.prepend('packages/web/src/modules/planning/gantt.tsx',
      "import { HORIZON_DAYS as __probe } from '../work/overview';\nvoid __probe;\n"),
    says: /module cycle: capability\/planning <-> capability\/work/,
  },
  {
    what: 'a cycle between two kernel modules, which rule 6 used not to look for',
    script: 'modules.mjs',
    break: (t) => t.prepend('packages/server/src/kernel/i18n/i18n.ts',
      "import { registerBackend as __probe } from '../files/storage.ts';\nvoid __probe;\n"),
    /*
     * Both named, not named adjacently.
     *
     * This used to read `kernel/files <-> kernel/i18n`, which was true when
     * `files` was server-only and had two edges. A module is the ring and the
     * name across every package, so the client's own upload code joined it —
     * and the client reaches for `i18n`, `sync`, `identity` and the design
     * system, which closes a loop through six modules rather than two. The
     * finding is the same finding; the path through it is longer.
     *
     * So the assertion is the property: a cycle is reported, and the two
     * modules the break wired together are in it. Pinning the path meant
     * pinning how many other kernel modules `files` happens to touch, which is
     * not what this case is about.
     */
    says: /module cycle: (?=[^\n]*kernel\/files)(?=[^\n]*kernel\/i18n)/,
  },
  {
    what: 'a port nothing fills any more',
    script: 'modules.mjs',
    break: (t) => {
      t.edit(S3, "import { registerBackend, type Backend } from '../../kernel/files/storage.ts';",
        "import { type Backend } from '../../kernel/files/storage.ts';");
      t.edit(S3, "export const installS3Storage = (): void => registerBackend('s3', backend);",
        'export const installS3Storage = (): void => undefined;');
    },
    says: /port nobody fills: kernel\/files offers `registerBackend`/,
  },
  {
    what: 'a port filled from its own ring, where a direct import would have been legal',
    script: 'modules.mjs',
    break: (t) => t.prepend('packages/server/src/kernel/identity/auth.ts',
      "import { registerBackend as __probe } from '../files/storage.ts';\nvoid __probe;\n"),
    says: /port filled from the wrong side: kernel\/files's `registerBackend` is filled by kernel\/identity/,
  },
  {
    what: 'a @port tag on something that is not an exported function',
    script: 'modules.mjs',
    break: (t) => t.edit('packages/server/src/kernel/files/storage.ts',
      "const backends = new Map<StorageKind, Backend>([['disk', disk]]);",
      "/** @port a place to put bytes, on the wrong thing */\nconst backends = new Map<StorageKind, Backend>([['disk', disk]]);"),
    says: /storage\.ts: 2 `@port` tags, 1 of them on an exported function/,
  },
  {
    what: 'a hand-edited cell in the document’s generated tables',
    script: 'modules.mjs',
    break: (t) => t.edit('docs/modules.md', '| `infrastructure` | — | — |', '| `infrastructure` | `work` | — |'),
    says: /docs\/modules\.md: the module tables are out of date/,
  },
  {
    what: 'a hand-edited cell in the page’s generated blocks',
    script: 'modules.mjs',
    break: (t) => t.edit('docs/module-map.html', '<span class="k">source files</span>',
      '<span class="k">source documents</span>'),
    says: /docs\/module-map\.html: the generated blocks are out of date/,
  },
  {
    what: 'a marker deleted from the page',
    script: 'modules.mjs',
    break: (t) => t.edit('docs/module-map.html', '<!-- generated: legend -->', ''),
    says: /docs\/module-map\.html: no `<!-- generated: legend -->` marker/,
  },
  {
    what: 'the capability walk sabotaged, so the tables describe nothing',
    script: 'modules.mjs',
    break: (t) => t.edit('scripts/modules.mjs', 'function moduleUses(ring) {',
      'function moduleUses(ring) {\n  if (ring === "capability") return new Map();'),
    says: /the module tables are out of date/,
  },
  {
    what: 'the port scan sabotaged, so the ports table empties',
    script: 'modules.mjs',
    break: (t) => t.edit('scripts/modules.mjs', 'function ports() {\n  const found = [];',
      'function ports() {\n  const found = [];\n  if (sources.length) return found;'),
    says: /the module tables are out of date/,
  },
  {
    what: 'a figure that no longer matches what it counts',
    script: 'figures.mjs',
    break: (t) => t.restate('docs/modules.md', /There are \*\*(\d+)\*\* capabilities/, otherNumeral),
    says: ({ was, now }) => new RegExp(`STALE +docs/modules\\.md: capabilities — says ${now}, is ${was}`),
  },
  {
    what: 'a spelled figure at the start of a sentence',
    script: 'figures.mjs',
    break: (t) => t.restate('docs/modules.md', /([A-Z][a-z]+(?:-[a-z]+)?) imports across/, otherWord),
    says: ({ was, now }) =>
      new RegExp(`imports from one capability to another — says ${now}, is ${was}`),
  },
  {
    what: 'a figure written with the thousands separator',
    script: 'figures.mjs',
    break: (t) => t.restate('docs/modules.md', /Of the \*\*(\d{1,3}(?: \d{3})+)\*\* ways/, otherNumeral),
    says: ({ was, now }) => new RegExp(`says ${now}, is ${was}`),
  },
  {
    what: 'a "remaining" note whose count has quietly grown',
    script: 'figures.mjs',
    break: (t) => {
      const said = Number(t.read('docs/modules.md').match(/\*\*(\d+)\*\* `if \(entity === …\)` branches are left/)[1]);
      t.edit('packages/server/src/adapters/webhooks/effects.ts',
        "  if (entity === 'budget') {",
        "  if (entity === 'label') { void 0; }\n  if (entity === 'budget') {");
      return { was: said, now: said + 1 };
    },
    says: ({ was, now }) => new RegExp(`branches left in the three effects — says ${was}, is ${now}`),
  },
  {
    what: 'a "remaining" note about files, when a file joins them',
    script: 'figures.mjs',
    break: (t) => {
      const said = Number(t.read('docs/modules.md').match(/The \*\*(\d+)\*\* files sit under the adapter/)[1]);
      t.write('packages/server/src/adapters/mcp/tools/telepathy.ts', 'export const TOOLS = [];\n');
      return { was: said, now: said + 1 };
    },
    says: ({ was, now }) =>
      new RegExp(`MCP tool files still under the adapter — says ${was}, is ${now}`),
  },
  {
    what: 'a figure that reached a rendered slide and was left behind',
    script: 'figures.mjs',
    break: (t) => t.restate('sites/video/src/product.ts', /count: (\d+), prompts/, otherNumeral),
    says: ({ was, now }) =>
      new RegExp(`STALE +sites/video/src/product\\.ts: MCP tools — says ${now}, is ${was}`),
  },
  {
    what: 'a bolded number that is neither claimed nor recorded',
    script: 'figures.mjs',
    break: (t) => t.edit('docs/modules.md', '## The rules, and who enforces them',
      'The tree has **4711** corners.\n\n## The rules, and who enforces them'),
    says: /UNMARKED docs\/modules\.md:\d+: \*\*4711\*\* is neither checked nor recorded as history/,
  },
  {
    what: 'a route added and the API document not regenerated',
    script: 'openapi.mjs',
    break: (t) => t.edit('packages/server/src/kernel/search/routes/search.ts',
      'export function registerSearchRoutes(router: Router): void {',
      "export function registerSearchRoutes(router: Router): void {\n  router.get('/api/telepathy', () => ({ read: 'your mind' }));"),
    says: /docs\/openapi\.json no longer matches the tree/,
  },
  {
    what: 'a field added to an entity and the API document not regenerated',
    script: 'openapi.mjs',
    break: (t) => t.edit('packages/shared/src/kernel/registry/types.ts',
      'export interface Mailbox extends Base {', 'export interface Mailbox extends Base {\n  hunch: string;'),
    says: /docs\/openapi\.json no longer matches the tree/,
  },
  {
    what: 'a fractional index compared as a word',
    script: 'ordering.mjs',
    break: (t) => t.edit('packages/web/src/modules/secrets/environments.tsx',
      '.sort(byEnvironmentOrder),',
      ".sort((a, b) => (a.sort_order ?? '').localeCompare(b.sort_order ?? '')),"),
    says: /compare a fractional index with localeCompare/,
  },
  {
    what: 'the same mistake hidden behind a name the allowlist does not know',
    script: 'ordering.mjs',
    // The allowlist is names, not shapes, so a comparator of one's own has to
    // be caught on the expression rather than waved through on the identifier.
    break: (t) => t.edit('packages/web/src/modules/secrets/environments.tsx',
      '.sort(byEnvironmentOrder),',
      ".sort((a, b) => myOwnOrder(a.sort_order ?? '').localeCompare(b.sort_order ?? '')),"),
    says: /compare a fractional index with localeCompare/,
  },
  {
    what: 'a column added to an existing table with no upgrade entry',
    script: 'schema.mjs',
    break: (t) => t.edit('packages/server/src/kernel/platform/db/schema.sql',
      '  archived_at  INTEGER,', '  archived_at  INTEGER,\n  forgotten_id TEXT,'),
    says: /notifications\.forgotten_id/,
  },
  {
    what: 'the same column, and `--fix` cannot record its way out of it',
    script: 'schema.mjs',
    /*
     * The property the whole design rests on. A whole-file copy of the schema
     * would silence any finding by taking a new photograph of the crime scene;
     * `--fix` only ever records a table it has *never seen*, so a column
     * arriving on a table already in the file — which is exactly what is being
     * looked for — cannot be recorded away.
     */
    break: async (t) => {
      t.edit('packages/server/src/kernel/platform/db/schema.sql',
        '  archived_at  INTEGER,', '  archived_at  INTEGER,\n  forgotten_id TEXT,');
      const fixed = await t.run('schema.mjs', '--fix');
      assert.equal(fixed.code, 1, `--fix silenced it:\n${fixed.out}`);
    },
    says: /notifications\.forgotten_id/,
  },
  {
    /*
     * `ALTER TABLE` adds a column and does nothing else, so an existing
     * column's type edited in `schema.sql` reaches new instances and no other
     * — for good, with the two halves of the estate quietly disagreeing. The
     * name check could not see this: the column is on both sides.
     */
    what: 'an existing column whose type changed, which no upgrade entry can carry',
    script: 'schema.mjs',
    break: (t) => t.edit('packages/server/src/kernel/platform/db/schema.sql',
      '  bio           TEXT,', '  bio           INTEGER,'),
    says: /users\.bio[\s\S]*it needs a table rewrite/,
  },
  {
    /*
     * The one change to an existing column there *is* a migration for: a
     * `NOT NULL` dropped by rebuilding the table, in the list `db/index.ts`
     * keeps for it. The check replays that list, so a relaxation declared in
     * `schema.sql` and missing from it is still a column that means one thing
     * on a new instance and another on every upgraded one (KOL-15).
     */
    what: 'a NOT NULL dropped in the schema but not in the list of rebuilt tables',
    script: 'schema.mjs',
    break: (t) => t.edit('packages/server/src/kernel/platform/db/index.ts',
      "  ['custom_fields', 'project_id'],\n", ''),
    says: /custom_fields\.project_id[\s\S]*relaxes by rebuilding the table/,
  },
  {
    /*
     * The cheap half of the same fault, and the one with a real remedy: the
     * list is what an upgrade applies, so a definition there that is weaker
     * than the declaration in `schema.sql` is a column that exists on both
     * kinds of database and means something different on each.
     */
    what: 'an upgrade entry whose definition disagrees with the schema',
    script: 'schema.mjs',
    break: (t) => t.edit('packages/server/src/kernel/platform/db/index.ts',
      "['notifications', 'telegram_attempts', 'INTEGER NOT NULL DEFAULT 0'],",
      "['notifications', 'telegram_attempts', 'INTEGER'],"),
    says: /telegram_attempts[\s\S]*make its definition match/,
  },
  {
    /*
     * A constraint is not a column: `ALTER TABLE` cannot add one at all. The
     * remedy is the separate `CREATE UNIQUE INDEX IF NOT EXISTS`, which does
     * reach a database that already exists — which is why the indexes in
     * `schema.sql` are not a problem and an inline `UNIQUE` is.
     */
    what: 'a UNIQUE declared inline on a table that already exists',
    script: 'schema.mjs',
    break: (t) => t.edit('packages/server/src/kernel/platform/db/schema.sql',
      '  bio           TEXT,', '  bio           TEXT UNIQUE,'),
    says: /users UNIQUE \(bio\)[\s\S]*CREATE UNIQUE INDEX IF NOT EXISTS/,
  },
  {
    /*
     * No pragma reports a CHECK, so it is read off the statement text — with
     * literals blanked and parentheses counted, because a CHECK body is an
     * expression that nests. This case is here for the extraction as much as
     * for the rule.
     */
    what: 'a CHECK added to a table that already exists',
    script: 'schema.mjs',
    break: (t) => t.edit('packages/server/src/kernel/platform/db/schema.sql',
      '  bio           TEXT,', '  bio           TEXT CHECK (length(bio) < (5 + 5)),'),
    says: /users CHECK \(length\(bio\) < \(5 \+ 5\)\)[\s\S]*needs a table rewrite/,
  },
  {
    what: 'a route whose path is built rather than written, which cannot be documented',
    script: 'openapi.mjs',
    break: (t) => t.edit('packages/server/src/kernel/search/routes/search.ts',
      'export function registerSearchRoutes(router: Router): void {',
      "export function registerSearchRoutes(router: Router): void {\n  const where = '/api/guess';\n  router.get(where, () => ({}));"),
    says: /router\.get\(\) with a path this cannot read: where/,
  },
  {
    what: 'two routes that would generate the same client method name',
    script: 'openapi.mjs',
    break: (t) => t.edit('packages/server/src/kernel/search/routes/search.ts',
      'export function registerSearchRoutes(router: Router): void {',
      // An *interior* parameter is dropped from the name, so these two are
      // `getSearchNear` twice. Two trailing parameters would not collide — the
      // first version of this case used those and proved nothing.
      "export function registerSearchRoutes(router: Router): void {\n  router.get('/api/search/:q/near', () => ({}));\n  router.get('/api/search/near', () => ({}));"),
    says: /two routes want the operationId getSearchNear/,
  },
  {
    what: 'a font size written as a number rather than a step',
    script: 'tokens.mjs',
    break: (t) => t.edit('packages/web/src/kernel/design-system/ui/section.tsx',
      "'mb-2 text-title font-semibold'", "'mb-2 sm:text-[14px] font-semibold'"),
    says: /kernel\/design-system\/ui\/section\.tsx:\d+\n\s+sm:text-\[14px\]\s+→\s+a step: text-caption 11\.5px/,
  },
  {
    // The workaround the broken `rounded` taught: eighty-one of these.
    what: 'a radius spelled out instead of named',
    script: 'tokens.mjs',
    break: (t) => t.edit('packages/web/src/kernel/design-system/ui/dialog.tsx',
      'rounded-t-xl', 'rounded-t-[var(--radius-xl)]'),
    says: /ui\/dialog\.tsx:\d+\n\s+rounded-t-\[var\(--radius-xl\)\]\s+→\s+[\w-]+(, [\w-]+)* or rounded-full/,
  },
  {
    what: "one of Tailwind's own steps, which the theme removed",
    script: 'tokens.mjs',
    break: (t) => t.edit('packages/web/src/kernel/design-system/ui/button.tsx',
      "lg: 'h-11 rounded-full px-5 text-body',", "lg: 'h-11 rounded-md px-5 text-sm',"),
    says: /ui\/button\.tsx:\d+\n\s+text-sm\s+→[\s\S]*ui\/button\.tsx:\d+\n\s+rounded-md\s+→/,
  },
  {
    what: 'a size in a style object, which is the same thing with other punctuation',
    script: 'tokens.mjs',
    break: (t) => t.edit('packages/web/src/App.tsx',
      'alt="" className="rounded" />', 'alt="" style={{ borderRadius: 12 }} />'),
    says: /App\.tsx:\d+\n\s+borderRadius: 12/,
  },
  {
    // The one that would pass every other check: the class exists, the CSS is
    // generated, and `cn` deletes it from every element that also has a colour.
    what: 'a type step the stylesheet declares and cn() was never told about',
    script: 'tokens.mjs',
    break: (t) => t.edit('packages/web/src/styles/app.css',
      '  --text-display: 26px;', '  --text-display: 26px;\n  --text-micro: 10px;'),
    says: /text-micro is declared in app\.css and missing from TYPE_STEPS in cn\.ts/,
  },
  {
    // Pinned dark and the OS's dark are two copies; change one and the app
    // looks different depending on which way somebody arrived at dark.
    what: 'a dark colour changed in one of the two dark blocks only',
    script: 'tokens.mjs',
    break: (t) => {
      const css = t.read('packages/web/src/styles/app.css');
      const pinned = css.indexOf(":root[data-theme='dark'] {");
      const at = css.indexOf('--fg-muted:', pinned);
      const end = css.indexOf(';', at);
      t.write('packages/web/src/styles/app.css', `${css.slice(0, at)}--fg-muted: #777777${css.slice(end)}`);
    },
    says: /--fg-muted is oklch\(.+?\)\) when the OS asks for dark and #777777 when dark is pinned/,
  },
  {
    // The half that was missing: the stylesheet's own rules had 26 sizes.
    what: 'a font size in the stylesheet written as a number',
    script: 'tokens.mjs',
    break: (t) => t.edit('packages/web/src/styles/app.css',
      '.selection-bar .count { font-size: var(--text-label);', '.selection-bar .count { font-size: 12px;'),
    says: /styles\/app\.css:\d+\n\s+\.selection-bar \.count \{ font-size: 12px \}\s+→\s+a step: var\(--text-caption\)/,
  },
  {
    what: 'a corner in the stylesheet between two steps',
    script: 'tokens.mjs',
    break: (t) => t.edit('packages/web/src/styles/app.css',
      '.diff { border: 1px solid var(--line); border-radius: var(--radius-sm);', '.diff { border: 1px solid var(--line); border-radius: 6px;'),
    says: /\.diff \{ border-radius: 6px \}\s+→\s+var\(--radius-xs\)/,
  },
  {
    // A ring is geometry and passes; this has a blur, so it lifts.
    what: 'an elevation in the stylesheet that is not one of the two shadows',
    script: 'tokens.mjs',
    break: (t) => t.edit('packages/web/src/styles/app.css',
      '.planner-bar.dragging { cursor: grabbing; box-shadow: var(--shadow);',
      '.planner-bar.dragging { cursor: grabbing; box-shadow: 0 0 0 2px var(--bg), 0 10px 30px rgb(0 0 0 / 14%);'),
    says: /\.planner-bar\.dragging \{ box-shadow: 0 0 0 2px var\(--bg\), 0 10px 30px rgb\(0 0 0 \/ 14%\) \}\s+→\s+var\(--shadow\)/,
  },
  {
    what: 'a stylesheet exception kept after what it excused has gone',
    script: 'tokens.mjs',
    break: (t) => t.edit('scripts/tokens.mjs', 'const CSS_EXCEPTIONS = [',
      "const CSS_EXCEPTIONS = [\n  { selectors: ['.nothing-here'], why: 'a case in checks.test.mjs' },"),
    says: /the stylesheet exception for \.nothing-here excuses nothing any more/,
  },
  {
    what: 'an exception kept after the value it excused has gone',
    script: 'tokens.mjs',
    break: (t) => t.edit('scripts/tokens.mjs', 'const EXCEPTIONS = [];',
      "const EXCEPTIONS = [{ file: 'App.tsx', token: 'text-[9px]', why: 'a case in checks.test.mjs' }];"),
    says: /the exception for text-\[9px\] in App\.tsx matches nothing any more/,
  },
];

describe('the checks catch what they were written to catch', { concurrency: 8 }, () => {
  for (const broken of BREAKS) {
    it(broken.what, async () => {
      const t = tree();
      // What the break did, for a case whose message quotes the figure it
      // found rather than one typed here. See `restate`. Awaited, because a
      // case may have to run the script once itself before the run under test —
      // see the one that tries to record its way out of a finding.
      const found = await broken.break(t);
      const { code, out } = await t.run(broken.script);
      assert.match(out, typeof broken.says === 'function' ? broken.says(found) : broken.says);
      assert.equal(code, 1, `${broken.script} reported it and then exited 0:\n${out}`);
    });
  }
});

describe('and pass on a tree with nothing wrong with it', { concurrency: 2 }, () => {
  it('modules.mjs', async () => {
    const { code, out } = await tree().run('modules.mjs');
    assert.equal(code, 0, out);
    assert.match(out, /rules hold \(0 layering, 0 knot and 0 ring exceptions, all named\)/);
  });

  it('figures.mjs', async () => {
    const { code, out } = await tree().run('figures.mjs');
    assert.equal(code, 0, out);
    assert.match(out, /figures across \d+ files, all matching what they count/);
  });

  it('ordering.mjs', async () => {
    const { code, out } = await tree().run('ordering.mjs');
    assert.equal(code, 0, out);
    assert.match(out, /no fractional index is compared as a word/);
  });

  it('schema.mjs', async () => {
    const { code, out } = await tree().run('schema.mjs');
    assert.equal(code, 0, out);
    assert.match(out, /every column reaches a database that already exists/);
  });

  it('tokens.mjs', async () => {
    const { code, out } = await tree().run('tokens.mjs');
    assert.equal(code, 0, out);
    assert.match(out, /every size, radius and shadow is a step, in the source and in app\.css \(\d+ type steps, \d+ radii, \d+ shadows; 0 exceptions in the source and \d+ in the stylesheet, all named\), and both dark blocks set the same \d+ values/);
  });
});

describe('--fix writes back what was there, in the form it was in', { concurrency: 4 }, () => {
  const restores = [
    ['a plain numeral', /There are \*\*(\d+)\*\* capabilities/, otherNumeral],
    ['a spelled figure that starts a sentence', /([A-Z][a-z]+(?:-[a-z]+)?) imports across/, otherWord],
    ['a figure with a thousands separator', /Of the \*\*(\d{1,3}(?: \d{3})+)\*\* ways/, otherNumeral],
    ['a figure written as a word mid-sentence', /imports across ([a-z]+(?:-[a-z]+)?) module pairs/, otherWord],
  ];
  for (const [what, pattern, wrong] of restores) {
    it(what, async () => {
      const t = tree();
      const before = t.read('docs/modules.md');
      t.restate('docs/modules.md', pattern, wrong);
      assert.equal((await t.run('figures.mjs')).code, 1, 'the wrong figure was not reported');
      await t.run('figures.mjs', '--fix');
      assert.equal(t.read('docs/modules.md'), before, 'the document did not come back byte for byte');
    });
  }

  // The module map spells the "remaining" note's figure, and past twenty a
  // spelled figure is hyphenated. Read with `(\w+)`, "Twenty-one" matched
  // nothing: the claim went MISSING the day the twenty-first branch landed,
  // with the word `--fix` had just written in it. Ninety-nine, so the case
  // writes a hyphen whatever the count is today.
  it('a hyphenated word in the module map', async () => {
    const t = tree();
    const before = t.read('docs/module-map.html');
    t.restate('docs/module-map.html', /<strong>([A-Za-z]+(?:-[a-z]+)?)<\/strong> branches, in/, () => 'Ninety-nine');
    const report = await t.run('figures.mjs');
    assert.match(report.out, /STALE +docs\/module-map\.html: .* branches left in the three effects — says Ninety-nine, is [A-Z][a-z]+/);
    await t.run('figures.mjs', '--fix');
    assert.equal(t.read('docs/module-map.html'), before, 'the page did not come back byte for byte');
  });
});

describe('and stay useful when something else is broken', { concurrency: 2 }, () => {
  it('reflowing a paragraph does not raise a false alarm', async () => {
    const t = tree();
    // The sentence as it stands, rewrapped rather than retyped: the two figures
    // in it are counted, so naming them here would make this case go stale
    // every time a capability lands. What is under test is the line break.
    const sentence = t.read('docs/modules.md').match(/There are \*\*\d+\*\* capabilities and \*\*\d+\*\* edges\nbetween them\./);
    assert.ok(sentence, 'the sentence this case rewraps has moved');
    t.edit('docs/modules.md', sentence[0],
      sentence[0].replace(/ /g, '\u0000').replace(/\n/g, ' ').replace(/\u0000/g, ' ')
        .replace('capabilities', '\ncapabilities').replace('edges', '\nedges'));
    const { code, out } = await t.run('figures.mjs');
    assert.equal(code, 0, out);
  });

  it('figures.mjs still reports figures when modules.mjs is failing its own rules', async () => {
    const t = tree();
    t.write(STRAY, 'export const stray = 1;\n');
    assert.equal((await t.run('modules.mjs')).code, 1, 'the stray file was supposed to break modules.mjs');
    const { out } = await t.run('figures.mjs');
    assert.doesNotMatch(out, /modules\.mjs printed no module graph/);
    assert.match(out, /figures across \d+ files|STALE/);
  });

  /*
   * The split count used to try every subset of the capabilities and refused
   * at twenty-one, because that is a power of two nobody wants to wait for. The
   * twenty-first capability — meetings — arrived and `figures.mjs` died on
   * "printed no module graph". The walk now visits only the splits, so a few
   * more capabilities are a few more splits; this keeps it that way. The new
   * ones lean on `pages`, which is the case that grows the count rather than
   * merely doubling it.
   */
  it('modules.mjs still prints the graph with several more capabilities than it has', async () => {
    const t = tree();
    const before = JSON.parse((await t.run('modules.mjs', '--graph')).out.split('\n')[0]).capabilities;
    for (const name of ['almanac', 'beacon', 'compass']) {
      t.write(`packages/web/src/modules/${name}/${name}.ts`,
        `import { tidyPages as __probe } from '../pages/tidy';\nvoid __probe;\nexport const ${name} = 1;\n`);
      t.edit('scripts/modules.mjs', 'const ABOUT = {\n', `const ABOUT = {\n  '${name}': ['A capability for the count.'],\n`);
    }
    const { out } = await t.run('modules.mjs', '--graph');
    const after = JSON.parse(out.split('\n')[0]).capabilities;
    assert.equal(after.count, before.count + 3);
    assert.ok(after.splits > before.splits, 'three more capabilities leaning on pages and the splits did not grow');
  });
});

// Budgets, KPIs, infrastructure and the timesheet sat behind a switch no browser check turned on.
describe('every screen the navigation offers is walked by the browser checks', () => {
  const nav = readFileSync(join(ROOT, 'packages/web/src/kernel/design-system/nav.ts'), 'utf8');
  const paths = [...nav.matchAll(/\{ to: '(\/[^']*)'/g)].map((m) => m[1]);

  it('nav.ts still lists its destinations in the shape this case reads', () => {
    assert.ok(paths.length >= 10, `found ${paths.length} destinations in nav.ts`);
  });

  for (const script of ['walk.mjs', 'a11y.mjs', 'contrast.mjs']) {
    it(script, () => {
      const text = readFileSync(join(ROOT, 'scripts', script), 'utf8');
      const missing = paths.filter((path) => !new RegExp(`['\`]${path}['\`?]`).test(text));
      assert.deepEqual(missing, [], `${script} never opens ${missing.join(', ')}`);
    });
  }
});

describe('one Node version, everywhere a build picks one', () => {
  const pinned = readFileSync(join(ROOT, '.nvmrc'), 'utf8').trim();
  const atLeast = (version, floor) => {
    const [a, b] = [version, floor].map((v) => v.split('.').map(Number));
    for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
    return true;
  };

  it('.nvmrc names an exact version', () => {
    assert.match(pinned, /^\d+\.\d+\.\d+$/);
  });

  it('every setup-node step reads .nvmrc', () => {
    const dir = join(ROOT, '.github/workflows');
    for (const file of readdirSync(dir).filter((name) => /\.ya?ml$/.test(name))) {
      const text = readFileSync(join(dir, file), 'utf8');
      assert.doesNotMatch(text, /^\s*node-version:/m, `${file} names a Node version instead of reading .nvmrc`);
      const steps = text.match(/uses: actions\/setup-node/g) ?? [];
      const reads = text.match(/node-version-file: \.nvmrc$/gm) ?? [];
      assert.equal(reads.length, steps.length, `${file}: a setup-node step without node-version-file`);
    }
  });

  it('every Dockerfile builds on that version', () => {
    for (const file of ['Dockerfile', 'sites/Dockerfile']) {
      const tags = [...readFileSync(join(ROOT, file), 'utf8').matchAll(/^FROM node:(\S+)/gm)].map((m) => m[1]);
      assert.ok(tags.length > 0, `${file} no longer starts from a node image`);
      for (const tag of tags) assert.equal(tag, `${pinned}-alpine`, `${file} builds on node:${tag}`);
    }
  });

  // Astro once raised its floor past the runner's cached 22.x and the sites job went red unchanged.
  it('satisfies every engines floor the repository and the sites declare', () => {
    const floors = [];
    for (const file of ['package.json', 'packages/mcp/package.json', 'packages/feedback/package.json', 'sites/video/package.json']) {
      floors.push([file, JSON.parse(readFileSync(join(ROOT, file), 'utf8')).engines?.node]);
    }
    for (const site of ['docs', 'demo']) {
      const lock = JSON.parse(readFileSync(join(ROOT, `sites/${site}/package-lock.json`), 'utf8'));
      floors.push([`sites/${site}: astro`, lock.packages['node_modules/astro']?.engines?.node]);
    }
    for (const [where, range] of floors) {
      const floor = /^>=\s*(\d+(?:\.\d+){0,2})$/.exec(range ?? '');
      assert.ok(floor, `${where}: "${range}" is not a plain >= floor this case understands`);
      assert.ok(atLeast(pinned, floor[1]), `.nvmrc ${pinned} is below ${where}'s ${range}`);
    }
  });
});
