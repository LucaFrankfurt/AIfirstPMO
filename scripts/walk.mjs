/**
 * Signing in, switching the optional features on, and the list of screens.
 *
 * Extracted because two checks walk the same app: `responsive.mjs` asks whether
 * every screen holds together at every width, and `menus.mjs` asks whether the
 * menus on it fit. Written twice, the two lists would have drifted the first
 * time somebody added a screen — and the one that is never updated is the one
 * that silently stops checking the new thing.
 *
 * The fixtures are not optional furniture. Mail, decisions, meetings, the vault,
 * the catalogue, budgets, KPIs, the infrastructure register and the timesheet
 * are switched off in a seeded workspace, so without them those screens do not
 * merely go unchecked: they do not exist.
 */
import { switchOnMail, openMailboxEditor } from './mail-fixture.mjs';
import { openRuleEditor } from './rule-fixture.mjs';
import { switchOnKnowledge, switchOnSupport } from './support-fixture.mjs';
import { switchOnDecisions } from './ballot-fixture.mjs';
import { switchOnMeetings } from './meeting-fixture.mjs';
import { switchOnIncidents } from './incident-fixture.mjs';
import { switchOnVault } from './vault-fixture.mjs';
import { switchOnProducts } from './catalogue-fixture.mjs';
import { switchOnPlanning } from './planning-fixture.mjs';

/**
 * Show a project's tasks in one layout, whatever the last visit left behind.
 *
 * The layout is remembered per device (`kolibri.view.<project>`), so a screen
 * that switched to the board would leave every later visit to the project on
 * the board as well — and `check:menus` walks this list once per window. So
 * both project screens say which layout they mean, rather than the second one
 * depending on the order of the list.
 */
const showLayout = (layout) => async (page) => {
  await page.evaluate((layout) => {
    localStorage.setItem(`kolibri.view.${location.pathname.split('/')[2]}`, JSON.stringify({ layout }));
  }, layout);
  await page.reload({ waitUntil: 'networkidle' });
  await page.keyboard.press('Escape');
  if (layout === 'board') await page.waitForSelector('.board-column', { timeout: 5000 });
};

/**
 * A project for invited people only, with everybody in it who can be.
 *
 * Its settings have a list no open project has: a face, a name, what somebody is
 * in it and a button on one line, and a sentence under the names that have no
 * button. Made once, however many checks walk the same server.
 */
const privateProject = (page) => page.evaluate(async () => {
  const workspace = localStorage.getItem('kolibri.workspace');
  const at = `/api/workspaces/${workspace}`;
  const json = async (path, body) => (await fetch(path, body
    ? { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
    : { credentials: 'include' })).json();
  const name = 'Only for invited people';
  const there = (await json(`${at}/projects`)).find((row) => row.name === name);
  if (there) return there.id;
  const { id } = await json(`${at}/projects`, { name, visibility: 'private' });
  for (const { user_id } of await json(`${at}/members`)) await json(`${at}/project-members`, { project_id: id, user_id });
  return id;
});

/** Sign in, switch everything on, and say what there is to walk. */
export async function walkable(page, base) {
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.fill('#email', 'ada@kolibri.dev');
  await page.fill('#password', 'kolibri-demo');
  await page.click('button[type=submit]');
  await page.waitForSelector('.sidebar', { timeout: 15000 });
  await page.keyboard.press('Escape');

  const project = await page.evaluate(async () => {
    const workspace = localStorage.getItem('kolibri.workspace');
    const body = await (await fetch(`/api/workspaces/${workspace}/projects`, { credentials: 'include' })).json();
    return (body.projects ?? body).find((row) => row.visibility !== 'private')?.id;
  });

  // Mail is off in a seeded workspace, so its two screens are not merely
  // unchecked without this — they do not exist. See `mail-fixture.mjs`.
  await switchOnMail(page);
  const { widgetId, conversationId } = await switchOnSupport(page);
  const readerId = await switchOnKnowledge(page);
  await switchOnDecisions(page);
  const meetingId = await switchOnMeetings(page);
  const incidentId = await switchOnIncidents(page);
  await switchOnVault(page);
  await switchOnProducts(page);
  const { budgetId, kpiId } = await switchOnPlanning(page);
  // After the fixtures, which each take a project out of the list for their own.
  const closedProject = await privateProject(page);

  /*
   * A product to open, because `/products` alone was never enough.
   *
   * The list is one table; the *detail* is four more — prices, costs, parts and
   * the people on it — and each carries the column you act from. None of them
   * had ever been walked at any width, which is how six tables shipped with
   * their Edit and Delete buttons cut off on a phone and every check still
   * green. A screen nobody measures is a screen nobody has checked.
   */
  const productId = await page.evaluate(async () => {
    const workspace = localStorage.getItem('kolibri.workspace');
    const body = await (await fetch(`/api/workspaces/${workspace}/products`, { credentials: 'include' })).json();
    // A product rather than the first row: a roadmap topic is a row too, and
    // has no prices or costs tab to walk.
    return (body.products ?? body).find((row) => row.kind !== 'topic')?.id;
  });
  if (!productId) throw new Error('no product to open — the catalogue fixture found nothing to walk');

  /* The package is a different product from the first one, and its own tab: the
     parts table plus the per-period comparison, which only renders for a package
     billed more than one way. See `catalogue-fixture.mjs`. */
  const packageId = await page.evaluate(async () => {
    const workspace = localStorage.getItem('kolibri.workspace');
    const body = await (await fetch(`/api/workspaces/${workspace}/products`, { credentials: 'include' })).json();
    return (body.products ?? body).find((row) => row.kind === 'bundle')?.id;
  });
  if (!packageId) throw new Error('no package to open — the catalogue fixture built none');

  /* A roadmap topic, whose screen stands where a product's would and has none
     of its tabs: a hint, a description, the roadmap and the convert button. */
  const topicId = await page.evaluate(async () => {
    const workspace = localStorage.getItem('kolibri.workspace');
    const body = await (await fetch(`/api/workspaces/${workspace}/products`, { credentials: 'include' })).json();
    return (body.products ?? body).find((row) => row.kind === 'topic')?.id;
  });
  if (!topicId) throw new Error('no topic to open — the catalogue fixture built none');

  /*
   * A page to open, because the *detail* is the screen that grew an aside.
   *
   * From 1280px the tree sits beside the text, which is a flex row holding a
   * fixed column and a measured one — and the whole promise of it is that the
   * reading column is not narrowed to make room. That promise is a width
   * question, so it belongs to this script rather than to a walkthrough that
   * only ever opens one size.
   */
  const pageId = await page.evaluate(async () => {
    const workspace = localStorage.getItem('kolibri.workspace');
    const body = await (await fetch(`/api/workspaces/${workspace}/pages`, { credentials: 'include' })).json();
    return (body.pages ?? body)[0]?.id;
  });
  if (!pageId) throw new Error('no page to open — the seed built none');

  /*
   * A canvas, because it is the one page that is not a column of text: a plane
   * that has to fill whatever height the screen has, a toolbar that has to fit
   * a phone, and boards drawn in frames whose own contrast is the author's.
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

  const SCREENS = [
    ['my work', '/'],
    ['project', `/projects/${project}`, showLayout('list')],
    /*
     * The board, which no check that measures had opened: a project opens on
     * its list, and that is what they walked. The smoke walkthrough opens the
     * board, at one size, and asks only whether it has columns. It is the one
     * screen that is not a page scrolling in `#content` but a box filling it,
     * holding scrollers of its own — and that is where it came apart. Its
     * height was the window's rather than `#content`'s, 28px too tall above a
     * phone's tab bar; and the hidden word on a card's date ("Overdue",
     * "Today") escaped the column's list and stretched `#content` to the foot
     * of the longest column, so scrolling a column to its end lifted the whole
     * board out of the window.
     */
    ['project: board', `/projects/${project}`, showLayout('board')],
    // The last tab of the widest strip: where the active one goes off the end.
    ['project: settings', `/projects/${project}?tab=settings`],
    // The people of a private project, which an open one says in one sentence.
    ['project: private, settings', `/projects/${closedProject}?tab=settings`],
    ['all work', '/work'],
    ['inbox', '/inbox'],
    ['search', '/search?q=design'],
    ['chat', '/chat'],
    ['pages', '/pages'],
    // Four counts in a row, a path beside every title, and a bar that may be up:
    // the densest row this wiki draws, and the one most likely to come apart.
    ['pages: tidying up', '/pages/tidy'],
    ['pages: every file', '/pages/files'],
    ['pages: public knowledge base', '/pages/knowledge'],
    // The chart hangs on a phone and stands in columns on a laptop: two layouts, and boxes that hold any title.
    ['pages: what a widget reads', `/pages/knowledge/${readerId}`],
    ['page', `/pages/${pageId}`],
    ['canvas', `/pages/${canvasId}`],
    ['board page', `/pages/${boardPageId}`],
    ['teams', '/teams'],
    ['planner', '/planner'],
    ['portfolio', '/portfolio'],
    ['projects', '/projects'],
    ['settings', '/settings'],
    ['settings: members', '/settings?tab=members'],
    ['settings: data', '/settings?tab=data'],
    ['settings: server', '/settings?tab=instance'],
    ['settings: rules', '/settings?tab=automation'],
    ['settings: a rule', '/settings?tab=automation', openRuleEditor],
    // Behind the mail switch, and reached only because the fixture above turned
    // it on. The third entry is what to do once the screen has loaded: the
    // mailbox editor is a fold, and the row that came apart at 900px — a
    // `<select>` growing to "STARTTLS (143)" and squeezing the host field to two
    // pixels — is inside it. Checking the closed summary would have proved
    // nothing about the thing that broke.
    ['mail', '/mail'],
    ['settings: mailboxes', '/settings?tab=mailboxes', openMailboxEditor],
    // Behind the support switch, reached only because the fixture above turned
    // it on: the inbox, one conversation in it, the widgets tab, and the page a
    // visitor sees inside the iframe — the one screen here a stranger reads.
    ['support', '/support'],
    ['support: conversation', `/support/${conversationId}`],
    ['settings: widgets', '/settings?tab=widgets'],
    ['widget: visitor window', `/w/${widgetId}`],
    // Behind the decisions switch, and reached only because the fixture above
    // turned it on. The ballot is a row that has to hold a mark, a label that can
    // wrap, and a count — at 340px, where a label of any length is the thing that
    // pushes the count off the edge.
    // Behind the products switch, and reached only because the fixture above
    // turned it on. The catalogue is the widest table in the app — a name, a
    // chip, a price, a cost, a margin, a break-even and a standing pill — which
    // at 340px is the case that decides which columns survive and which fold.
    ['products', '/products'],
    // The packages, which are the catalogue's other half: same table, two more
    // columns, and the rows that carry the most chips.
    ['products: packages', '/products?tab=packages'],
    // And the densest form anywhere here: six numeric fields in one row, which
    // is where a `field-row` either wraps or squeezes each box to nothing.
    ['products: simulation', '/products?tab=scenarios'],
    // The vocabulary, whose two widest columns are lists of product names that
    // grow with the catalogue rather than with the design.
    ['products: capabilities', '/products?tab=capabilities'],
    // The two detail tabs that carry rows *and* the column you act from. Prices
    // is the widest of them — a name, a kind, an amount, a threshold, a period,
    // a term and a window before the buttons even start.
    ['product: prices', `/products/${productId}?tab=prices`],
    ['product: costs', `/products/${productId}?tab=costs`],
    // The package tab, whose per-period table compares one billing period at a
    // time — four money columns, two of which a phone drops.
    ['product: package', `/products/${packageId}?tab=package`],
    // The roadmap: cards in lanes, each with a ladder, two sales chips beside a
    // target sentence, and a timeline whose quarter columns have to hold at
    // 340px. The package is the product with a target and limitations on it.
    ['roadmap', '/roadmap'],
    ['product: roadmap', `/products/${packageId}?tab=roadmap`],
    ['roadmap: topic', `/roadmap/${topicId}`],
    // The dashboard: a tile from each area that is switched on, two to a row on
    // a laptop, one on a phone, each with a heading, an area and a link.
    ['dashboard', '/dashboard'],
    ['decisions', '/decisions'],
    // Behind the meetings switch. The detail is the screen worth the width: a
    // numbered point with a title, a status select and a menu on one row, and
    // project chips that wrap under it — at 340px that row is the one that
    // decides whether the select squeezes the title to nothing.
    ['meetings', '/meetings'],
    ['meeting', `/meetings/${meetingId}`],
    // Behind the incidents switch. The detail carries a status select in the
    // header, four stat tiles, a timeline and a composer whose three selects
    // and a button share one row — the row that decides 340px.
    ['incidents', '/incidents'],
    ['incident', `/incidents/${incidentId}`],
    ['testing', '/testing'],
    // Behind the secrets switch, and the widest row on any screen: a name, an
    // environment, a strength pill, a rotation state and two icon buttons, which
    // at 340px is the case that decides whether a table folds or overflows.
    ['secrets', '/secrets'],
    // Behind the budget, kpi, infrastructure and time switches; see `planning-fixture.mjs`.
    ['budgets', '/budgets'],
    ['budget', `/budgets/${budgetId}`],
    ['kpis', '/kpis'],
    ['kpi', `/kpis/${kpiId}`],
    ['infrastructure', '/infrastructure'],
    ['timesheet', '/timesheet'],
    ['guide', '/guide'],
    // Every primitive in every state, so a button is measured even where no
    // screen in the seed happens to use that variant.
    ['design catalogue', '/design'],
  ];

  return SCREENS;
}
