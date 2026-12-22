/**
 * Can a phone get there?
 *
 * This reads the source rather than running it, for the same reason
 * `forms.test.ts` does: the failure is invisible at runtime. Nothing throws,
 * no route 404s, the screen renders perfectly if you type the address — there
 * is simply no link to it on the device most people are holding.
 *
 * It has happened twice. Chat was desktop-only for a while. Then budgets, the
 * timesheet and the infrastructure register shipped, were switched on in a
 * real workspace, appeared in the sidebar, and were reported missing from the
 * phone the same day — because the sidebar and the "More" screen were two
 * hand-written lists of JSX and only one of them had been remembered.
 *
 * So `kernel/design-system/nav.ts` holds the set, one component draws it on
 * every surface, and this test holds the line: every top-level route the router
 * registers is either in that list or named below with the reason it is reached
 * some other way. Adding a screen without a way to it now fails here rather
 * than in somebody's hand.
 *
 * The second half of this file asks the mirror question, and it was added
 * because the answer was no six times over. A project, a cycle, a milestone, a
 * KPI, a budget and a page could each be opened from a link, a search result or
 * a bookmark, and none of them said where it sat or offered a way back to its
 * list — the only route out was the sidebar, which on a phone means opening the
 * menu to leave a document. Six screens with one gap is a missing piece of
 * furniture rather than six oversights, so there is a `Trail` now, and this is
 * what keeps the seventh screen from shipping without one.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { AREAS, areaOf, DESTINATIONS, enabled } from '../src/kernel/design-system/nav.ts';

const src = (file: string): string =>
  readFileSync(new URL(`../src/${file}`, import.meta.url).pathname, 'utf8');

/**
 * Routes reached some other way, each with the way written down.
 *
 * A short list on purpose. "It is linked from somewhere" is the excuse that
 * lets the next screen through, so an entry here has to name the somewhere.
 */
const REACHED_ELSEWHERE: Record<string, string> = {
  '/projects': 'the guide links to it twice; the Projects area lists the projects themselves',
  '/projects/new': 'the account screen, and the + beside the projects heading in the Projects area',
  '/search': 'the magnifier in a phone\'s header, and the palette\'s last row, which carries the words over',
  '/more': 'the face in the header of Today on a phone; from 600px the same things are behind the face in the rail',
  '/settings/*': 'the account screen on a phone and the account menu everywhere else',
  '/pages/new': 'a `[[link]]` to a page nobody has written, and the wiki index’s list of those',
  '/pages/tidy': 'a button in the wiki index’s header, which carries the count of what it would say',
  '/pages/knowledge': 'a button in the wiki index’s header, beside the one to the tidying screen',
  '/pages/files': 'a button in the wiki index’s header, beside the one to the public knowledge base',
  '/design': 'its address only: the catalogue of primitives the browser checks walk, for whoever changes one',
};

/**
 * Detail screens that get out some other way, each with the way written down.
 *
 * The same rule as `REACHED_ELSEWHERE` above: an entry has to name the
 * somewhere, because "it is reachable somehow" is the excuse that lets the next
 * dead end through.
 */
const LEAVES_ELSEWHERE: Record<string, string> = {
  '/chat/:id': 'a back arrow in its own header, and from 900px the channel list is beside it',
  '/support/:id': 'the chat\'s layout: a back arrow in its own header, and from 900px the conversation list is beside it',
  '/t/:id': 'a sheet over whatever you were reading, closed rather than navigated away from',
  '/area/:area': 'the bottom bar, which is under it the whole time and which it was opened from',
  '/pages/new': 'never rendered — it creates the page and redirects in an effect',
  '/invite/:code': 'signed out, where there is nowhere else to be',
};

/** Every `<Route path="/x/:id" element={<Component />}>` the router registers. */
function details(): { path: string; component: string }[] {
  return [...src('App.tsx').matchAll(/<Route\s+path="([^"]*\/(?::\w+|new))"\s+element=\{<(\w+)/g)]
    .map((match) => ({ path: match[1], component: match[2] }));
}

/**
 * The file a route component comes from.
 *
 * Two shapes, because the router uses both: a plain import for the screens the
 * first paint needs, and `lazy(() => import(…))` for the ones behind a feature
 * switch. Looking for only the first is how this test spent its first run
 * insisting that `App.tsx` does not import `KpiDetail`.
 */
function fileOf(component: string): string {
  const app = src('App.tsx');
  const lazily = new RegExp(`const ${component} = lazy\\(\\(\\) => import\\('\\./([^']+)'`).exec(app);
  const plainly = new RegExp(`import \\{[^}]*\\b${component}\\b[^}]*\\} from '\\./([^']+)'`).exec(app);
  const found = lazily ?? plainly;
  assert.ok(found, `App.tsx does not import ${component}`);
  return `${found![1]}.tsx`;
}

/** Every `path="…"` the signed-in router registers. */
function routes(): string[] {
  const app = src('App.tsx');
  return [...app.matchAll(/<Route\s+path="([^"]+)"/g)]
    .map((match) => match[1])
    .filter((path) => path !== '*' && !path.includes(':'));
}

/** One component's source, from its name to the brace that closes it. */
function functionSource(file: string, name: string): string {
  const body = src(file);
  const at = body.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `${name} is no longer in ${file}`);
  return body.slice(at, body.indexOf('\n}\n', at));
}

describe('every screen has a way to it', () => {
  it('finds the router, so a rename cannot make this test vacuous', () => {
    const found = routes();
    assert.ok(found.length > 10, `expected the route table, found ${found.length} paths`);
    assert.ok(found.includes('/budgets'), 'expected /budgets among the routes');
  });

  it('reaches every top-level route from the phone', () => {
    const linked = new Set(DESTINATIONS.map((item) => item.to));
    const orphans = routes().filter((path) => !linked.has(path) && !(path in REACHED_ELSEWHERE));
    assert.deepEqual(
      orphans,
      [],
      `no link on a phone to: ${orphans.join(', ')}. Add it to DESTINATIONS in `
      + 'kernel/design-system/nav.ts, which every navigation draws, or to REACHED_ELSEWHERE '
      + 'in this test, with the way it is reached.',
    );
    const listed = new Set(routes());
    for (const { to } of DESTINATIONS) assert.ok(listed.has(to), `nav.ts lists ${to}, which the router does not have`);
  });

  it('says a true thing about each route it lets through', () => {
    // The reason a route is on the list above is a claim about another file.
    // These four were, and had stopped being true once already.
    assert.match(src('modules/work/new-task.tsx'), /to="\/search"/, 'the magnifier no longer opens /search');
    assert.match(src('modules/work/new-task.tsx') + src('modules/work/routes/personal.tsx'), /to="\/more"/, 'nothing opens the account screen');
    for (const to of ['/settings', '/projects/new']) {
      assert.match(src('Areas.tsx'), new RegExp(`to="${to}"`), `the account screen no longer links ${to}`);
    }
  });

  it('puts every destination in an area, and leaves no area empty', () => {
    const ids = AREAS.map((area) => area.id);
    for (const item of DESTINATIONS) assert.ok(ids.includes(item.area), `${item.to} is in no area`);
    // With every switch off: an area that is empty then has no button, and a
    // bar with four buttons is a different bar for no reason anybody can see.
    const least = enabled(DESTINATIONS, () => false, 1);
    const bare = AREAS.filter((area) => !least.some((item) => item.area === area.id)).map((area) => area.id);
    assert.deepEqual(bare, ['business'], 'only Business is made of switches');
    // Five, because a phone's bar holds five words side by side in German.
    assert.ok(AREAS.length <= 5, 'the bottom bar has room for five');
  });

  it('gives each area and each destination a drawing of its own', () => {
    for (const set of [AREAS, DESTINATIONS]) {
      const icons = set.map((item) => item.icon);
      assert.deepEqual(icons.filter((icon, at) => icons.indexOf(icon) !== at), []);
    }
  });

  it('knows which area a screen is in, below its places as well as on them', () => {
    assert.equal(areaOf('/'), 'today');
    assert.equal(areaOf('/budgets/b1'), 'business');
    assert.equal(areaOf('/projects/p1'), 'projects');
    assert.equal(areaOf('/cycles/c1'), 'projects');
    assert.equal(areaOf('/area/library'), 'library');
    assert.equal(areaOf('/settings'), undefined);
    // `/` is a prefix of everything and the parent of nothing.
    assert.equal(areaOf('/nowhere'), undefined);
  });

  it('draws the shared list on every surface rather than repeating it', () => {
    // The rail's panel, the panel that opens over a narrower window and the
    // screen a phone gets are the same component. What none of them may do is
    // decide for itself what is in the app.
    assert.match(src('Areas.tsx'), /enabled\(DESTINATIONS, has, projects\)/, 'Areas.tsx should draw DESTINATIONS');
    assert.match(src('AppShell.tsx'), /<AreaPlaces\b/, 'the panel should be AreaPlaces');
    const shell = src('AppShell.tsx');
    assert.equal([...shell.matchAll(/\bareas\.map\(/g)].length, 2, 'the rail and the bottom bar both draw the areas');
  });

  it('offers every destination in the ⌘K palette too', () => {
    // UX-06: the palette knew seven hand-written places and none of the modules.
    const body = src('CommandPalette.tsx');
    assert.match(body, /enabled\(DESTINATIONS, has/, 'CommandPalette.tsx should render DESTINATIONS from nav.ts');
    for (const { to } of DESTINATIONS) {
      assert.ok(!body.includes(`'${to}'`), `CommandPalette.tsx hard-codes ${to}; it is in nav.ts, render it from there`);
    }
  });

  it('lists the places above the project tree, so a long project list cannot push them off screen', () => {
    // UI-01: Portfolio and the planning modules sat below the projects, one row lower per project.
    const body = functionSource('Areas.tsx', 'AreaPlaces');
    assert.ok(body.indexOf('places.map(') < body.indexOf('<ProjectTree'), 'the places are drawn below the project tree');
  });

  it('does not hard-code a destination that the list already carries', () => {
    /*
     * The regression this file exists for, stated directly: a `to="/budgets"`
     * typed into one navigation and not the other. Anything in the shared list
     * has to come *from* the shared list on every surface.
     */
    for (const file of ['AppShell.tsx', 'Areas.tsx']) {
      const body = src(file);
      for (const { to } of DESTINATIONS) {
        assert.ok(
          !new RegExp(`Link\\b[^>]*to="${to}"`).test(body),
          `${file} hard-codes a link to ${to}; it is in kernel/design-system/nav.ts and every navigation draws that`,
        );
      }
    }
  });
});

/**
 * Can it get back?
 *
 * Asserted over the source for the same reason as everything above: a detail
 * screen with no way out renders perfectly, throws nothing, and is only found
 * by somebody stuck on it. The check is coarse on purpose — that the file
 * renders a trail at all, in its header or above its text — because the alternative is asserting about JSX
 * structure, which breaks on every refactor and teaches people to delete the
 * test rather than fix the screen.
 */
describe('every detail screen has a way back', () => {
  it('finds the detail routes, so a rename cannot make this vacuous', () => {
    const found = details().map((one) => one.path);
    assert.ok(found.length > 4, `expected the detail routes, found ${found.join(', ')}`);
    assert.ok(found.includes('/pages/:id'), 'expected /pages/:id among them');
  });

  it('draws a trail on each of them', () => {
    const missing = details()
      .filter((one) => !(one.path in LEAVES_ELSEWHERE))
      .filter((one) => !/<Trail\b|\btrail=\{/.test(src(fileOf(one.component))))
      .map((one) => `${one.path} (${one.component})`);
    assert.deepEqual(
      missing,
      [],
      `no way back from: ${missing.join(', ')}. Give its Header a \`trail\`, or render a <Trail> from `
      + 'kernel/design-system/chrome, or add the route to LEAVES_ELSEWHERE in this test '
      + 'with the way it is left.',
    );
  });

  it('offers the way out on the screen for a thing that is gone, too', () => {
    // A deleted project, cycle, milestone, KPI, budget or page still opens from
    // a bookmark or somebody else's link, and every one of those screens was a
    // dead end: an emoji, a sentence, and nothing to press.
    for (const { path, component } of details()) {
      if (path in LEAVES_ELSEWHERE) continue;
      const source = src(fileOf(component));
      const notFound = [...source.matchAll(/<Empty\b[\s\S]{0,400}?\/>/g)]
        .filter((match) => /🕳️|notFound|\.gone/.test(match[0]));
      assert.ok(notFound.length, `${component} has no "it is gone" screen to check`);
      for (const match of notFound) {
        assert.match(match[0], /action=/, `${component}: an empty screen for a missing thing needs a way out`);
      }
    }
  });
});
