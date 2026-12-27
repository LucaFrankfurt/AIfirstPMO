/**
 * The regressions a design system can introduce silently.
 *
 * These read the source rather than run it, which is unusual and deliberate.
 * Both rules below are invisible at runtime — nothing throws, nothing logs, the
 * screen looks right — and both were real: the port replaced a few hundred
 * `<button class="btn">` with `<Button>`, and `Button` defaults to
 * `type="button"` the way every React design system does. That default is
 * correct: a bare `<button>` inside a form submitting it is a footgun. But at
 * the one call site where the form's submit button was converted and nobody
 * added `type="submit"` back, *Create project* became a button that does
 * nothing at all. No error, no request, no clue.
 *
 * A browser test would catch that one form. This catches the next one.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { cn } from '../src/kernel/design-system/cn.ts';
import { en } from '../src/kernel/i18n/locales/en.ts';

const SRC = new URL('../src', import.meta.url).pathname;

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...sources(path));
    else if (entry.endsWith('.tsx')) out.push(path);
  }
  return out;
}

/**
 * The index just past the `>` that closes the JSX tag opening at `start`.
 *
 * A regex cannot do this: `onChange={(event) => …}` contains a `>` that is not
 * the end of anything, and so does `size={a > b ? 1 : 2}`. Braces and quotes
 * are tracked so the scan stops at the right one.
 */
function endOfTag(text: string, start: number): number {
  let quote: string | null = null;
  let brace = 0;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = null;
    } else if ((c === '"' || c === "'") && brace === 0) {
      quote = c;
    } else if (c === '{') brace++;
    else if (c === '}') brace--;
    else if (c === '>' && brace === 0) return i + 1;
  }
  return text.length;
}

const files = sources(SRC).map((path) => ({ path, text: readFileSync(path, 'utf8') }));

/** `<form …>…</form>`, one entry per form, with the line it starts on. */
function forms(): { file: string; line: number; body: string }[] {
  const out: { file: string; line: number; body: string }[] = [];
  for (const { path, text } of files) {
    for (const match of text.matchAll(/<form\b/g)) {
      const close = text.indexOf('</form>', match.index!);
      if (close < 0) continue;
      out.push({
        file: path.slice(SRC.length + 1),
        line: text.slice(0, match.index).split('\n').length,
        body: text.slice(match.index!, close),
      });
    }
  }
  return out;
}

describe('every form', () => {
  const all = forms();

  it('is found at all — a scanner that matches nothing passes everything', () => {
    assert.ok(all.length >= 5, `only found ${all.length} forms, which means the scan is broken`);
  });

  it('has a button that actually submits it', () => {
    const broken: string[] = [];
    for (const form of all) {
      if (!form.body.includes('onSubmit')) continue;
      let submits = false;
      for (const match of form.body.matchAll(/<(Button|button)\b/g)) {
        const tag = form.body.slice(match.index!, endOfTag(form.body, match.index!));
        if (/type=(?:"submit"|\{['"]submit['"]\})/.test(tag)) submits = true;
        // A plain `<button>` with no type is a submit button by HTML's own
        // rules. `<Button>` is not, and that is the whole trap.
        else if (match[1] === 'button' && !/type=/.test(tag)) submits = true;
      }
      if (!submits) broken.push(`${form.file}:${form.line}`);
    }
    assert.deepEqual(broken, [], `form(s) with no way to submit: ${broken.join(', ')}`);
  });
});

/**
 * A label pointing at nothing is a label that does not focus its field, does
 * not enlarge its hit target, and reads as unlabelled to a screen reader. The
 * port moved a lot of `<input>`s into `<Input>`; an `id` left behind on the way
 * is silent.
 */
describe('every label', () => {
  it('points at a control that exists in the same file', () => {
    const orphans: string[] = [];
    for (const { path, text } of files) {
      const ids = new Set([...text.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
      for (const match of text.matchAll(/htmlFor="([^"]+)"/g)) {
        if (!ids.has(match[1])) {
          orphans.push(`${path.slice(SRC.length + 1)}:${text.slice(0, match.index).split('\n').length} → "${match[1]}"`);
        }
      }
    }
    assert.deepEqual(orphans, [], `label(s) pointing at nothing: ${orphans.join(', ')}`);
  });
});

/**
 * Two utilities in one string that mean opposite things.
 *
 * `class="flex items-center gap-2 gap-1.5"` is not a style — it is a coin
 * toss. Both classes exist, both apply, and which one wins depends on the
 * order Tailwind happened to emit them in, which depends on what else the app
 * uses. The port's codemod prefixed a lot of elements with a layout triple and
 * left whatever was already there behind it, so eighty-three strings ended up
 * in this state and a good number of them rendered at the wrong gap.
 *
 * `cn()` — which is `twMerge` — resolves exactly this, last one wins. So the
 * check is: does merging the string change it? If it does, the string is
 * asking for two things at once and only one of them is happening.
 *
 * It merges through `cn` itself and not through a bare `twMerge`, because the
 * two disagree about the type steps: a bare one files `text-label` under
 * colour and would report every `text-label text-muted` in the app as a
 * conflict. What matters is what the app's own merge does with the string.
 */
describe('every className literal', () => {
  it('does not contain a utility that another one in the same string overrides', () => {
    const conflicts: string[] = [];
    for (const { path, text } of files) {
      for (const match of text.matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\})/g)) {
        const raw = match[1] ?? match[2] ?? '';
        // An interpolated string is assembled at runtime; nothing here can say
        // what it will contain, and those call sites go through `cn()` anyway.
        if (raw.includes('${')) continue;
        const tokens = raw.split(/\s+/).filter(Boolean);
        const merged = cn(tokens.join(' ')).split(/\s+/).filter(Boolean);
        if (merged.length === tokens.length) continue;
        const lost = tokens.filter((token) => !merged.includes(token));
        const line = text.slice(0, match.index).split('\n').length;
        conflicts.push(`${path.slice(SRC.length + 1)}:${line} loses ${lost.join(', ')}`);
      }
    }
    assert.deepEqual(conflicts, [], `self-conflicting class string(s):\n  ${conflicts.join('\n  ')}`);
  });
});

/**
 * An icon and a tooltip is not a name.
 *
 * `title` is a hint for a mouse pointer. It is announced inconsistently, it is
 * skipped entirely by some screen readers, and on a touchscreen it never
 * appears at all — so a button whose only text is an icon and whose only words
 * are in a `title` reads as "button" and is, on a phone, a small grey square
 * nobody can identify. This was most of what the first accessibility pass over
 * this app found, and the reason the *tool* is not always intuitive is the same
 * reason: a picture with no word next to it is a guess.
 *
 * `Button` and `MenuButton` derive the name from `title` when there is nothing
 * else, so the components are covered. This catches the raw `<button>` that
 * does not go through them — the layout switcher was exactly that.
 */
describe('every icon-only control', () => {
  /** Text a screen reader would read out of the tag's own children. */
  const speaks = (body: string): boolean =>
    // Words between the tags, ignoring JSX elements and expressions. `{t('x')}`
    // counts: a translated string is text, whatever it renders to — and so does
    // `{words.x}`, the support widget's own catalogue (`adapters/widget/words.ts`).
    /(^|>)[^<>{}]*[A-Za-z0-9][^<>{}]*(<|$)/.test(body) || /\{t\(/.test(body) || /\{words\.\w+\}/.test(body)
    || /\{[a-z]\w*\.(name|title|label)\b/.test(body);

  it('has a name that is not only a title attribute', () => {
    const mute: string[] = [];
    for (const { path, text } of files) {
      for (const match of text.matchAll(/<button\b/g)) {
        const end = endOfTag(text, match.index!);
        const tag = text.slice(match.index!, end);
        if (!/\btitle=/.test(tag)) continue;
        if (/\baria-label(?:ledby)?=/.test(tag)) continue;
        const close = text.indexOf('</button>', end);
        const body = close < 0 ? '' : text.slice(end, close);
        if (speaks(body)) continue;
        mute.push(`${path.slice(SRC.length + 1)}:${text.slice(0, match.index).split('\n').length}`);
      }
    }
    assert.deepEqual(mute, [], `button(s) named only by a tooltip: ${mute.join(', ')}`);
  });

  // UX-07: `Button` falls back to its `title`, so with neither words, title nor aria-label it has no name.
  it('has a name when it is a <Button>', () => {
    // Anything left once comments and tags are gone is text or an expression that renders some.
    const words = (body: string): boolean =>
      /\S/.test(body.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/<[^<>]*>/g, ''));
    const mute: string[] = [];
    let seen = 0;
    for (const { path, text } of files) {
      for (const match of text.matchAll(/<Button\b/g)) {
        seen++;
        const end = endOfTag(text, match.index!);
        const tag = text.slice(match.index!, end);
        if (/\b(?:title|aria-label(?:ledby)?)=/.test(tag) || /\{\.\.\./.test(tag)) continue;
        const close = tag.endsWith('/>') ? -1 : text.indexOf('</Button>', end);
        const body = close < 0 ? '' : text.slice(end, close);
        if (words(body)) continue;
        mute.push(`${path.slice(SRC.length + 1)}:${text.slice(0, match.index).split('\n').length}`);
      }
    }
    assert.ok(seen >= 100, `only found ${seen} <Button>s, which means the scan is broken`);
    assert.deepEqual(mute, [], `<Button>(s) with no text, title or aria-label: ${mute.join(', ')}`);
  });
});

/**
 * A tab strip scrolls sideways when its labels do not fit, and a scrolled strip
 * can hold the tab you are on off the end of itself — on a phone, `?tab=…` for
 * anything but the first tab opened with no underline visible anywhere. The fix
 * is `useTabStrip`, which is easy to leave off the next strip somebody adds:
 * nothing throws, and at a desktop width where everything fits, nothing looks
 * wrong either.
 */
describe('every tab strip', () => {
  const strips = files.flatMap(({ path, text }) =>
    [...text.matchAll(/<(?:div|TabList)\b[^>]*className=(?:"tabs[^"]*"|\{[^}]*'tabs[^']*'[^}]*\})[^>]*>/g)].map((match) => ({
      file: path.slice(SRC.length + 1),
      line: text.slice(0, match.index).split('\n').length,
      tag: match[0],
      imports: text.includes('useTabStrip'),
    })));

  it('is found at all — a scanner that matches nothing passes everything', () => {
    assert.ok(strips.length >= 5, `only found ${strips.length} tab strips, which means the scan is broken`);
  });

  it('keeps the active tab in view', () => {
    const adrift = strips.filter((s) => !/\bref=\{/.test(s.tag) || !s.imports).map((s) => `${s.file}:${s.line}`);
    assert.deepEqual(adrift, [], `tab strip(s) with no useTabStrip: ${adrift.join(', ')}`);
  });

  // UX-14: a strip of plain buttons never tells a screen reader which tab is selected.
  it('is a TabList, so it has tab semantics', () => {
    const plain = strips.filter((s) => !s.tag.startsWith('<TabList')).map((s) => `${s.file}:${s.line}`);
    assert.deepEqual(plain, [], `tab strip(s) without role="tablist": ${plain.join(', ')}`);
  });
});

// ⌘K was a div of buttons: silent while arrowing, Tab walked out, focus lost on close (UX-05).
describe('the command palette', () => {
  const palette = readFileSync(join(SRC, 'CommandPalette.tsx'), 'utf8');

  it('is a modal dialog that hands focus back', () => {
    assert.match(palette, /<DialogPrimitive\.Content\b/, 'not a Radix dialog: no focus trap, the page behind stays reachable');
    assert.doesNotMatch(palette, /createPortal|addEventListener\('keydown'/, 'a hand-rolled overlay is back');
    assert.match(palette, /onCloseAutoFocus=\{[^]*?goBackTo\(opener\)/, 'nothing returns focus to what opened it');
  });

  it('is a labelled combobox over a listbox', () => {
    assert.match(palette, /role="combobox"\s+aria-label=/);
    for (const needle of ['aria-activedescendant=', 'role="listbox"', 'role="option"', 'aria-selected=']) {
      assert.ok(palette.includes(needle), `CommandPalette.tsx lost ${needle}`);
    }
  });
});

/**
 * Two fields side by side were being written as `flex items-center`, which
 * centres each one against the tallest of them. One of a pair almost always
 * carries a line of help text underneath, so its partner's label came to rest
 * half a field lower — visible on every screen at every width, and invisible to
 * everything that is not an eye. Four call sites had already found it and
 * pinned `alignItems: 'flex-start'` back on inline, which is the tell: a rule
 * being undone by hand at most of the places that use it.
 *
 * `.field-row` is that row, and it also stacks when there is no room for two
 * columns. Both halves matter — the inline override fixed the alignment and
 * left a 390px phone with two 178px columns.
 */
describe('fields side by side', () => {
  const rows = files.flatMap(({ path, text }) => {
    const lines = text.split('\n');
    return lines.flatMap((line, i) =>
      // `formField` is the same wrapper since the class moved into the code; a
      // pattern that only knew the old spelling would pass every file by
      // looking at none of them.
      /className="[^"]*\bitems-center\b[^"]*"/.test(line) && /className=(?:"field[ "]|\{(?:cn\()?formField\b)/.test(lines[i + 1] ?? '')
        ? [`${path.slice(SRC.length + 1)}:${i + 1}`]
        : []);
  });

  it('is a formRow, not a centred flex line', () => {
    assert.deepEqual(rows, [], `field(s) centred against a taller neighbour: ${rows.join(', ')}`);
  });

  it('never has its alignment undone inline', () => {
    const patched = files.flatMap(({ path, text }) =>
      [...text.matchAll(/alignItems:\s*'flex-start'/g)].map((m) => `${path.slice(SRC.length + 1)}:${text.slice(0, m.index).split('\n').length}`));
    assert.deepEqual(patched, [], `inline alignment patch(es) — use formRow: ${patched.join(', ')}`);
  });
});

/**
 * Whatever a project can be given when it is made, it can be changed later.
 *
 * The icon, the key and the visibility were all set once, on the create form,
 * and then never again: no field for them anywhere in the settings. The icon is
 * cosmetic and the key is awkward, but the visibility decides who can see the
 * project at all — chosen in the two seconds somebody spends on a create form
 * and permanent from then on.
 *
 * That is a whole class rather than three oversights, so it is the class that
 * is checked: every field the create form writes must be a field the settings
 * screen writes too. A deliberate exception belongs in this list with a reason
 * beside it, not in silence.
 */
describe('a project made and a project changed', () => {
  // Two files since the route was split: the create form stayed with the
  // route, the settings tab moved beside it. Read apart, each list is checked
  // against the other — read as one file after the split, the settings would
  // have come back empty and the first case below says so rather than passing.
  const source = readFileSync(join(SRC, 'modules/planning/routes/projects.tsx'), 'utf8');
  const settings = readFileSync(join(SRC, 'modules/planning/project-settings.tsx'), 'utf8');

  /** The fields the create form starts with — its own `useState` object. */
  const created = (() => {
    const from = source.indexOf('const [form, setForm] = useState({');
    assert.ok(from > 0, 'the create form no longer keeps its fields in one object');
    const body = source.slice(source.indexOf('{', from) + 1, source.indexOf('});', from));
    return [...body.matchAll(/(\w+):/g)].map((match) => match[1]);
  })();

  /** The fields the settings screen writes back. */
  const settable = new Set(
    [...settings.matchAll(/update\('project', projectId, \{\s*(\w+)/g)].map((match) => match[1]),
  );

  it('reads both lists — a scan that finds nothing passes everything', () => {
    assert.ok(created.length >= 4, `only found ${created.length} fields on the create form`);
    assert.ok(settable.size >= 4, `only found ${settable.size} fields in the settings`);
  });

  it('can change everything it can be given', () => {
    const stuck = created.filter((field) => !settable.has(field));
    assert.deepEqual(stuck, [], `set once at creation and never again: ${stuck.join(', ')}`);
  });
});

describe('a product made', () => {
  // The form moved out of the route file when that file was split; this read
  // the route for a while afterwards, found no create call, and the two cases
  // below stopped registering — the suite went green by running two fewer tests.
  const source = readFileSync(join(SRC, 'modules/products/product-form.tsx'), 'utf8');

  /**
   * What the create call is allowed to decide on the form's behalf.
   *
   * A new record needs two things nobody should be asked about: it is not
   * archived, and it goes at the end. Everything else pinned beside the form's
   * own patch is a field the form is missing.
   *
   * That is not hypothetical. `kind: 'single'` sat in this list, so **every
   * product made in the interface was a single one** — and the one screen that
   * says otherwise was reached by opening a tab that read "this is not a
   * package" and pressing a button inside its empty state. Nothing threw,
   * nothing logged, the form looked complete, and the conclusion a person drew
   * was that packages could not be modelled at all.
   *
   * Named exceptions rather than a count, because a count is a budget somebody
   * will spend on the next field they forget.
   */
  const BOOKKEEPING = ['archived', 'sort_order'];

  const pinned = (() => {
    const match = source.match(/create\('product', \{ \.\.\.patch,([^}]*)\}/);
    assert.ok(match, "no create('product', { ...patch, … }) call found — this rule now checks nothing");
    return [...match[1]!.matchAll(/(\w+):/g)].map((entry) => entry[1]!);
  })();

  it('reads the call at all — a scan that finds nothing passes everything', () => {
    assert.ok(pinned.length >= 2, `only found ${pinned.length} pinned field(s)`);
  });

  it('decides nothing the form should have asked', () => {
    const decided = pinned.filter((field) => !BOOKKEEPING.includes(field));
    assert.deepEqual(decided, [], `pinned at creation instead of asked: ${decided.join(', ')}`);
  });
});

/**
 * The column you act from, and the one prop it must never carry.
 *
 * `optional` means "drop this below 700px" — it is for the columns that are
 * only useful for comparing, and `DataTable` says so. (It was the class
 * `narrow` when this test was written, and the cells said so by class name;
 * the scan reads both, so a raw cell wearing the old class is still caught.)
 * Six action cells in
 * the catalogue carried it anyway, so on a phone every products table could
 * be read and not changed: no editing a price, a cost, a contributor, a part,
 * a scenario or a campaign, and nothing to suggest the buttons existed. A
 * column that is `display: none` looks exactly like a column nobody built.
 *
 * `responsive.mjs` cannot catch this half. A control with no box is a control
 * hidden on purpose as far as any layout measurement can tell, and guessing
 * which hiding was meant is not something a browser can do. So it is caught
 * here, where the intent is still written down: a cell holding a button is a
 * cell you act from, and it is never one of the ones that fold away.
 */
describe('every column you act from', () => {
  const cells = files.flatMap(({ path, text }) => {
    const lines = text.split('\n');
    return lines.flatMap((line, i) => {
      // Any cell, with or without props: an action cell no longer has to carry
      // a class to be one, and the scan used to find them by the class.
      const match = /<(td|Td)\b([^>]*)>/.exec(line);
      if (!match) return [];
      /*
       * The buttons sit on the lines after the cell opens, so the scan reads
       * to the cell's own `</td>` — and a cell that closes on its own line is
       * one line long. Reading to the *next* `</td>` instead put every
       * one-line comparison cell's neighbour inside it, and the first version
       * of this test duly reported two innocent columns holding buttons they
       * do not hold.
       */
      const closing = `</${match[1]}>`;
      const closes = line.includes(closing);
      const end = closes ? i : lines.findIndex((l, j) => j > i && l.includes(closing));
      const body = lines.slice(i, end === -1 ? i + 1 : end + 1).join('\n');
      if (!/<Button\b|action\.edit|action\.delete/.test(body)) return [];
      return [{ where: `${path.slice(SRC.length + 1)}:${i + 1}`, attributes: match[2] }];
    });
  });

  it('is found at all — a scanner that matches nothing passes everything', () => {
    assert.ok(cells.length >= 6, `only found ${cells.length} action cells, which means the scan is broken`);
  });

  it('is never dropped on a phone', () => {
    // The prop, the old class, and the utility either of them comes to.
    const folds = /\boptional\b|className="[^"]*\bnarrow\b|max-\[700px\]:hidden/;
    const folded = cells.filter((cell) => folds.test(cell.attributes)).map((cell) => cell.where);
    assert.deepEqual(folded, [], `action cell(s) marked \`optional\`, so the buttons vanish below 700px: ${folded.join(', ')}`);
  });
});

// A label leaves every task it is on, a shared cycle or module every project: one click must not do that.
describe('deleting a label, a cycle or a module', () => {
  const calls = files.flatMap(({ path, text }) => text.split('\n').flatMap((line, i) =>
    /\bremove\('(label|cycle|module)'/.test(line) ? [{ where: `${path.slice(SRC.length + 1)}:${i + 1}`, line }] : []));

  it('is found at all — a scanner that matches nothing passes everything', () => {
    assert.ok(calls.length >= 3, `only found ${calls.length} deletes, which means the scan is broken`);
  });

  it('asks first', () => {
    // `ask` is the same question where rules name the thing: it lists them too (`useConfirmUsed`).
    const blind = calls.filter((call) => !/await (confirm|(\w+\.)?ask)\(/.test(call.line)).map((call) => call.where);
    assert.deepEqual(blind, [], `deleted without a confirmation: ${blind.join(', ')}`);
  });
});

/** A row that is drawn from a list of its cells holds what that list says, which stands further up in the same file. */
function withCells(file: string, body: string): string {
  const list = /\{(\w+)\.map\(/.exec(body)?.[1];
  const from = list ? file.search(new RegExp(`\\bconst ${list}\\b`)) : -1;
  return from < 0 ? body : body + file.slice(from, file.indexOf('\n  ];', from));
}

// A clickable row/card must also open from the keyboard (UX-02).
describe('every row or card that opens on a click', () => {
  // `Tr` as well as `tr`: a data table's rows are the component now, and a scan
  // that only knew the element went from thirteen rows to one.
  const opens = files.flatMap(({ path, text }) =>
    [...text.matchAll(/<(tr|Tr|article|li)\b/g)].flatMap((match) => {
      const tag = text.slice(match.index!, endOfTag(text, match.index!));
      if (!/\bonClick=/.test(tag)) return [];
      const close = text.indexOf(`</${match[1]}>`, match.index!);
      return [{
        where: `${path.slice(SRC.length + 1)}:${text.slice(0, match.index).split('\n').length}`,
        tag,
        body: close < 0 ? '' : withCells(text, text.slice(match.index! + tag.length, close)),
      }];
    }));

  it('is found at all — a scanner that matches nothing passes everything', () => {
    assert.ok(opens.length >= 5, `only found ${opens.length} clickable rows and cards, which means the scan is broken`);
  });

  it('has a way in from the keyboard', () => {
    const itself = (tag: string) => /\brole="button"/.test(tag) && /\btabIndex=/.test(tag) && /\bonKeyDown=/.test(tag);
    const inside = (body: string) => /<(button|a|Link)\b/.test(body)
      || [...body.matchAll(/<\w+\b/g)].some((m) => itself(body.slice(m.index!, endOfTag(body, m.index!))));
    const mouseOnly = opens.filter((row) => !itself(row.tag) && !inside(row.body)).map((row) => row.where);
    assert.deepEqual(mouseOnly, [], `opens on a click and never from the keyboard: ${mouseOnly.join(', ')}`);
  });
});

/** One function's source, from its `function` line to the next top-level one. */
function functionBody(file: string, name: string): string {
  const text = readFileSync(join(SRC, file), 'utf8');
  const from = text.search(new RegExp(`\\nfunction ${name}\\b|\\nexport function ${name}\\b`));
  assert.ok(from >= 0, `${name} is no longer in ${file}`);
  const next = text.slice(from + 1).search(/\n(export )?function /);
  return text.slice(from, next < 0 ? undefined : from + 1 + next);
}

// Escape or a stray click on the backdrop must not throw away a half-written record (UX-13).
describe('a create or edit sheet with typed input', () => {
  const EDITORS: [string, string][] = [
    ['modules/work/QuickAdd.tsx', 'QuickAdd'],
    ['modules/kpis/routes/kpis.tsx', 'KpiForm'],
    ['modules/kpis/routes/kpis.tsx', 'ReadingForm'],
    ['modules/kpis/routes/kpis.tsx', 'TargetForm'],
    ['modules/budgets/budget-settings.tsx', 'BudgetForm'],
    ['modules/budgets/plan.tsx', 'LineForm'],
    ['modules/budgets/actuals.tsx', 'ActualForm'],
    ['modules/products/product-form.tsx', 'ProductForm'],
  ];

  it('asks before closing', () => {
    const blind = EDITORS.filter(([file, name]) => !/<Sheet\b[^]*?\bdirty=\{/.test(functionBody(file, name))).map(([, name]) => name);
    assert.deepEqual(blind, [], `sheet(s) that drop typed input on Escape: ${blind.join(', ')}`);
  });

  it('creates a task on a plain Enter in the title', () => {
    const quick = functionBody('modules/work/QuickAdd.tsx', 'QuickAdd');
    const handler = quick.slice(quick.indexOf('onKeyDown='), quick.indexOf('className="text-input'));
    assert.match(handler, /event\.key === 'Enter'/);
    assert.doesNotMatch(handler, /metaKey|ctrlKey/, 'Enter only submits with a modifier held');
  });
});

// `window.prompt` shows a password in clear text while it is typed (UX-15).
describe('asking for anything typed', () => {
  it('never goes through window.prompt', () => {
    const native = files.filter(({ text }) => /\bprompt\(/.test(text)).map(({ path }) => path.slice(SRC.length + 1));
    assert.deepEqual(native, [], `native prompt(s): ${native.join(', ')}`);
  });

  it('turns two-factor off with a masked password field', () => {
    const twoFactor = functionBody('kernel/identity/security.tsx', 'TwoFactor');
    assert.match(twoFactor, /type="password"/);
  });
});

// Offline, settings read "no members" and "no tokens yet"; a double click made two tokens (UX-08).
describe('the settings and mail screens', () => {
  const SCREENS = ['modules/operations/routes/settings.tsx', 'kernel/identity/security.tsx', 'modules/mail/routes/mail.tsx'];
  const settings = readFileSync(join(SRC, SCREENS[0]), 'utf8');

  it('never show a failed load as an empty list', () => {
    const swallowed = SCREENS.flatMap((file) => {
      const text = readFileSync(join(SRC, file), 'utf8');
      return [...text.matchAll(/\.catch\(\(\) => set\w+\(\[\]\)\)/g)]
        .map((match) => `${file}:${text.slice(0, match.index).split('\n').length}`);
    });
    assert.deepEqual(swallowed, [], `failed load(s) shown as empty: ${swallowed.join(', ')}`);
  });

  it('create a token, an invite or a workspace once per click', () => {
    for (const call of ['api.createToken(', 'api.createInvite(', "api.post<any>('/api/workspaces'"]) {
      const at = settings.indexOf(call);
      assert.ok(at > 0, `${call} is no longer in the settings — this rule checks nothing`);
      const handler = settings.slice(settings.lastIndexOf('onClick=', at), at);
      assert.match(handler, /action\.run\(/, `${call} is not behind useAction`);
    }
  });
});

// A list the filters emptied read as an empty project; a fifth task on a calendar day could not be opened (UX-12).
describe('a task view with less on screen than there is', () => {
  const VIEWS = 'modules/work/views.tsx';

  it('says the filters hid the tasks rather than that there are none', () => {
    for (const name of ['ListView', 'TableView']) {
      const body = functionBody(VIEWS, name);
      assert.doesNotMatch(body, /view\.emptyTitle/, `${name} says "nothing here yet" without asking the filters`);
      assert.match(body, /<NoTasks\b/);
    }
    assert.match(functionBody(VIEWS, 'NoTasks'), /view\.hiddenByFilters/);
  });

  it('opens every task of a full calendar day', () => {
    const calendar = functionBody(VIEWS, 'CalendarView');
    assert.doesNotMatch(calendar, /<span\b[^>]*>\+\{items\.length/, 'the "+N" is text nobody can click');
    assert.match(calendar, /items\.map\(\(task\) => \([^]*?onOpen\(task\)/, 'no list of the whole day');
  });
});

// UX-11: the first Tab stop skips the sidebar, and every browser tab is named after its screen.
describe('the shell', () => {
  const shell = readFileSync(join(SRC, 'AppShell.tsx'), 'utf8');

  it('opens with a skip link to the content', () => {
    const link = shell.indexOf('<a', shell.indexOf('className={`shell'));
    assert.ok(link > 0 && link < shell.indexOf('<aside'), 'no link before the sidebar');
    assert.match(shell.slice(link, shell.indexOf('</a>', link)), /href="#content"/);
    assert.match(shell, /<main\b[^>]*id="content"[^>]*tabIndex=\{-1\}/);
  });

  it('names the document after the screen heading', () => {
    assert.match(shell, /querySelector\('h1'\)[\s\S]*document\.title = title/);
  });
});

/** The index that ends the string, comment or bracketed group starting at `i` — `i` itself for anything else. */
function skip(text: string, i: number): number {
  const c = text[i];
  if (c === '"' || c === "'" || c === '`') {
    for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++;
    return i;
  }
  if (c === '/' && text[i + 1] === '*') return text.indexOf('*/', i) + 1;
  if (c === '/' && text[i + 1] === '/') return text.indexOf('\n', i);
  if ('([{'.includes(c)) {
    for (i++; i < text.length && !')]}'.includes(text[i]); i++) i = skip(text, i);
  }
  return i;
}

/** The top-level arguments of the call whose `(` is at `open`. */
function argumentsAt(text: string, open: number): string[] {
  const end = skip(text, open);
  const out: string[] = [];
  let from = open + 1;
  for (let i = from; i < end; i = skip(text, i) + 1) {
    if (text[i] === ',') { out.push(text.slice(from, i).trim()); from = i + 1; }
  }
  return [...out, text.slice(from, end).trim()].filter(Boolean);
}

// UX-04: the button said "Delete" on "Leave this channel?"; a token, a channel member and a team member went in one click.
describe('a confirmation', () => {
  const asked = files.flatMap(({ path, text }) =>
    [...text.matchAll(/(?<![\w.])confirm\(/g)].map((match) => ({
      where: `${path.slice(SRC.length + 1)}:${text.slice(0, match.index).split('\n').length}`,
      args: argumentsAt(text, match.index! + 'confirm'.length),
    })));

  it('is found at all — a scanner that matches nothing passes everything', () => {
    assert.ok(asked.length >= 40, `only found ${asked.length} confirmations, which means the scan is broken`);
  });

  it('says the verb on its button whenever the question is not to delete', () => {
    const catalogue: Record<string, string> = en;
    const wrong = asked.flatMap(({ where, args }) => {
      const key = /^t\('([\w.]+)'/.exec(args[0] ?? '')?.[1];
      if (!key || args.length > 1) return [];
      const text = catalogue[key] ?? catalogue[`${key}_one`];
      assert.ok(text, `${where}: ${key} is not in the catalogue`);
      return /^Delete\b/.test(text) ? [] : [`${where} (${key})`];
    });
    assert.deepEqual(wrong, [], `a "Delete" button under a question that is not about deleting: ${wrong.join(', ')}`);
  });

  it('comes before revoking a token, or taking somebody out of a channel or a team, and names them', () => {
    for (const [file, call, from] of [
      ['modules/operations/routes/settings.tsx', 'api.revokeToken(', 'onClick='],
      ['modules/chat/routes/chat.tsx', 'setMembers(inside.filter(', 'onClick='],
      ['modules/work/routes/teams.tsx', "remove('teamMember'", 'onSelect:'],
    ] as const) {
      const text = readFileSync(join(SRC, file), 'utf8');
      const at = text.indexOf(call);
      assert.ok(at > 0, `${call} is no longer in ${file} — this rule checks nothing`);
      assert.match(text.slice(text.lastIndexOf(from, at), at), /\bconfirm\(t\('[\w.]+', \{ name:/, `${file}: ${call} without a confirmation that names it`);
    }
  });
});

// UX-04: a bulk delete or archive had no way back short of the trash, and the trash was three taps deep.
describe('a bulk delete or archive', () => {
  it('can be undone from its toast', () => {
    // Archiving kept an undo of its own here while every other bulk change had
    // none. They all go through one function now, which is what is checked:
    // that it offers the undo, and that nothing on the bar writes around it.
    // The toast is in `useChangeTasks` since a column can keep some of them
    // out, which the same line has to say. What the undo puts back is
    // `updateTasks` in relocate.test.ts.
    const tasks = readFileSync(join(SRC, 'modules/work/selection-bar.tsx'), 'utf8');
    const apply = tasks.slice(tasks.indexOf('const applyToAll'), tasks.indexOf('selection.clear();'));
    assert.match(apply, /\bchange\(selected, patch,/, 'a bulk change writes around the one that offers the undo');
    assert.match(
      readFileSync(join(SRC, 'modules/work/use-gate.ts'), 'utf8'),
      /= updateTasks\(asked\.go, patch\)[^]*label: t\('action\.undo'\), run: undo/, 'a bulk change offers no undo',
    );
    assert.match(tasks, /applyToAll\(\{ archived: 1 \}/, 'archiving tasks bypasses the undo');
    assert.doesNotMatch(tasks, /\bupdate\(/, 'a bulk change is written without an undo');
    // One task and a selection are deleted by the same function, which counts what goes along. What its undo
    // brings back is in deletion.test.ts.
    assert.match(tasks.slice(tasks.indexOf("id: 'delete'")), /removal\.ask\(selected\)/, 'deleting tasks goes around the one that offers the undo');
    assert.match(functionBody('modules/work/task-parts.tsx', 'useDeleteTask'), /label: t\('action\.undo'\), run: removeTasks\([^]*\)\.undo/, 'deleting tasks offers no undo');

    const pages = readFileSync(join(SRC, 'modules/pages/page-bulk.tsx'), 'utf8');
    assert.doesNotMatch(pages, /applyTo\([^)]*\{ archived: 1 \}\)/, 'archiving pages bypasses the undo');
    assert.match(pages, /remove\('page'[^]*?label: t\('action\.undo'\)[^]*?restore\('page'/, 'deleting pages offers no undo');
  });

  it('leaves the trash one tap away on a phone', () => {
    assert.match(functionBody('Areas.tsx', 'More'), /to="\/settings\?tab=data"/);
    const data = functionBody('modules/operations/routes/settings.tsx', 'DataSettings');
    assert.ok(data.indexOf('<Trash />') < data.indexOf('<AuditLog />'), 'the trash is below the audit log again');
  });
});

// UX-09: a guest's write is refused by the server and rolled back without a word, so it must not be offered.
describe('a write in the teams screen or a project tab', () => {
  const SCREENS: [string, string][] = [
    ['modules/work/routes/teams.tsx', 'Teams'],
    ['modules/planning/cycle-list.tsx', 'Cycles'],
    ['modules/planning/routes/cycle.tsx', 'CyclePage'],
    ['modules/planning/module-list.tsx', 'Modules'],
    ['modules/planning/routes/projects.tsx', 'ProjectPages'],
    ['modules/planning/project-settings.tsx', 'ProjectSettings'],
  ];
  /** Where `canWrite` holds: `{canWrite && …}`, `(canWrite ? …)`, and inside `<fieldset disabled={!canWrite}>`. */
  const guarded = (body: string): [number, number][] => [
    ...[...body.matchAll(/[{(]canWrite (?:&&|\?)/g)].map((match): [number, number] => [match.index!, skip(body, match.index!)]),
    ...[...body.matchAll(/<fieldset disabled=\{!canWrite\}/g)].map((match): [number, number] =>
      [match.index!, body.indexOf('</fieldset>', match.index!)]),
  ];
  // A write, or opening the form that makes one.
  const WRITE = /(?<![\w.])(?:create|update|remove|createPage)\(|\bset(?:Adding|Editing|Importing|Copying)\((?!null|false)/g;
  const writes = SCREENS.flatMap(([file, name]) => {
    const body = functionBody(file, name);
    const spans = guarded(body);
    return [...body.matchAll(WRITE)].map((match) => ({
      where: `${name}: ${body.slice(match.index!, body.indexOf('\n', match.index!)).trim()}`,
      shown: spans.some(([from, to]) => match.index! > from && match.index! < to),
    }));
  });

  it('is found at all — a scanner that matches nothing passes everything', () => {
    assert.ok(writes.length >= 20, `only found ${writes.length} writes, which means the scan is broken`);
  });

  it('is only offered to somebody who may write', () => {
    const blind = writes.filter((write) => !write.shown).map((write) => write.where);
    assert.deepEqual(blind, [], `offered to a guest: ${blind.join('; ')}`);
  });
});

// A module's description had an editor only behind its own page's Edit button; a cycle's is in its sheet.
describe("a module's sheet", () => {
  it("asks what the module is for, as a cycle's does, and saves it", () => {
    const cycle = functionBody('modules/planning/cycle-list.tsx', 'CycleEditor');
    const module = functionBody('modules/planning/module-list.tsx', 'ModuleEditor');
    // The editor is handed in by the route since the tabs left it (see
    // `SettingsSlots`), so each sheet is asked two things: that what it is
    // handed is the markdown editor, and that it writes the description with it.
    for (const sheet of [cycle, module]) assert.match(sheet, /Editor: typeof MarkdownEditor/);
    assert.match(cycle, /<Editor[\s\S]*?form\.description/);
    assert.match(module, /<Editor[^>]*value=\{description\}/);
    assert.match(module, /const fields = \{[^\n]*\bdescription:/);
  });
});
