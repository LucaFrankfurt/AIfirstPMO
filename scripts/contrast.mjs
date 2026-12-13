/**
 * Can every word actually be read — in both themes, on a phone and on a desktop.
 *
 * Colour is the one part of an interface where "it looks fine to me" is worth
 * nothing: the person who picked the grey could read it, and roughly one reader
 * in twenty could not. So this measures rather than looks. For every element
 * that renders text it computes the real background — walking up through
 * transparency and blending as it goes — and the WCAG contrast against it.
 *
 * What it found the first time it ran, all of it there since long before:
 *
 *  - `--fg-muted` at 3.20 on white and 2.88 on a hovered row. That is most of
 *    the secondary text in the app, including tab labels.
 *  - The status colours never re-stepped for dark. Red was 3.06 against the
 *    dark page, green 3.92 — inherited straight from the light theme.
 *  - Avatar initials at a fixed 52% lightness: 6.7:1 on a blue avatar and
 *    1.6:1 on a yellow-green one, from the same line of code.
 *  - White text on `var(--accent)`, which is 5.4 in light and 3.5 in dark.
 *
 * A note for whoever changes this next: `color-mix()` computes to
 * `color(srgb 1 1 1 / .88)`, whose channels run 0..1 rather than 0..255. Read
 * as bytes, white becomes near-black — this probe "found" twenty unreadable
 * headings that way before the parser learned the difference.
 *
 * Prerequisites: a seeded instance on KOLIBRI_URL.
 * Run: node scripts/contrast.mjs
 */
import { chromium, devices } from 'playwright';
import { switchOnMail, openMailboxEditor } from './mail-fixture.mjs';
import { openRuleEditor } from './rule-fixture.mjs';
import { switchOnKnowledge, switchOnSupport } from './support-fixture.mjs';
import { switchOnDecisions } from './ballot-fixture.mjs';
import { switchOnMeetings } from './meeting-fixture.mjs';
import { switchOnIncidents } from './incident-fixture.mjs';
import { switchOnVault } from './vault-fixture.mjs';
import { switchOnProducts } from './catalogue-fixture.mjs';
import { switchOnPlanning } from './planning-fixture.mjs';

const base = process.env.KOLIBRI_URL ?? 'http://localhost:4400';

/**
 * Runs in the page. Returns one line per element under the floor.
 *
 * The floor is WCAG AA: 4.5:1 for body text, 3:1 for large text — 24px, or
 * 18.66px when it is bold.
 */
const PROBE = () => {
  /*
   * Any computed colour, as sRGB bytes — by asking the browser to paint it.
   *
   * This used to pick the digits out of the string, which was right for
   * `rgb()` and needed a special case for `color(srgb …)`, whose channels run
   * 0..1: reading those as bytes turned white into near-black, and the probe
   * "found" twenty unreadable headings that were fine. The palette is OKLCH
   * now, and a computed `oklch(0.22 0.016 278)` read that way is red 0.22,
   * green 0.016, blue 278 — a measurement of nothing that still prints a ratio.
   * A one-pixel canvas converts whatever the browser can draw, in the gamut it
   * draws it in, so there is no format left to forget.
   */
  const pixel = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  pixel.canvas.width = pixel.canvas.height = 1;
  const parse = (c) => {
    if (!c || c === 'transparent') return null;
    pixel.clearRect(0, 0, 1, 1);
    pixel.fillStyle = '#000';
    pixel.fillStyle = c;
    pixel.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = pixel.getImageData(0, 0, 1, 1).data;
    if (a === 0) return null;
    return { r, g, b, a: a / 255 };
  };
  // The parser is the instrument; check it reads known colours before using it.
  for (const [given, want] of [['oklch(1 0 0)', 255], ['rgb(0 0 0)', 0], ['color(srgb 1 1 1)', 255], ['oklch(0 0 0)', 0]]) {
    if (parse(given)?.r !== want) throw new Error(`contrast probe reads ${given} as ${JSON.stringify(parse(given))}`);
  }
  const lum = ({ r, g, b }) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const over = (fg, bg) => ({
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
    a: 1,
  });
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

  const backdrop = (el) => {
    let node = el, acc = null;
    while (node && node !== document.documentElement) {
      const c = parse(getComputedStyle(node).backgroundColor);
      if (c && c.a > 0) { acc = acc ? over(acc, c) : c; if (acc.a >= 0.999) return acc; }
      node = node.parentElement;
    }
    const root = parse(getComputedStyle(document.body).backgroundColor) ?? { r: 255, g: 255, b: 255, a: 1 };
    return acc ? over(acc, root) : root;
  };

  const out = [];
  for (const el of document.querySelectorAll('*')) {
    // Only elements that themselves render text.
    const text = [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim()).map((n) => n.textContent.trim()).join(' ');
    if (!text) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity === 0) continue;
    const box = el.getBoundingClientRect();
    if (box.width < 2 || box.height < 2) continue;
    const fg = parse(cs.color);
    if (!fg || fg.a === 0) continue;
    const bg = backdrop(el);
    const r = ratio(over(fg, bg), bg);
    const size = parseFloat(cs.fontSize);
    const large = size >= 24 || (size >= 18.66 && +cs.fontWeight >= 700);
    const need = large ? 3 : 4.5;
    if (r < need) {
      out.push(`${r.toFixed(2)} (needs ${need}) · ${cs.fontSize} ${cs.color} on ${`rgb(${Math.round(bg.r)} ${Math.round(bg.g)} ${Math.round(bg.b)})`} · <${el.tagName.toLowerCase()} class="${el.className.toString().slice(0, 44)}"> "${text.slice(0, 34)}"`);
    }
  }
  return [...new Set(out)];
};

const MODES = [
  ['desktop light', { viewport: { width: 1400, height: 950 }, colorScheme: 'light' }],
  ['desktop dark', { viewport: { width: 1400, height: 950 }, colorScheme: 'dark' }],
  ['mobile light', { ...devices['iPhone 13'], colorScheme: 'light' }],
  ['mobile dark', { ...devices['iPhone 13'], colorScheme: 'dark' }],
];

const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
let failures = 0;

for (const [label, options] of MODES) {
  const ctx = await browser.newContext(options);
  const page = await ctx.newPage();
  await page.goto(base, { waitUntil: 'networkidle' });

  /*
   * The sign-in screen, before signing in.
   *
   * Every walk in this file used to start by getting past this page, which
   * made it the one screen a stranger sees and the one screen nothing checked.
   * That mattered little while it was a white card; it matters now that it
   * carries a panel whose colours are fixed rather than tokenised — those are
   * not covered by re-stepping a token, so they have to be read off the pixels
   * like everything else.
   *
   * Both modes it can be in: the form as it opens, and the form with the other
   * one showing, because the register side has fields and a hint the sign-in
   * side does not.
   */
  const auth = new Map();
  for (const hit of await page.evaluate(PROBE)) if (!auth.has(hit)) auth.set(hit, '/login');
  const swap = page.locator('.auth-switch').first();
  if (await swap.count()) {
    await swap.click();
    await page.waitForTimeout(300);
    for (const hit of await page.evaluate(PROBE)) if (!auth.has(hit)) auth.set(hit, '/login (register)');
    await page.locator('.auth-switch').first().click();
    await page.waitForTimeout(300);
  }
  if (auth.size) {
    failures += auth.size;
    console.log(`FAIL ${label} /login — ${auth.size} below the floor`);
    for (const [hit, where] of [...auth].sort()) console.log(`       ${hit}\n           ${where}`);
  }

  await page.fill('#email', 'ada@kolibri.dev');
  await page.fill('#password', 'kolibri-demo');
  await page.click('button[type=submit]');
  await page.waitForSelector('.header', { timeout: 20000 });
  await page.keyboard.press('Escape');

  const project = await page.evaluate(async () => {
    const workspace = localStorage.getItem('kolibri.workspace');
    const body = await (await fetch(`/api/workspaces/${workspace}/projects`, { credentials: 'include' })).json();
    return (body.projects ?? body)[0]?.id;
  });

  // Mail is off in a seeded workspace, so its two screens are unreachable
  // rather than merely unchecked. See `mail-fixture.mjs`.
  await switchOnMail(page);
  const { widgetId, conversationId } = await switchOnSupport(page);
  const readerId = await switchOnKnowledge(page);
  await switchOnDecisions(page);
  const meetingId = await switchOnMeetings(page);
  const incidentId = await switchOnIncidents(page);
  await switchOnVault(page);
  await switchOnProducts(page);
  /* The package's roadmap tab: the fixture gave it a target, limitations and a
     linked project, so every row and link the tab can draw is on it. */
  const packageId = await page.evaluate(async () => {
    const workspace = localStorage.getItem('kolibri.workspace');
    const body = await (await fetch(`/api/workspaces/${workspace}/products`, { credentials: 'include' })).json();
    return (body.products ?? body).find((row) => row.kind === 'bundle')?.id;
  });
  if (!packageId) throw new Error('no package to open — the catalogue fixture built none');
  /* And a roadmap topic, whose screen stands where a product's would. */
  const topicId = await page.evaluate(async () => {
    const workspace = localStorage.getItem('kolibri.workspace');
    const body = await (await fetch(`/api/workspaces/${workspace}/products`, { credentials: 'include' })).json();
    return (body.products ?? body).find((row) => row.kind === 'topic')?.id;
  });
  if (!topicId) throw new Error('no topic to open — the catalogue fixture built none');
  const { budgetId, kpiId } = await switchOnPlanning(page);

  /*
   * A screen is a path, or a path and what to do once it has loaded.
   *
   * The second form exists for one screen: the mailbox editor is a fold, and
   * the colours worth reading — a muted host, a status pill, a placeholder —
   * are inside it rather than on the summary line above.
   */
  /*
   * The seeded canvas: a toolbar that has to fit a phone, a plane, boards and
   * pins. The boards' own pages are their author's, drawn in sandboxed frames
   * this check cannot enter; what is checked is the app around them.
   */
  const canvasId = await page.evaluate(async () => {
    const workspace = localStorage.getItem('kolibri.workspace');
    const body = await (await fetch(`/api/workspaces/${workspace}/pages?limit=500`, { credentials: 'include' })).json();
    return (body.pages ?? body.items ?? body).find((row) => row.format === 'canvas')?.id;
  });
  if (!canvasId) throw new Error('no canvas to open — the seed built none');
  // A board on its own: the canvas's toolbar and thread around a page that scrolls.
  const boardPageId = await page.evaluate(async () => {
    const workspace = localStorage.getItem('kolibri.workspace');
    const body = await (await fetch(`/api/workspaces/${workspace}/pages?limit=500`, { credentials: 'include' })).json();
    return (body.pages ?? body.items ?? body).find((row) => row.format === 'board')?.id;
  });
  if (!boardPageId) throw new Error('no board page to open — the seed built none');

  const SCREENS = ['/', '/work', `/projects/${project}`, '/inbox', '/search?q=design', '/chat', '/pages', '/pages/tidy', '/pages/knowledge', `/pages/knowledge/${readerId}`, '/pages/files', `/pages/${canvasId}`, `/pages/${boardPageId}`, '/teams', '/planner',
    '/portfolio', '/settings', '/settings?tab=members', '/settings?tab=data', '/settings?tab=instance',
    '/settings?tab=automation', ['/settings?tab=automation', openRuleEditor],
    '/mail', ['/settings?tab=mailboxes', openMailboxEditor],
    '/support', `/support/${conversationId}`, '/settings?tab=widgets', `/w/${widgetId}`, '/decisions', '/meetings', `/meetings/${meetingId}`, '/incidents', `/incidents/${incidentId}`, '/testing', '/secrets',
    // Behind the products switch, and reached only because the fixture above
    // turned it on. The catalogue is the widest table here and the simulation
    // tab the densest form; between them they carry every rule these checks
    // have.
    '/products', '/products?tab=promotions', '/roadmap', `/products/${packageId}?tab=roadmap`, `/roadmap/${topicId}`,
    // Behind the budget, kpi, infrastructure and time switches; see `planning-fixture.mjs`.
    '/budgets', `/budgets/${budgetId}`, '/kpis', `/kpis/${kpiId}`, '/infrastructure', '/timesheet', '/guide', '/design',
    // Last of the screens on purpose: its tiles come from the areas above, so it
    // is visited once those switches are on and have something to show.
    '/dashboard'];

  const found = new Map();
  for (const screen of SCREENS) {
    const [path, prepare] = Array.isArray(screen) ? screen : [screen];
    await page.goto(base + path, { waitUntil: 'networkidle' });
    await page.keyboard.press('Escape');
    if (prepare) await prepare(page);
    await page.waitForTimeout(350);
    for (const hit of await page.evaluate(PROBE)) if (!found.has(hit)) found.set(hit, path);
  }

  if (found.size) {
    failures += found.size;
    console.log(`FAIL ${label} — ${found.size} below the floor`);
    for (const [hit, where] of [...found].sort()) console.log(`       ${hit}\n           ${where}`);
  } else {
    console.log(`OK   ${label}`);
  }
  await ctx.close();
}

await browser.close();
console.log(failures ? `\n${failures} unreadable place(s)` : '\nevery word clears the contrast floor, in both themes, on both sizes');
process.exit(failures ? 1 : 0);
