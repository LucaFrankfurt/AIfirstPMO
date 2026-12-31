/**
 * Browser smoke test: signs in, walks the main screens, creates a task and
 * checks that it survived a round trip — then does it again on a phone-sized
 * viewport and with the network switched off.
 *
 * Set KOLIBRI_LOCALE to `de` or `fr` to walk the same path through that
 * interface; the labels below are the only thing that changes, which is the
 * point of the run — a missing translation shows up as a selector that no
 * longer matches.
 *
 * Prerequisites: a seeded instance on KOLIBRI_URL and `npx playwright install chromium`.
 * Run: node scripts/smoke.mjs
 */
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { switchOnAssistant, switchOnKnowledge, switchOnSupport } from './support-fixture.mjs';
import { switchOnProducts } from './catalogue-fixture.mjs';
/**
 * The two figures TODO.md quotes about the guide.
 *
 * They live here because this is the only place that can count them — both are
 * what a browser renders rather than what the source lists, and the two
 * disagree. Change the guide, watch this fail, and change the sentence in
 * TODO.md that says the same number. `scripts/figures.mjs` does this job for
 * every figure that can be counted without a browser.
 */
const GUIDE = { steps: 41, nodes: 24 };

const base = process.env.KOLIBRI_URL ?? 'http://localhost:4400';
const locale = process.env.KOLIBRI_LOCALE ?? 'en';
const shots = process.env.KOLIBRI_SHOT_DIR ?? (locale === 'en' ? '/tmp/shots' : `/tmp/shots-${locale}`);

/**
 * Only the strings the walkthrough clicks on — not a second catalogue.
 *
 * And only the ones it *still* clicks on. Three entries outlived their steps
 * here — `edit` went when the mailbox row started being found by its address —
 * and nothing catches that: `noUnusedLocals` does not look inside an object,
 * so a dead label is invisible to every check in this repository. Whoever
 * stops using one should take it out; `LABELS[kind]` below is the only place
 * that reads a key it does not spell, and it reads `cycle` and `module`.
 */
const LABELS = {
  en: {
    invite: 'Invite somebody', takeOut: /^Take out/, peopleTitle: 'People',
    deleteWord: 'Delete', newRule: 'New rule', ruleStarter: /Whoever starts/, ruleTry: /Try it/, ruleDeleted: /Deleted lately/, newButton: 'New button', buttonStarter: /^Accept/,
    allWork: 'All work', tableLayout: 'Table', nextTask: 'Next task', sendBack: 'Send back', filterTypo: /priority/, callsList: 'Calls',
    board: 'Board', newTask: 'New task', createTask: 'Create task', pages: 'Pages',
    guide: 'Guide', welcome: 'Welcome', log: 'Log',
    newChannel: 'New channel', createChannel: 'Create channel', send: 'Send',
    findPerson: 'Find somebody', preview: 'Preview', write: 'Write',
    createProject: 'Create project', save: 'Save',
    ruleSetUp: 'Set up a rule', ruleChange: 'Change the rule', ruleOn: /Available for 90 days/,
    addToProduct: 'Add to a product', hiddenTitle: 'Hidden from the roadmap', outOfScope: 'Out of scope',
    showHidden: /^Show \d+ hidden$/, unhide: 'Show on the roadmap again', hideFromRoadmap: 'Hide from the roadmap',
    hiddenAuto: 'automatically', historyAutomatic: 'Automatically', layoutCards: 'Cards', layoutTable: 'Table', layoutOverview: 'Overview',
    filters: /^Filter/, topic: 'Topic', done: 'Done', views: 'Saved views', viewSaveNew: 'Save as a new view…', viewLeave: 'Leave the saved view',
    shownOf: /^(\d+) of (\d+) shown$/,
    chooseTiles: 'Choose tiles', tileMine: 'My open tasks', tileOverdue: 'My overdue tasks', tilesReset: 'Back to the standard tiles', tileSetUp: 'Set up: ', tileWide: 'Across the full width on a wide screen', editStandard: 'Edit the standard for everybody', removeForAll: 'Remove the standard for everybody', publishStandard: 'Publish for everybody',
    taskLabels: 'Labels',
    taskParent: 'Parent',
    reviewSection: 'AI review', reviewFeature: 'AI assistance',
    filter: 'Filter', module: 'Module', cycle: 'Cycle', planTab: 'Plan', projectsArea: 'Projects', libraryArea: 'Library', moreFields: 'More fields',
    cancel: 'Cancel', confirmTitle: 'Are you sure?', moreActions: 'More actions', viewMenu: 'View', onCards: 'Show on cards', tasksTab: 'Tasks',
    modulesTab: 'Modules', newModule: 'New module',
    plannerWeeks: 'Weeks', plannerLimit: 'Comfortable at once',
    assignees: 'Assignees', filterBox: 'Filter…', finishTask: 'Finish task', addColumn: 'Add column', rejected: 'Rejected',
    columnMenu: 'Column', moveLeft: 'Move left', moveRight: 'Move right',
    renameColumn: 'Rename', columnName: 'Column name', deleteColumn: 'Delete column',
    deleteAndMove: 'Move and delete', undo: 'Undo',
    addSubtask: 'Add a sub-task',
    moveToProject: 'Move to project', priority: 'Priority', selectRow: 'Select this task', list: 'List',
    mailFeature: 'Connected mailboxes', mailboxesTab: 'Mailboxes',
    comment: 'Comment', editComment: 'Edit this comment', edited: 'edited',
    tidy: 'Tidy up', findPage: 'Find a page by title', selectPages: 'Select pages',
    archive: 'Archive', duplicateTitles: 'Two pages, one title',
    bulkOrganise: 'Organise', unarchive: 'Unarchive', filterPages: 'Filter by label', statusDrawer: 'Status', bulkStatusDrawer: 'Set the status',
    edit: 'Edit', deleteTask: 'Delete task', confirmDelete: 'Delete',
    assigneeDrawer: 'Assignee', unassigned: 'Unassigned', clearFilters: 'Clear all filters',
    useTemplate: 'Use', fromTemplate: 'From template', withSubtask: /and its sub-task/, copyProject: 'Copy this project', copyName: / \(copy\)$/,
    supportResolve: 'Resolve', supportWaiting: 'Waiting', supportMakeTask: 'Make a task', visitorDone: 'Mark as resolved',
    notQuite: 'Not quite', somethingMissing: 'Something is missing', saidMissing: 'Something is still missing.', ratedMissing: 'Something was missing, says the visitor',
    youAreOn: 'You are on: ', openForm: 'Open the form', formOpen: 'The form is open.', writtenOn: 'Written on: ', openedInApp: 'Form opened: ', noteToTeam: 'Note to the team', giveFact: 'Let the assistant answer with this',
  },
  de: {
    invite: 'Jemanden einladen', takeOut: /^Herausnehmen/, peopleTitle: 'Personen',
    deleteWord: 'Löschen', newRule: 'Neue Regel', ruleStarter: /Wer anfängt/, ruleTry: /ausprobieren/, ruleDeleted: /Zuletzt gelöscht/, newButton: 'Neuer Knopf', buttonStarter: /^Annehmen/,
    allWork: 'Alle Aufgaben', tableLayout: 'Tabelle', nextTask: 'Nächste Aufgabe', sendBack: 'Zurückschicken', filterTypo: /priority|Priorität/, callsList: 'Aufrufe',
    board: 'Board', newTask: 'Neue Aufgabe', createTask: 'Aufgabe anlegen', pages: 'Seiten',
    guide: 'Anleitung', welcome: 'Willkommen', log: 'Protokoll',
    newChannel: 'Neuer Kanal', createChannel: 'Kanal anlegen', send: 'Senden',
    findPerson: 'Jemanden suchen', preview: 'Vorschau', write: 'Schreiben',
    createProject: 'Projekt anlegen', save: 'Speichern',
    ruleSetUp: 'Regel einrichten', ruleChange: 'Regel ändern', ruleOn: /Nach 90 Tagen/,
    addToProduct: 'Zu Produkt hinzufügen', hiddenTitle: 'Von der Roadmap ausgeblendet', outOfScope: 'Out of Scope',
    showHidden: /^\d+ ausgeblendete?s? zeigen$/, unhide: 'Wieder auf der Roadmap zeigen', hideFromRoadmap: 'Von der Roadmap ausblenden',
    hiddenAuto: 'automatisch', historyAutomatic: 'Automatisch', layoutCards: 'Karten', layoutTable: 'Tabelle', layoutOverview: 'Übersicht',
    filters: /^Filter/, topic: 'Thema', done: 'Fertig', views: 'Gespeicherte Ansichten', viewSaveNew: 'Als neue Ansicht speichern…', viewLeave: 'Gespeicherte Ansicht verlassen',
    shownOf: /^(\d+) von (\d+) angezeigt$/,
    chooseTiles: 'Kacheln wählen', tileMine: 'Meine offenen Aufgaben', tileOverdue: 'Meine überfälligen Aufgaben', tilesReset: 'Zurück zu den Standardkacheln', tileSetUp: 'Einstellen: ', tileWide: 'Auf breiten Bildschirmen über die ganze Breite', editStandard: 'Standard für alle bearbeiten', removeForAll: 'Standard für alle entfernen', publishStandard: 'Für alle veröffentlichen',
    taskLabels: 'Labels',
    taskParent: 'Übergeordnet',
    reviewSection: 'KI-Review', reviewFeature: 'KI-Unterstützung',
    filter: 'Filter', module: 'Modul', cycle: 'Zyklus', planTab: 'Planung', projectsArea: 'Projekte', libraryArea: 'Wissen', moreFields: 'Weitere Felder',
    cancel: 'Abbrechen', confirmTitle: 'Sicher?', moreActions: 'Weitere Aktionen', viewMenu: 'Ansicht', onCards: 'Auf Karten zeigen', tasksTab: 'Aufgaben',
    modulesTab: 'Module', newModule: 'Neues Modul',
    plannerWeeks: 'Wochen', plannerLimit: 'Gleichzeitig machbar',
    assignees: 'Zuständig', filterBox: 'Filtern…', finishTask: 'Aufgabe abschließen', addColumn: 'Spalte hinzufügen', rejected: 'Abgelehnt',
    columnMenu: 'Spalte', moveLeft: 'Nach links', moveRight: 'Nach rechts',
    renameColumn: 'Umbenennen', columnName: 'Name der Spalte', deleteColumn: 'Spalte löschen',
    deleteAndMove: 'Verschieben und löschen', undo: 'Rückgängig',
    addSubtask: 'Teilaufgabe hinzufügen',
    moveToProject: 'In Projekt verschieben', priority: 'Priorität', selectRow: 'Diese Aufgabe auswählen', list: 'Liste',
    mailFeature: 'Verbundene Postfächer', mailboxesTab: 'Postfächer',
    comment: 'Kommentieren', editComment: 'Diesen Kommentar bearbeiten', edited: 'bearbeitet',
    tidy: 'Aufräumen', findPage: 'Seite nach Titel finden', selectPages: 'Seiten auswählen',
    archive: 'Archivieren', duplicateTitles: 'Zwei Seiten, ein Titel',
    bulkOrganise: 'Einordnen', unarchive: 'Aus dem Archiv holen', filterPages: 'Nach Label filtern', statusDrawer: 'Status', bulkStatusDrawer: 'Status setzen',
    edit: 'Bearbeiten', deleteTask: 'Aufgabe löschen', confirmDelete: 'Löschen',
    assigneeDrawer: 'Zuständigkeit', unassigned: 'Niemand zuständig', clearFilters: 'Alle Filter zurücksetzen',
    useTemplate: 'Nutzen', fromTemplate: 'Aus Vorlage', withSubtask: /mit der Teilaufgabe|mit Teilaufgabe/, copyProject: 'Dieses Projekt kopieren', copyName: / \(Kopie\)$/,
    supportResolve: 'Erledigen', supportWaiting: 'Wartet', supportMakeTask: 'Aufgabe erstellen', visitorDone: 'Als erledigt markieren',
    notQuite: 'Nicht ganz', somethingMissing: 'Da fehlt etwas', saidMissing: 'Da fehlt noch etwas.', ratedMissing: 'Da fehlte etwas, sagt der Besucher',
    youAreOn: 'Du bist auf: ', openForm: 'Im Formular öffnen', formOpen: 'Das Formular ist offen.', writtenOn: 'Geschrieben auf: ', openedInApp: 'Formular geöffnet: ', noteToTeam: 'Notiz ans Team', giveFact: 'Assistent damit antworten lassen',
  },
  fr: {
    invite: 'Inviter quelqu’un', takeOut: /^Retirer/, peopleTitle: 'Personnes',
    deleteWord: 'Supprimer', newRule: 'Nouvelle règle', ruleStarter: /Qui commence/, ruleTry: /Essayer/, ruleDeleted: /Supprimées récemment/, newButton: 'Nouveau bouton', buttonStarter: /^Accepter/,
    allWork: 'Toutes les tâches', tableLayout: 'Tableur', nextTask: 'Tâche suivante', sendBack: 'Renvoyer', filterTypo: /priority|priorité/, callsList: 'Appels',
    board: 'Tableau', newTask: 'Nouvelle tâche', createTask: 'Créer la tâche', pages: 'Pages',
    guide: 'Guide', welcome: 'Bienvenue', log: 'Journal',
    newChannel: 'Nouveau salon', createChannel: 'Créer le salon', send: 'Envoyer',
    findPerson: 'Trouver quelqu', preview: 'Aperçu', write: 'Écrire',
    createProject: 'Créer le projet', save: 'Enregistrer',
    ruleSetUp: 'Définir une règle', ruleChange: 'Modifier la règle', ruleOn: /depuis 90 jours/,
    addToProduct: 'Ajouter à un produit', hiddenTitle: 'Masqués de la feuille de route', outOfScope: 'Hors périmètre',
    showHidden: /^Afficher \d+ éléments? masqués?$/, unhide: 'Afficher de nouveau sur la feuille de route', hideFromRoadmap: 'Masquer de la feuille de route',
    hiddenAuto: 'automatiquement', historyAutomatic: 'Automatiquement', layoutCards: 'Cartes', layoutTable: 'Tableau', layoutOverview: 'Vue d’ensemble',
    filters: /^Filtrer/, topic: 'Sujet', done: 'Terminé', views: 'Vues enregistrées', viewSaveNew: 'Enregistrer comme nouvelle vue…', viewLeave: 'Quitter la vue enregistrée',
    shownOf: /^(\d+) sur (\d+) affichés$/,
    chooseTiles: 'Choisir les tuiles', tileMine: 'Mes tâches ouvertes', tileOverdue: 'Mes tâches en retard', tilesReset: 'Revenir aux tuiles standard', tileSetUp: 'Régler : ', tileWide: 'Sur toute la largeur d’un grand écran', editStandard: 'Modifier le standard pour tous', removeForAll: 'Retirer le standard pour tous', publishStandard: 'Publier pour tous',
    taskLabels: 'Étiquettes',
    taskParent: 'Tâche parente',
    reviewSection: 'Relecture par l’IA', reviewFeature: 'Assistance IA',
    filter: 'Filtrer', module: 'Module', cycle: 'Cycle', planTab: 'Planning', projectsArea: 'Projets', libraryArea: 'Savoir', moreFields: 'Plus de champs',
    cancel: 'Annuler', confirmTitle: 'Confirmer ?', moreActions: 'Autres actions', viewMenu: 'Affichage', onCards: 'Afficher sur les cartes', tasksTab: 'Tâches',
    modulesTab: 'Modules', newModule: 'Nouveau module',
    plannerWeeks: 'Semaines', plannerLimit: 'Confortable à la fois',
    assignees: 'Assignés', filterBox: 'Filtrer…', finishTask: 'Terminer la tâche', addColumn: 'Ajouter une colonne', rejected: 'Refusé',
    columnMenu: 'Colonne', moveLeft: 'Vers la gauche', moveRight: 'Vers la droite',
    renameColumn: 'Renommer', columnName: 'Nom de la colonne', deleteColumn: 'Supprimer la colonne',
    deleteAndMove: 'Déplacer et supprimer', undo: 'Annuler',
    addSubtask: 'Ajouter une sous-tâche',
    moveToProject: 'Déplacer vers un projet', priority: 'Priorité', selectRow: 'Sélectionner cette tâche', list: 'Liste',
    mailFeature: 'Boîtes mail connectées', mailboxesTab: 'Boîtes mail',
    comment: 'Commenter', editComment: 'Modifier ce commentaire', edited: 'modifié',
    tidy: 'Ranger', findPage: 'Trouver une page par son titre', selectPages: 'Sélectionner des pages',
    archive: 'Archiver', duplicateTitles: 'Deux pages, un titre',
    bulkOrganise: 'Ranger', unarchive: 'Désarchiver', filterPages: 'Filtrer par étiquette', statusDrawer: 'Statut', bulkStatusDrawer: 'Définir le statut',
    edit: 'Modifier', deleteTask: 'Supprimer la tâche', confirmDelete: 'Supprimer',
    assigneeDrawer: 'Assigné', unassigned: 'Non assignée', clearFilters: 'Effacer tous les filtres',
    useTemplate: 'Utiliser', fromTemplate: 'Depuis un modèle', withSubtask: /et sa sous-tâche/, copyProject: 'Copier ce projet', copyName: / \(copie\)$/,
    supportResolve: 'Résoudre', supportWaiting: 'En attente', supportMakeTask: 'Créer une tâche', visitorDone: 'Marquer comme résolu',
    notQuite: 'Pas tout à fait', somethingMissing: 'Il manque quelque chose', saidMissing: 'Il manque encore quelque chose.', ratedMissing: 'Incomplet, selon le visiteur',
    youAreOn: 'Vous êtes sur : ', openForm: 'Ouvrir le formulaire', formOpen: 'Le formulaire est ouvert.', writtenOn: 'Écrit sur : ', openedInApp: 'Formulaire ouvert : ', noteToTeam: 'Note à l’équipe', giveFact: 'Laisser l’assistant répondre avec cela',
  },
}[locale];

/**
 * Close whatever sheets are open, however many deep.
 *
 * A task opened from a task is a stack, so one Escape pops one level rather
 * than clearing the screen — and a step that leaves a sheet up hands the next
 * one a sidebar it cannot click.
 */
const closeSheets = async (target) => {
  for (let depth = 0; depth < 6 && (await target.locator('.sheet').count()); depth++) {
    await target.keyboard.press('Escape');
    await target.waitForTimeout(200);
  }
};

/** The first-run tour opens over everything; every later step needs it gone. */
/**
 * The page statuses the demo workspace was seeded with — and why they are not
 * in `LABELS` beside the interface words.
 *
 * A rung is a *row*, seeded once in the language of whoever created the
 * workspace, and an ordinary editable row afterwards. The demo's creator has
 * no locale, so these are English on every leg of this walkthrough — exactly as
 * `Team handbook` is. Translating them here is the mistake this comment exists
 * to stop: the German leg looked for `Entwurf`, found `Draft`, and reported
 * that the page menu offered no rungs at all.
 */
const RUNGS = { draft: 'Draft', final: 'Final' };

/**
 * A rung in a menu, ticked or not.
 *
 * The menus mark the rung a page is already on with a `✓`, so an anchored
 * `^Final$` matches only while the page is somewhere else — which made this
 * pass on one leg of the walkthrough and fail on the next, purely because the
 * two legs had selected different rows.
 */
/**
 * Pick a row that lives in a drawer.
 *
 * The filter menu used to pour every state, person, label, cycle and module
 * into one list — 195 rows on a workspace with eight projects — and each is a
 * drawer now. So the gesture is two: open the drawer, then the row. Written
 * once because four steps below make it, and because the first version of this
 * walkthrough clicked straight at the row and timed out in both languages.
 */
const pickInDrawer = async (target, drawer, name) => {
  await target.locator('[role=menuitem]').filter({ hasText: new RegExp(`^${drawer}`) }).first().click();
  await target.waitForTimeout(250);
  // The last menu on screen is the drawer: a name may appear in the one behind
  // it too, and clicking that one closes the drawer instead of choosing.
  await target.locator('[role=menu]').last().getByRole('menuitem', { name }).first().click();
};

const rungItem = (target, name) =>
  target.locator('[role=menuitem]').filter({ hasText: new RegExp(`^${name}\\s*✓?$`) });

const closeTour = async (target) => {
  if (await target.locator('.sheet:has(.tour-h)').count()) {
    await target.keyboard.press('Escape');
    await target.waitForTimeout(250);
  }
};
if (!LABELS) throw new Error(`smoke test has no labels for locale "${locale}"`);

/**
 * Into a project, the way a hand gets there: its area in the rail, then its
 * name in the panel beside it. The tree used to stand in one sidebar on every
 * screen, so this was a click; it stands in the Projects area now, and pressing
 * the area first is part of what the walkthrough is checking.
 */
const openArea = (target, name) => target.locator('.rail a').filter({ hasText: name }).first().click();
const openProject = async (target, name = 'Website') => {
  const row = target.locator(`.panel .nav-project a:has-text("${name}")`).first();
  if (!(await row.count())) await openArea(target, LABELS.projectsArea);
  await row.click();
  await target.locator('.header h1', { hasText: name }).waitFor({ timeout: 5000 });
  await target.waitForSelector('.tabs');
};

/**
 * The header's "New task", or the `c` that opens the same form.
 *
 * It was a button at the foot of the sidebar. A screen has one filled button
 * now and it is in its header, so the button is there on the screens that are
 * about tasks and the key is everywhere.
 */
const newTask = async (target) => {
  const button = target.locator('.header button', { hasText: LABELS.newTask });
  if (await button.count()) await button.first().click();
  else await target.keyboard.press('c');
  await target.waitForSelector('.sheet');
};
/**
 * What a message lies on, of the buttons of the bar over a selection or of the
 * choices in a menu that has been opened from it.
 *
 * Going through a list is one selection after another, and what the last one
 * did is still being said when the next one is ticked: the message received the
 * clicks meant for the buttons under it, for as long as it stood there. Asked by
 * what a click would reach, because a menu lies over the message.
 */
const CHOICES = '[role=menu] [role=menuitem]';
const underMessages = (target, what = '.selection-bar button') => target.evaluate((what) => {
  if (!document.querySelector('.toast')) throw new Error('nothing was said, so nothing can be in the way');
  const all = [...document.querySelectorAll(what)];
  if (!all.length) throw new Error(`nothing here is a ${what}`);
  return all.filter((one) => {
    const box = one.getBoundingClientRect();
    return [0.1, 0.3, 0.5, 0.7, 0.9].some((at) => document.elementFromPoint(box.left + box.width * at, box.top + box.height / 2)?.closest('.toast'));
  }).map((one) => one.textContent.trim() || one.getAttribute('aria-label'));
}, what);
const errors = [];
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale });
const page = await ctx.newPage();
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));

/**
 * Run one step, and remember if it failed.
 *
 * Every step is attempted even after one fails — a walkthrough that stops at
 * the first problem tells you about one problem — but the failures are counted,
 * and the script exits non-zero at the end. It used to swallow them and exit 0,
 * which meant the CI job could not go red no matter what the app did.
 */
const failures = [];
const step = async (name, fn) => {
  try {
    await fn();
    console.log('OK  ', name);
  } catch (e) {
    console.log('FAIL', name, '-', e.message);
    failures.push(`${name}: ${e.message}`);
  }
};

await step('login', async () => {
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.evaluate((value) => localStorage.setItem('kolibri.locale', value), locale);
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.fill('#email', 'ada@kolibri.dev');
  await page.fill('#password', 'kolibri-demo');
  await page.click('button[type=submit]');
  await page.waitForSelector('.sidebar', { timeout: 15000 });
});

await step('first-run tour greets a new device and can be dismissed', async () => {
  await page.waitForSelector('.sheet:has(.tour-h)', { timeout: 6000 });
  const heading = await page.locator('.sheet header').innerText();
  if (!heading.includes(LABELS.welcome)) throw new Error(`tour title was "${heading}"`);
  const steps = (await page.locator('.sheet footer span').first().innerText()).match(/\d+$/)?.[0];
  console.log('     tour steps for an owner:', steps);
  if (steps !== '5') throw new Error(`expected 5 steps, got ${steps}`);
  await closeTour(page);
  if (await page.locator('.sheet').count()) throw new Error('tour did not close');
  // Dismissed for good: a reload must not bring it back.
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('.sidebar');
  if (await page.locator('.sheet:has(.tour-h)').count()) throw new Error('tour reopened after a reload');
});
await page.waitForTimeout(1500);
await step('my work has tasks', async () => {
  const n = await page.locator('.task-row').count();
  if (n === 0) throw new Error('no tasks rendered');
  console.log('     task rows:', n);
});
await page.screenshot({ path: `${shots}/1-mywork.png` });

/**
 * What Today opens with: the work, on the screen, before anything is scrolled.
 *
 * It opened with a greeting, four figures and a strip of cards, and the first
 * task assigned to the reader started 824px down a 900px window — one of five
 * could be seen. That is the kind of thing that comes back one reasonable
 * addition at a time, and nothing throws when it does, so the place of the
 * first row is measured here. 420 rather than what it is today: an incident and
 * two meetings are allowed to stand above the list.
 *
 * And each heading counts the rows under it. The groups are days here, worked
 * out from the date, so a row filed under two of them or none is a real way for
 * this to be wrong.
 */
await step('today opens on the work, and each day counts its own rows', async () => {
  const list = page.locator('.my-work-list');
  const top = Math.round((await list.locator('.task-row').first().boundingBox()).y);
  if (top > 420) throw new Error(`the first task starts ${top}px down a 900px window`);

  const days = await list.locator('.task-group').evaluateAll((heads) => heads.map((head) => {
    let rows = 0;
    for (let at = head.nextElementSibling; at && !at.classList.contains('task-group'); at = at.nextElementSibling) {
      rows += at.matches('.task-row') ? 1 : at.querySelectorAll('.task-row').length;
    }
    return { name: head.innerText.split('\n')[0].trim(), says: Number(head.querySelector('.count').textContent), rows };
  }));
  if (!days.length) throw new Error('the list is not grouped by day');
  for (const day of days) if (day.says !== day.rows) throw new Error(`"${day.name}" says ${day.says} and holds ${day.rows}`);
  console.log(`     first task at ${top}px ·`, days.map((day) => `${day.name} ${day.rows}`).join(' · '));

  // The inbox is a line above the list at this width, with the number the
  // screen behind it shows.
  const link = page.locator('.day-inbox-link');
  const news = link.locator('strong');
  const says = await news.count() ? Number((await news.innerText()).match(/\d+/)?.[0]) : 0;
  await link.click();
  await page.waitForURL(/\/inbox$/, { timeout: 5000 });
  const holds = await page.locator('.inbox-item').count();
  if (says !== holds) throw new Error(`the line says ${says} new and the inbox holds ${holds}`);
  await page.goBack();
  await list.waitFor();
});

/**
 * A reminder can finish the task it is about, and that can be taken back.
 *
 * The one button on it read "Done", and marked the notification read. Pressed
 * under "is due tomorrow" it left the task open and took the only reminder
 * away. The seeded reminders are what this presses on, so everything it does it
 * undoes: the task goes back to its column and the reminder to unread.
 */
await step('a reminder finishes its task, and undo brings both back', async () => {
  const server = (identifier) => page.evaluate(async (name) => {
    const ws = localStorage.getItem('kolibri.workspace');
    const get = async (path) => (await fetch(`/api/workspaces/${ws}/${path}`, { credentials: 'include' })).json();
    const tasks = await get('tasks?limit=400');
    const task = (tasks.tasks ?? tasks).find((one) => one.identifier === name);
    const states = await get(`states?project_id=${task.project_id}`);
    return { state: task.state_id, group: (states.states ?? states).find((one) => one.id === task.state_id)?.group_key };
  }, identifier);
  const settles = async (identifier, want) => {
    for (let tries = 0; tries < 25; tries += 1) {
      if (want(await server(identifier))) return true;
      await page.waitForTimeout(300);
    }
    return false;
  };

  await page.goto(`${base}/inbox`, { waitUntil: 'networkidle' });
  const rows = page.locator('.inbox-item').filter({ has: page.getByRole('button', { name: LABELS.finishTask }) });
  await rows.first().waitFor({ timeout: 5000 });
  const offered = await rows.count();
  const said = await rows.first().locator('.inbox-title').innerText();
  const identifier = said.match(/[A-Z]+-\d+/)[0];
  const before = await server(identifier);

  await rows.first().getByRole('button', { name: LABELS.finishTask }).click();
  await page.waitForTimeout(400);
  if (await rows.count() !== offered - 1) throw new Error(`${identifier} is still offered after being finished`);
  if (!(await settles(identifier, (now) => now.group === 'completed'))) throw new Error(`${identifier} is not finished on the server`);

  await page.locator(`.toast:has-text("${identifier}") button:has-text("${LABELS.undo}")`).click();
  await page.waitForTimeout(400);
  if (await rows.count() !== offered) throw new Error('undo did not bring the reminder back');
  if (!(await settles(identifier, (now) => now.state === before.state))) throw new Error(`undo left ${identifier} finished`);
  console.log(`     ${identifier}: finished from its reminder, and back`);
  await page.goto(base, { waitUntil: 'networkidle' });
});

/**
 * The way back to what somebody was just in.
 *
 * Asserted on seed data — a project's name — rather than on a translated
 * string. Matching a word from the interface here is how a step ends up proving
 * that English works and calling it three languages.
 */
await step('the panel remembers where you were', async () => {
  const seen = page.locator('.panel a[href^="/projects/"], .panel a[href^="/t/"]');
  // Nothing has been opened yet on this device, so there is nothing to offer.
  if (await seen.count()) throw new Error('a fresh device claims a history');

  await openProject(page);
  // A full reload, not a click back: the history lives in localStorage, and
  // this is the half of that which a same-page navigation would not exercise.
  await page.goto(base, { waitUntil: 'networkidle' });
  await closeTour(page);
  await seen.first().waitFor({ timeout: 8000 });
  const first = (await seen.first().innerText()).trim();
  if (first !== 'Website') throw new Error(`the first place back reads "${first}"`);

  // A task counts as somewhere you were. It did not while this was a strip of
  // cards on the page behind the task, which moved under the reader.
  await page.locator('.my-work-list .task-row').first().click();
  await page.waitForSelector('.sheet', { timeout: 5000 });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  const order = await seen.evaluateAll((links) => links.map((link) => link.getAttribute('href').split('/')[1]));
  if (order.join() !== 't,projects') throw new Error(`the way back lists ${order.join(', ') || 'nothing'}`);
});

/**
 * A task opened from the keyboard is read, not renamed.
 *
 * The dialog gave the keyboard to the first field in it, which was the title,
 * with everything in it selected. Enter on a card and then `c` for a new task —
 * two keys somebody presses without looking — left the task called "c", saved
 * on the way out. The title is asked twice: on screen and in the row.
 */
await step('a key pressed on a task just opened does not rename it', async () => {
  const row = page.locator('.my-work-list .task-row').first();
  const name = (await row.locator('.title').innerText()).trim();
  await row.locator('.title').focus();
  await page.keyboard.press('Enter');
  await page.waitForSelector('.sheet', { timeout: 5000 });
  await page.waitForTimeout(300);
  await page.keyboard.press('x');
  await page.waitForTimeout(300);
  const title = await page.locator('.sheet .task-title').inputValue();
  if (title !== name) throw new Error(`"${name}" reads "${title}" after one key`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  if ((await row.locator('.title').innerText()).trim() !== name) throw new Error('the row was renamed');
});

await step('open project board', async () => {
  await openProject(page);
  await page.click(`button[aria-pressed][title="${LABELS.board}"]`);
  await page.waitForSelector('.board-column', { timeout: 5000 });
  const cols = await page.locator('.board-column').count();
  console.log('     board columns:', cols);
});
await page.screenshot({ path: `${shots}/2-board.png` });

/**
 * A card says what most people read a board for, and the rest on request.
 *
 * The cycle, the module and the points were on every card and are asked for in
 * the *View* menu now. What only a browser shows is that a tick reaches the
 * cards while the menu is still open for the next one, and that both are still
 * there after a reload. They stay on: the steps below read them.
 */
await step('a card names its cycle and module once somebody asks for them', async () => {
  const chips = (kind) => page.locator(`.task-card span[title="${LABELS[kind]}"]`);
  const unasked = await chips('cycle').count() + await chips('module').count();
  if (unasked) throw new Error(`${unasked} cards name a cycle or a module and nobody asked`);
  await page.click(`.list-tools button[title="${LABELS.viewMenu}"]`);
  await page.locator('[role=menuitem]').filter({ hasText: LABELS.onCards }).click();
  const drawer = page.locator('[role=menu]').last();
  for (const kind of ['cycle', 'module']) {
    await drawer.locator('[role^=menuitem]').filter({ hasText: LABELS[kind] }).first().click();
    await chips(kind).first().waitFor({ timeout: 3000 });
  }
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.reload({ waitUntil: 'networkidle' });
  await closeTour(page);
  await page.click(`button[aria-pressed][title="${LABELS.board}"]`);
  await chips('module').first().waitFor({ timeout: 5000 }).catch(() => { throw new Error('the choice did not outlive a reload'); });
  console.log(`     off to begin with, then the cycle on ${await chips('cycle').count()} cards and the module on ${await chips('module').count()}`);
});

/**
 * The two things a card owes the board about the plan it belongs to: naming it,
 * and standing aside when the filter names another one. Both chips are read the
 * same way because they are the same promise — every third seeded task carries
 * "<project> v2", and the work in flight carries the running cycle.
 */
for (const kind of ['cycle', 'module']) {
  await step(`${kind} shows on the card and filters the board`, async () => {
    const title = LABELS[kind];
    const chip = page.locator(`.task-card span[title="${title}"]`).first();
    await chip.waitFor({ timeout: 5000 });
    const named = (await chip.innerText()).trim();
    const all = await page.locator('.task-card').count();

    await page.click(`button:has-text("${LABELS.filter}")`);
    await pickInDrawer(page, title, named);
    // A filter row leaves the menu open for the next tick; this step wants one.
    await page.keyboard.press('Escape');
    await page.waitForTimeout(600);
    const kept = await page.locator('.task-card').count();
    const chips = await page.locator(`.task-card span[title="${title}"]`).count();
    if (!kept || kept >= all) throw new Error(`filtering on ${named} kept ${kept} of ${all} cards`);
    if (chips !== kept) throw new Error(`${kept} cards passed the filter but ${chips} carry the ${kind}`);

    // The same click takes it off again, so the rest of the run reads a whole board.
    await page.click(`button:has-text("${LABELS.filter}")`);
    await pickInDrawer(page, title, named);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    if (await page.locator('.task-card').count() !== all) throw new Error('clearing the filter did not restore the board');
    console.log(`     ${named}: ${kept} of ${all} cards`);
  });
}

/**
 * The assignee filter takes several answers in one visit, and "nobody" is one.
 *
 * Both promises hang on the menu staying open: a filter row used to close it,
 * so a second person meant a second trip. And "nobody" filtered every card
 * away — `assignee = none` parsed to an answer the matcher never read — which
 * is why this reads the faces on the cards it keeps rather than settling for
 * some having been kept.
 *
 * The seed has no open task without somebody on it, so the step files one and
 * deletes it again: an empty answer is what "nobody" *should* give on that
 * board, and a step that passed on an empty board would prove nothing.
 */
await step('assignee filter: nobody, then a person beside it, in one visit', async () => {
  const cards = page.locator('.board .task-card');
  const api = (path, method = 'GET', body) => page.evaluate(async ({ path, method, body }) => {
    const ws = localStorage.getItem('kolibri.workspace');
    const response = await fetch(path.replace('{ws}', ws), {
      method, credentials: 'include',
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    return response.status === 204 ? null : response.json();
  }, { path, method, body });

  // Escape closes the menu and its drawer; the next click waits until they
  // are gone, or it lands on a menu that is still on its way out.
  const closeMenu = async () => {
    await page.keyboard.press('Escape');
    await page.locator('[role=menu]').first().waitFor({ state: 'detached', timeout: 3000 });
  };

  const projects = await api('/api/workspaces/{ws}/projects');
  const website = (projects.projects ?? projects).find((one) => one.name === 'Website');
  const before = await cards.count();
  const orphan = await api('/api/workspaces/{ws}/tasks', 'POST', { project_id: website.id, title: 'Nobody has picked this up' });
  try {
    await page.waitForFunction((n) => document.querySelectorAll('.board .task-card').length > n, before, { timeout: 8000 });
    const all = await cards.count();
    // A face is named by `aria-label` (it is `role="img"`); the person card says the rest.
    const name = await page.locator('.board .task-card .avatar[aria-label]').first().getAttribute('aria-label');
    const faces = () => cards.evaluateAll((els) => els.map((el) =>
      [...el.querySelectorAll('.avatar[aria-label]')].map((face) => face.getAttribute('aria-label'))));

    await page.click(`button:has-text("${LABELS.filter}")`);
    await pickInDrawer(page, LABELS.assigneeDrawer, LABELS.unassigned);
    await page.waitForTimeout(500);
    const nobody = await faces();
    if (!nobody.length) throw new Error('"nobody" filtered every card away, the one nobody is on included');
    if (nobody.some((card) => card.length)) throw new Error('a card with somebody on it passed "nobody"');

    const drawer = page.locator('[role=menu]').last();
    if (!(await drawer.isVisible())) throw new Error('the menu closed after the first tick');
    // The drawer, not just the menu: with only the menu left, `.last()` is the
    // menu itself and the next line waited thirty seconds for a name it does
    // not hold. A drawer that opened to the left of its menu used to shut on
    // the first tick (see `MenuSubContent`), and this is how that read.
    if (await page.locator('[role=menu]').count() < 2) throw new Error('the drawer closed after the first tick');
    await rungItem(drawer, name).first().click();
    await page.waitForTimeout(500);
    const both = await faces();
    if (both.length <= nobody.length) throw new Error(`adding ${name} kept ${both.length}, no more than nobody's ${nobody.length}`);
    if (both.some((card) => card.length && !card.includes(name))) throw new Error(`a card ${name} is not on passed`);
    await closeMenu();

    // Both off again in one visit, so the rest of the run reads a whole board.
    await page.click(`button:has-text("${LABELS.filter}")`);
    await pickInDrawer(page, LABELS.assigneeDrawer, LABELS.unassigned);
    await rungItem(page.locator('[role=menu]').last(), name).first().click();
    await closeMenu();
    await page.waitForTimeout(400);
    if (await cards.count() !== all) throw new Error('taking both off did not restore the board');
    console.log(`     nobody: ${nobody.length} of ${all} cards, with ${name}: ${both.length}`);
  } finally {
    // Whatever happened above, the next step gets a closed menu, no filter
    // and the board the seed made. Every part of it is allowed to fail: an
    // error thrown from here would replace the one that says what went wrong.
    const quietly = (promise) => promise.catch(() => {});
    for (let tries = 0; tries < 4 && await page.locator('[role=menu]').count(); tries += 1) {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
    }
    if (await page.locator('.board .task-card').count() < before + 1) {
      await quietly(page.click(`button:has-text("${LABELS.filter}")`, { timeout: 3000 }));
      await quietly(page.getByRole('menuitem', { name: LABELS.clearFilters }).click({ timeout: 3000 }));
      await page.keyboard.press('Escape');
    }
    await quietly(api(`/api/tasks/${orphan.id}`, 'DELETE'));
    await quietly(page.waitForFunction((n) => document.querySelectorAll('.board .task-card').length === n, before, { timeout: 8000 }));
  }
});

/**
 * On a window with room, a task stands beside the list it was opened from.
 *
 * What only a browser can be asked: that the two do not overlap, that the list
 * behind it still answers — pressing another row changes what is beside it, and
 * no dialog is in the way — and that a keyboard gets back to the row it left.
 * A docked pane has none of the things a dialog brings for free, so each of
 * them is a line somebody could delete without anything else noticing.
 *
 * Its own window, at 1440: the rest of the walkthrough is 1280 wide, where the
 * same task is a sheet, so both shapes are walked.
 */
await step('a task stands beside its list, and a date is picked off a month', async () => {
  const wide = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale, storageState: await ctx.storageState() });
  const view = await wide.newPage();
  try {
    await view.goto(base, { waitUntil: 'networkidle' });
    await closeTour(view);
    await openProject(view);
    await view.click(`button[aria-pressed][title="${LABELS.list}"]`);
    const rows = view.locator('#content .task-row');
    await rows.first().waitFor({ timeout: 5000 });
    const idOf = async (n) => (await rows.nth(n).locator('.id').innerText()).trim();
    const pane = view.locator('aside.pane');
    const inPane = async () => (await pane.locator('.pane-head .mono').innerText()).trim();

    await rows.nth(0).locator('.title').click();
    await pane.waitFor({ timeout: 5000 });
    if (await view.locator('.sheet').count()) throw new Error('it opened as a dialog as well');
    if (await inPane() !== await idOf(0)) throw new Error(`pressed ${await idOf(0)} and opened ${await inPane()}`);
    const [row, box] = [await rows.nth(0).boundingBox(), await pane.boundingBox()];
    if (row.x + row.width > box.x + 1) throw new Error(`the list runs ${Math.round(row.x + row.width - box.x)}px under the pane`);

    // The list is still a list: the next row, pressed through nothing.
    await rows.nth(1).locator('.title').click();
    await view.waitForTimeout(400);
    if (await inPane() !== await idOf(1)) throw new Error(`pressed ${await idOf(1)} and the pane shows ${await inPane()}`);

    /*
     * The month. The day is worked out here rather than read off the button, so
     * a calendar that filed the 15th under the 14th — which is what a date built
     * in the wrong zone does — is caught on the row and on the server.
     */
    await pane.locator('.date-field').first().click();
    const month = view.locator('table.month');
    await month.waitFor({ timeout: 3000 });
    const now = new Date();
    const ahead = new Date(Date.UTC(now.getFullYear(), now.getMonth() + 1, 15)).toISOString().slice(0, 10);
    const first = await month.locator('[data-day]').first().getAttribute('data-day');
    if (new Date(`${first}T00:00:00Z`).getUTCDay() !== 1) throw new Error(`the month starts on ${first}, which is not a Monday`);
    // Forward until the day is there: the task may be due in another month.
    const popover = view.locator('[role=dialog]:has(table.month)');
    for (let tries = 0; tries < 4 && !(await month.locator(`[data-day="${ahead}"]`).count()); tries += 1) {
      await popover.locator('button').filter({ has: view.locator('svg') }).last().click();
    }
    await month.locator(`[data-day="${ahead}"]`).click();
    await month.waitFor({ state: 'detached', timeout: 3000 });
    await view.waitForTimeout(1500);
    const opened = view.url().match(/\/t\/([^/?]+)/)[1];
    const stored = await view.evaluate(async (id) => (await (await fetch(`/api/tasks/${id}`, { credentials: 'include' })).json()).due_date, opened);
    if (stored !== ahead) throw new Error(`picked ${ahead} and the server holds ${stored}`);

    // Escape closes it, and the keyboard is back on the row it was opened from.
    await pane.focus();
    await view.keyboard.press('Escape');
    await pane.waitFor({ state: 'detached', timeout: 3000 });
    await view.waitForTimeout(300);
    const back = await view.evaluate(() => document.activeElement?.closest('[data-task]')?.querySelector('.id')?.textContent?.trim());
    const left = await rows.locator('.id').allInnerTexts();
    if (!back || !left.map((id) => id.trim()).includes(back)) throw new Error('closing it dropped the keyboard on the page');
    console.log(`     beside the list at 1440 · due ${stored} · back on ${back}`);
  } finally {
    await wide.close();
  }
});

/**
 * The columns are as wide as somebody makes them.
 *
 * Asked with a pointer and not of the stylesheet, because what can go wrong is
 * between the two: a line that lies under the header or on a scrollbar cannot
 * be taken hold of, and one that moves the wrong way still moves. Then the
 * things a drag is for — it is still so after a reload, and a double click
 * takes it back — and every column at its least, where a row that does not
 * give way scrolls sideways.
 */
await step('the columns can be dragged, stay so, and go back on a double click', async () => {
  const wide = await browser.newContext({ viewport: { width: 2000, height: 900 }, locale, storageState: await ctx.storageState() });
  const view = await wide.newPage();
  const COLUMNS = { panel: ['.panel', '.sidebar > .divider', 1], inbox: ['.day-inbox', '.day-inbox > .divider', -1], pane: ['aside.pane', '.pane > .divider', -1] };
  const widths = async () => Object.fromEntries(await Promise.all(Object.entries(COLUMNS)
    .map(async ([name, [column]]) => [name, Math.round((await view.locator(column).boundingBox())?.width ?? 0)])));
  const drag = async (name, wider) => {
    const [, line, way] = COLUMNS[name];
    const box = await view.locator(line).boundingBox();
    const [x, y] = [box.x + 4, 420];
    await view.mouse.move(x, y);
    await view.mouse.down();
    await view.mouse.move(x + (wider * way) / 2, y, { steps: 4 });
    await view.mouse.move(x + wider * way, y, { steps: 4 });
    await view.mouse.up();
    await view.waitForTimeout(150);
  };
  try {
    await view.goto(base, { waitUntil: 'networkidle' });
    await closeTour(view);
    await view.locator('#content .task-row .title').first().click();
    await view.locator('aside.pane').waitFor({ timeout: 5000 });
    await view.waitForTimeout(300);
    const first = await widths();
    if (!first.panel || !first.inbox || !first.pane) throw new Error(`not all four are there at 2000: ${JSON.stringify(first)}`);

    for (const [name, by] of [['panel', 60], ['inbox', 50], ['pane', 70]]) {
      const before = await widths();
      await drag(name, by);
      const after = await widths();
      if (Math.abs(after[name] - before[name] - by) > 2) throw new Error(`${name} was dragged ${by}px wider and went from ${before[name]} to ${after[name]}`);
    }
    const chosen = await widths();
    await view.reload({ waitUntil: 'networkidle' });
    await view.locator('aside.pane').waitFor({ timeout: 5000 });
    await view.waitForTimeout(300);
    if (JSON.stringify(await widths()) !== JSON.stringify(chosen)) throw new Error(`${JSON.stringify(chosen)} became ${JSON.stringify(await widths())} on a reload`);

    // As narrow as they go, by the keyboard: whatever is in them has to give way.
    for (const [, line] of Object.values(COLUMNS)) {
      await view.locator(line).focus();
      await view.keyboard.press('Home');
    }
    await view.waitForTimeout(200);
    const least = await widths();
    const spills = await view.evaluate(() => ['.panel', '.day-inbox-list', '.pane-body', '.pane-head']
      .filter((one) => { const el = document.querySelector(one); return el.scrollWidth > el.clientWidth + 1; }));
    if (spills.length) throw new Error(`at their least (${JSON.stringify(least)}) ${spills.join(', ')} is wider than itself`);

    for (const [, line] of Object.values(COLUMNS)) await view.locator(line).dblclick({ position: { x: 4, y: 300 } });
    await view.waitForTimeout(200);
    if (JSON.stringify(await widths()) !== JSON.stringify(first)) throw new Error(`a double click gave ${JSON.stringify(await widths())}, not ${JSON.stringify(first)}`);
    console.log(`     ${Object.keys(COLUMNS).map((name) => `${name} ${first[name]}→${chosen[name]}, least ${least[name]}`).join(' · ')}`);
  } finally {
    await wide.close();
  }
});

/**
 * The day's work and what came in each scroll by themselves.
 *
 * In one scroll the longer took the shorter off the screen, and the inbox is
 * the longer one for whoever needs it most. Turned with a wheel, because that
 * is where it goes wrong: a list that has reached its end hands the wheel to
 * whatever is behind it. Both are made long here rather than hoped to be.
 */
await step('the work and the inbox beside it scroll each on its own', async () => {
  const wide = await browser.newContext({ viewport: { width: 1440, height: 800 }, locale, storageState: await ctx.storageState() });
  const view = await wide.newPage();
  try {
    await view.goto(base, { waitUntil: 'networkidle' });
    await closeTour(view);
    await view.locator('.day-inbox-list').waitFor({ timeout: 5000 });
    await view.evaluate(() => {
      for (const one of ['.day-work', '.day-inbox-list']) {
        document.querySelector(one).appendChild(document.createElement('div')).style.cssText = 'height: 1500px; flex: none';
      }
    });
    const at = () => view.evaluate(() => ({
      work: document.querySelector('#content').scrollTop,
      inbox: document.querySelector('.day-inbox-list').scrollTop,
      heading: Math.round(document.querySelector('.day-inbox-head').getBoundingClientRect().top),
    }));
    const wheel = async (over, by) => {
      const box = await view.locator(over).boundingBox();
      await view.mouse.move(box.x + box.width / 2, 400);
      await view.mouse.wheel(0, by);
      await view.waitForTimeout(250);
      return at();
    };
    const start = await at();
    const inbox = await wheel('.day-inbox', 600);
    if (!inbox.inbox || inbox.work) throw new Error(`a wheel over the inbox moved ${JSON.stringify(inbox)}`);
    await wheel('.day-inbox', 9000);
    const past = await wheel('.day-inbox', 600);
    if (past.work) throw new Error(`at its end the inbox handed the wheel to the work, which went to ${past.work}`);
    const work = await wheel('.day-work', 700);
    if (!work.work || work.inbox !== past.inbox) throw new Error(`a wheel over the work moved ${JSON.stringify(work)} from ${JSON.stringify(past)}`);
    if (work.heading !== start.heading) throw new Error(`the inbox's heading went from ${start.heading}px to ${work.heading}px`);
    console.log(`     inbox to ${past.inbox} with the work at ${past.work}, then the work to ${work.work} · heading at ${work.heading}px`);
  } finally {
    await wide.close();
  }
});

/**
 * And the chip knows where it is. A cycle's own board is every task in that
 * cycle, so naming it on all of them is a column of the same word — the card
 * that carried the chip on the project board carries none here, which is a
 * different thing from the chip being broken.
 */
await step('a cycle board does not repeat the cycle on every card', async () => {
  const carded = page.locator(`.task-card:has(span[title="${LABELS.cycle}"])`).first();
  const named = (await carded.locator(`span[title="${LABELS.cycle}"]`).innerText()).trim();
  const identifier = (await carded.locator('.mono').innerText()).trim();

  await page.click(`.tabs button:has-text("${LABELS.planTab}")`);
  await page.locator('.grid > div').filter({ hasText: named }).first().locator('a.card-link').click();
  await page.waitForURL(/\/cycles\//, { timeout: 5000 });
  await page.click(`button[aria-pressed][title="${LABELS.board}"]`);
  await page.waitForSelector('.task-card', { timeout: 5000 });

  const here = await page.locator(`.task-card span[title="${LABELS.cycle}"]`).count();
  if (here) throw new Error(`${named}'s own board names the cycle on ${here} cards`);
  const same = page.locator(`.task-card:has(.mono:text-is("${identifier}"))`);
  if (!(await same.count())) throw new Error(`${identifier} is in ${named} and is not on its board`);
  console.log(`     ${identifier} says "${named}" on the project board and nothing here`);

  // Back where the walkthrough was, so the steps after this one read the
  // project's board rather than one cycle's slice of it.
  await openProject(page);
  await page.click(`button[aria-pressed][title="${LABELS.board}"]`);
  await page.waitForSelector('.board-column', { timeout: 5000 });
});

/**
 * Widening a cycle to a second project, and what it says about the work.
 *
 * The toggle used to render only while a cycle was being made, on the argument
 * that re-scoping a running one can strand work. That left the interface with
 * no way at all to add a project to a fortnight — the answer to "and Mobile is
 * in this sprint too" was to delete the cycle and build it again, which strands
 * everything in it rather than the part that no longer fits.
 *
 * Driven here rather than left to a unit test because the two halves that
 * matter are both on screen: that the control is there on an *existing* cycle
 * with the stored scope already selected, and that narrowing it names the tasks
 * it would leave behind before the save rather than after. The server is asked
 * at the end, because a scope that only the local store believes in is the
 * failure this would otherwise hide.
 */
await step('an existing cycle can be re-scoped, and says what that costs', async () => {
  await page.keyboard.press('Escape');
  await openProject(page);
  await page.waitForTimeout(600);

  /* Its own cycle and its own tasks: a step that re-scopes something a later
     step reads is a step that passes once. The work goes in from the API — the
     point here is the warning, not data entry. */
  const label = `Smoke: re-scoped ${Date.now().toString(36)}`;
  const built = await page.evaluate(async (name) => {
    const ws = localStorage.getItem('kolibri.workspace');
    const call = async (path, body) => {
      const response = await fetch(path, {
        method: body ? 'POST' : 'GET',
        headers: body ? { 'content-type': 'application/json' } : {},
        credentials: 'include',
        body: body ? JSON.stringify(body) : undefined,
      });
      return response.json();
    };
    const all = await call(`/api/workspaces/${ws}/projects`);
    const projects = all.projects ?? all;
    const web = projects.find((one) => one.name === 'Website');
    const api = projects.find((one) => one.name === 'Public API');
    const cycle = await call(`/api/workspaces/${ws}/cycles`, {
      project_id: null, projects: [web.id, api.id], name,
      start_date: '2026-11-01', end_date: '2026-11-14',
    });
    const risked = await call(`/api/workspaces/${ws}/tasks`, {
      project_id: api.id, title: 'Smoke: would be stranded', cycle_id: cycle.id,
    });
    const kept = await call(`/api/workspaces/${ws}/tasks`, {
      project_id: web.id, title: 'Smoke: stays covered', cycle_id: cycle.id,
    });
    return { web: web.id, cycleId: cycle.id, risked: risked.identifier, kept: kept.identifier };
  }, label);

  // The rows were made behind the client's back, so it has to pull them.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.sidebar', { timeout: 15000 });
  await page.waitForTimeout(2500);
  await closeTour(page);
  await openProject(page);
  await page.click(`.tabs button:has-text("${LABELS.planTab}")`);
  await page.waitForSelector('.grid > div', { timeout: 6000 });

  const card = page.locator('.grid > div').filter({ hasText: label }).first();
  await card.locator(`button[aria-label="${LABELS.moreActions}"]`).click();
  await page.getByRole('menuitem', { name: LABELS.edit }).click();
  await page.waitForSelector('.sheet #c-scope', { timeout: 6000 });

  // The stored scope, read back: a cycle two projects run reopens on "chosen".
  const shown = await page.locator('.sheet #c-scope').inputValue();
  if (shown !== 'some') throw new Error(`a shared cycle reopened on "${shown}" rather than its own scope`);

  await page.locator('.sheet .check-row').filter({ hasText: 'Public API' }).locator('input').uncheck();
  await page.waitForTimeout(600);

  const sheet = await page.locator('.sheet').innerText();
  if (!sheet.includes(built.risked)) throw new Error(`the warning does not name ${built.risked}`);
  if (sheet.includes(built.kept)) throw new Error(`the warning names ${built.kept}, whose project is still covered`);

  /* The confirm is a second Sheet over the editor, so the one to press is the
     last on screen. Declining first, because a warning nobody can back out of
     is not a warning. */
  await page.locator('.sheet').last().getByRole('button', { name: LABELS.save }).click();
  await page.waitForSelector('.sheet:has-text("' + LABELS.confirmTitle + '")', { timeout: 6000 });
  await page.locator('.sheet').last().getByRole('button', { name: LABELS.cancel }).click();
  await page.waitForTimeout(1200);

  const afterCancel = await page.evaluate(async (id) => {
    const ws = localStorage.getItem('kolibri.workspace');
    const rows = await (await fetch(`/api/workspaces/${ws}/cycles`, { credentials: 'include' })).json();
    const cycle = (rows.cycles ?? rows).find((one) => one.id === id);
    return (cycle.projects ?? []).length;
  }, built.cycleId);
  if (afterCancel !== 2) throw new Error(`declining the confirm re-scoped it anyway (${afterCancel} projects)`);

  // And now through.
  await page.locator('.sheet').last().getByRole('button', { name: LABELS.save }).click();
  await page.waitForTimeout(700);
  if (await page.locator('.sheet').count() > 1) {
    await page.locator('.sheet').last().getByRole('button', { name: LABELS.save }).click();
  }
  await page.waitForTimeout(1800);

  const landed = await page.evaluate(async (info) => {
    const ws = localStorage.getItem('kolibri.workspace');
    const json = async (url) => (await fetch(url, { credentials: 'include' })).json();
    const rows = await json(`/api/workspaces/${ws}/cycles`);
    const cycle = (rows.cycles ?? rows).find((one) => one.id === info.cycleId);
    const tasks = await json(`/api/workspaces/${ws}/tasks?limit=400`);
    const mine = (tasks.tasks ?? tasks).filter((one) => [info.risked, info.kept].includes(one.identifier));
    return {
      owner: cycle.project_id,
      shared: (cycle.projects ?? []).length,
      stillIn: mine.filter((one) => one.cycle_id === info.cycleId).map((one) => one.identifier),
    };
  }, built);

  if (landed.shared) throw new Error(`a list of one should have collapsed to an owner, got ${landed.shared}`);
  if (landed.owner !== built.web) throw new Error('the cycle did not narrow to the project that was left ticked');
  /* The whole point of the warning: it tells you, it does not tidy up for you.
     A task taken out of a sprint as a side effect of an edit is the data loss
     the old create-only toggle was avoiding. */
  if (landed.stillIn.length !== 2) {
    throw new Error(`work was taken out of the cycle: ${landed.stillIn.join(', ') || 'none left'}`);
  }
  console.log(`      ${built.risked} is still in the cycle its project left, and ${built.kept} is untouched`);

  /* Back where the walkthrough was. The sidebar link alone is not enough:
     this step ends on the Cycles tab, and the layout toggle lives on Tasks. */
  await openProject(page);
  await page.click(`.tabs button:has-text("${LABELS.tasksTab}")`);
  await page.click(`button[aria-pressed][title="${LABELS.board}"]`);
  await page.waitForSelector('.board-column', { timeout: 6000 });
});

/**
 * Columns move — through the header menu, which is the same move the drag
 * makes and the only one a script (or a phone) can perform honestly. Right,
 * check, left, check: the board ends the step in the order it began.
 */
await step('reorder board columns and put them back', async () => {
  const names = () => page.locator('.board-column header span.truncate').allInnerTexts();
  const before = await names();
  if (before.length < 2) throw new Error('one column proves nothing');

  await page.locator(`.board-column header button[title="${LABELS.columnMenu}"]`).first().click();
  await page.getByRole('menuitem', { name: LABELS.moveRight }).click();
  await page.waitForTimeout(700);
  const after = await names();
  if (after[0] !== before[1] || after[1] !== before[0]) {
    throw new Error(`moving right: expected ${before[1]} first, saw ${after.slice(0, 2).join(', ')}`);
  }

  await page.locator(`.board-column header button[title="${LABELS.columnMenu}"]`).nth(1).click();
  await page.getByRole('menuitem', { name: LABELS.moveLeft }).click();
  await page.waitForTimeout(700);
  const restored = await names();
  if (restored.join('|') !== before.join('|')) throw new Error('moving back did not restore the order');
  console.log(`     ${before[0]} ⇄ ${before[1]} and back`);
});

/**
 * A column is renamed and deleted from the board itself (KOL-14).
 *
 * The menu used to offer left and right and nothing else. Renaming is checked
 * both ways out of the field: Escape keeps the old name, Enter keeps the new
 * one. Deleting is checked on a column that has cards in it, because that is
 * where it was broken — the state was tombstoned, and every card in it fell
 * off the board, there and on the server, with no column left to draw it in.
 * So the cards are counted before and after, the server is asked where they
 * went, and the toast puts it all back so the board ends as it began.
 */
await step('rename a column from its menu, delete one with cards, undo from the toast', async () => {
  const headers = () => page.locator('.board-column header span.truncate').allInnerTexts();
  const menu = (index) => page.locator(`.board-column header button[title="${LABELS.columnMenu}"]`).nth(index);
  const field = page.getByLabel(LABELS.columnName, { exact: true });
  const original = (await headers())[0];

  const rename = async (name, key) => {
    await menu(0).click();
    await page.getByRole('menuitem', { name: LABELS.renameColumn }).click();
    await field.fill(name);
    await field.press(key);
    await page.waitForTimeout(500);
  };
  await rename('Smoke: not kept', 'Escape');
  if ((await headers())[0] !== original) throw new Error(`Escape renamed ${original} to ${(await headers())[0]}`);
  await rename('Smoke: renamed', 'Enter');
  if ((await headers())[0] !== 'Smoke: renamed') throw new Error(`Enter left the name at ${(await headers())[0]}`);
  await rename(original, 'Enter');
  if ((await headers())[0] !== original) throw new Error(`could not rename it back to ${original}`);

  // The column with the most cards, so the move is measurable.
  const columns = page.locator('.board-column:has(header button)');
  const sizes = [];
  for (let i = 0; i < await columns.count(); i += 1) sizes.push(await columns.nth(i).locator('.task-card').count());
  const at = sizes.indexOf(Math.max(...sizes));
  if (!sizes[at]) throw new Error('no column has a card to move');
  const name = (await headers())[at];
  const cards = await page.locator('.board .task-card').count();
  // Every project has a "Backlog", so the column is found by name inside the
  // project one of its own cards is filed in.
  const witness = (await columns.nth(at).locator('.task-card .mono').first().innerText()).trim();
  const server = () => page.evaluate(async ({ title, identifier }) => {
    const ws = localStorage.getItem('kolibri.workspace');
    const get = async (path) => (await fetch(`/api/workspaces/${ws}/${path}`, { credentials: 'include' })).json();
    const tasks = await get('tasks?limit=400');
    const rows = tasks.tasks ?? tasks;
    const project = rows.find((one) => one.identifier === identifier)?.project_id;
    const states = await get(`states?project_id=${project}`);
    const gone = (states.states ?? states).filter((one) => one.name === title).map((one) => one.id);
    return { states: gone.length, tasks: rows.filter((one) => gone.includes(one.state_id)).length };
  }, { title: name, identifier: witness });
  const serverSays = async (want) => {
    for (let tries = 0; tries < 25; tries += 1) {
      const seen = await server();
      if (want(seen)) return seen;
      await page.waitForTimeout(300);
    }
    return null;
  };

  await menu(at).click();
  await page.getByRole('menuitem', { name: LABELS.deleteColumn }).click();
  const sheet = page.locator('.sheet').last();
  await sheet.waitFor({ timeout: 5000 });
  await sheet.getByRole('button', { name: LABELS.deleteAndMove }).click();
  await page.waitForTimeout(600);
  if ((await headers()).includes(name)) throw new Error(`${name} is still on the board`);
  const left = await page.locator('.board .task-card').count();
  if (left !== cards) throw new Error(`${cards} cards before the delete, ${left} after — the column took ${cards - left} with it`);
  if (!(await serverSays((seen) => seen.states === 0))) throw new Error(`the server still lists ${name}`);

  await page.locator(`.toast:has-text("${name}") button:has-text("${LABELS.undo}")`).click();
  await page.waitForTimeout(600);
  const back = (await headers()).indexOf(name);
  if (back === -1) throw new Error(`undo did not bring ${name} back`);
  const returned = await columns.nth(back).locator('.task-card').count();
  if (returned !== sizes[at]) throw new Error(`${name} came back with ${returned} cards, not ${sizes[at]}`);
  if (!(await serverSays((seen) => seen.states === 1 && seen.tasks >= sizes[at]))) {
    throw new Error(`undo put ${name} back on the board but not on the server`);
  }
  console.log(`     renamed and back; ${name} deleted with ${sizes[at]} cards kept, and undone`);
});

/**
 * A new column asks what the work in it is, with the answer filled in.
 *
 * It asked for a name and filed every column under "not started", so whatever
 * somebody put under "Rejected" went on being due and open. The name is the
 * locale's own, because the guess is made from words in each of them; what it
 * comes to is asked of the server. The column is deleted again at the end.
 */
await step('a column called "rejected" is not one of open work', async () => {
  await page.locator('.board-add').getByRole('button', { name: LABELS.addColumn }).click();
  const form = page.locator('.board-add form');
  await form.locator('input').fill(LABELS.rejected);
  const guess = await form.locator('select').inputValue();
  if (guess !== 'cancelled') throw new Error(`"${LABELS.rejected}" is taken for "${guess}"`);
  await form.locator('input').press('Enter');
  await page.locator('.board-column header', { hasText: LABELS.rejected }).waitFor({ timeout: 5000 });
  if (await form.locator('input').inputValue()) throw new Error('the form kept the name of the column it added');
  await form.locator('input').press('Escape');

  const stored = await page.evaluate(async (name) => {
    const ws = localStorage.getItem('kolibri.workspace');
    for (let tries = 0; tries < 25; tries += 1) {
      const rows = await (await fetch(`/api/workspaces/${ws}/states`, { credentials: 'include' })).json();
      const row = (rows.states ?? rows).find((one) => one.name === name);
      if (row) {
        await fetch(`/api/states/${row.id}`, { method: 'DELETE', credentials: 'include' });
        return row.group_key;
      }
      await new Promise((resolve) => { setTimeout(resolve, 300); });
    }
    return null;
  }, LABELS.rejected);
  if (stored !== 'cancelled') throw new Error(`the server has it as "${stored}"`);
  await page.locator('.board-column header', { hasText: LABELS.rejected }).waitFor({ state: 'detached', timeout: 8000 });
  console.log(`     "${LABELS.rejected}" is a column of dropped work`);
});

/**
 * A card can be deleted from its own menu.
 *
 * The board had no way to delete at all, so a duplicate could only be
 * cancelled — and a cancelled task stays in every list, count and search as
 * work somebody chose not to do. Declined first, because a confirmation nobody
 * can back out of is not one; then through, and back from the toast, so the
 * board ends the step as it began. The last card rather than the first: the
 * next step opens the first one.
 */
await step('delete a card from its menu, decline once, undo from the toast', async () => {
  const identifier = (await page.locator('.board .task-card .mono').last().innerText()).trim();
  const card = page.locator(`.board .task-card:has(.mono:text-is("${identifier}"))`);
  const listed = () => page.evaluate(async (id) => {
    const ws = localStorage.getItem('kolibri.workspace');
    const rows = await (await fetch(`/api/workspaces/${ws}/tasks?limit=400`, { credentials: 'include' })).json();
    return (rows.tasks ?? rows).some((one) => one.identifier === id);
  }, identifier);
  // The write goes through the outbox, so the server is asked until it agrees.
  const serverSays = async (want) => {
    for (let tries = 0; tries < 25; tries += 1) {
      if (await listed() === want) return true;
      await page.waitForTimeout(300);
    }
    return false;
  };
  const ask = async () => {
    await card.locator(`button[aria-label="${LABELS.moreActions}"]`).click();
    await page.getByRole('menuitem', { name: LABELS.deleteTask }).click();
    await page.waitForSelector(`.sheet:has-text("${LABELS.confirmTitle}")`, { timeout: 5000 });
  };

  await ask();
  const question = await page.locator('.sheet').last().innerText();
  if (!question.includes(identifier)) throw new Error(`the confirmation does not name ${identifier}: "${question}"`);
  await page.locator('.sheet').last().getByRole('button', { name: LABELS.cancel }).click();
  await page.waitForTimeout(600);
  if (!(await card.count())) throw new Error('declining deleted the card anyway');

  await ask();
  await page.locator('.sheet').last().getByRole('button', { name: LABELS.confirmDelete, exact: true }).click();
  await page.waitForTimeout(400);
  if (await card.count()) throw new Error(`${identifier} is still on the board`);
  if (!(await serverSays(false))) throw new Error(`the server still lists ${identifier}`);

  await page.locator(`.toast:has-text("${identifier}") button`).click();
  await card.waitFor({ timeout: 5000 });
  if (!(await serverSays(true))) throw new Error(`undo put ${identifier} back on the board but not on the server`);
  console.log(`     ${identifier}: declined, deleted, back from the toast`);
});

await step('open task detail + comment', async () => {
  await page.click('.task-card');
  await page.waitForSelector('.sheet', { timeout: 5000 });
  const title = await page.locator('.sheet .task-title').inputValue();
  console.log('     task:', title.slice(0, 40));
});

/**
 * The filter box every picker in the app shares.
 *
 * Ten lists hang off `MenuButton`: assignees, labels, states, the parent task,
 * relations, saved views, the bulk bar and quick add. All ten filtered with one
 * `toLowerCase().includes()`, which asks that the words be adjacent, in order,
 * and spelt exactly — so a surname typed before a first name found nobody, and
 * `jorg` never found "Jörg". A unit test on the matcher cannot see that a call
 * site is not using it; opening the menu can.
 *
 * The umlaut is not the case asserted here, because nobody in the demo
 * workspace has one. The surname-first case fails on the old code just as
 * plainly and is in front of us.
 */
await step('a picker finds a name by its second word', async () => {
  const menu = page.locator(`.sheet button[title="${LABELS.assignees}"], .sheet button[aria-label="${LABELS.assignees}"]`).first();
  await menu.click();
  const box = page.locator(`input[placeholder="${LABELS.filterBox}"]`).first();
  await box.waitFor({ timeout: 5000 });

  // The name, not the row: the row starts with an avatar, which draws the
  // person's initials as text of its own.
  const rows = page.locator('[role=menuitem]');
  const names = rows.locator('span.flex-1');
  const everyone = await rows.count();
  if (everyone < 2) throw new Error(`the assignee menu offered ${everyone} people`);
  const whole = (await names.first().innerText()).trim();
  const [given, family] = whole.split(/\s+/);
  if (!family) throw new Error(`"${whole}" is one word, and this case needs two`);

  // The surname on its own, then both the wrong way round. A substring finds
  // the first and not the second; words that stand on their own find both.
  await box.fill(family);
  await page.waitForTimeout(400);
  const one = await rows.count();
  if (one !== 1) throw new Error(`"${family}" left ${one} rows, not 1`);
  await box.fill(`${family} ${given}`);
  await page.waitForTimeout(400);
  const reversed = await rows.count();
  if (reversed !== 1) throw new Error(`"${family} ${given}" left ${reversed} rows, not 1`);
  if (!(await names.first().innerText()).includes(family)) throw new Error('and it is the wrong person');
  console.log(`     "${family} ${given}" still finds ${whole}`);

  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
});

/**
 * Somebody is put on a task without the mouse being touched.
 *
 * The box took what was typed and handed Enter and the arrows to a menu that
 * did nothing with them: a list narrowed to the one right person, and no key
 * that chose her. Two people in one visit, because the menu used to shut after
 * each; the second name is typed straight over the first, which is what the
 * selected text is for. Everybody is put back the same way.
 */
await step('two people are assigned with the keyboard only', async () => {
  const menu = page.locator(`.sheet button[title="${LABELS.assignees}"], .sheet button[aria-label="${LABELS.assignees}"]`).first();
  const names = page.locator('[role=menuitem] span.flex-1');
  // What a screen reader is told is what Enter is about to choose, so the row is
  // read from there and not from what is painted.
  const standingOn = () => page.evaluate(() => {
    const row = document.getElementById(document.activeElement?.getAttribute('aria-activedescendant') ?? '');
    return row && { name: row.querySelector('span.flex-1').textContent, ticked: row.hasAttribute('data-selected') };
  });

  await menu.focus();
  await page.keyboard.press('Enter');
  await names.first().waitFor({ timeout: 5000 });
  const people = (await names.allInnerTexts()).slice(-2);
  if (await standingOn()) throw new Error('a menu nobody has touched already stands on a row');

  const toggle = async (name) => {
    await page.keyboard.type(name);
    await page.waitForTimeout(150);
    const row = await standingOn();
    if (row?.name !== name) throw new Error(`typing "${name}" stands on ${row?.name ?? 'nothing'}`);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(250);
    const after = await standingOn();
    if (!after) throw new Error('the menu closed after one person');
    if (after.ticked === row.ticked) throw new Error(`Enter on ${name} changed nothing`);
  };
  for (const name of people) await toggle(name);
  for (const name of people) await toggle(name);

  // Into the list with the arrows, and back out of it to the box.
  await page.keyboard.press('Delete');
  await page.keyboard.press('ArrowDown');
  const first = await standingOn();
  await page.keyboard.press('ArrowDown');
  const second = await standingOn();
  if (!first || !second || first.name === second.name) throw new Error('the arrows do not walk the list');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  if (await standingOn()) throw new Error('there is no way back from the list to the box');

  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  if (!(await menu.evaluate((button) => button === document.activeElement))) throw new Error('Escape did not give the button its focus back');
  console.log(`     ${people.join(' and ')}, on and off again`);
});
await page.screenshot({ path: `${shots}/3-task.png` });

await step('create task through quick add', async () => {
  await page.keyboard.press('Escape');
  await newTask(page);
  await page.fill('.sheet input >> nth=0', 'Playwright smoke task');
  await page.click(`button:has-text("${LABELS.createTask}")`);
  await page.waitForTimeout(1200);
});

/**
 * A card dropped onto a project in the sidebar.
 *
 * A sidebar row used to accept the drop and then do nothing with it: both a
 * card and a project handed over `text/plain`, so the row could not tell them
 * apart, called the reparent path, found no project being dragged and returned.
 * It looked like it would work for as long as the pointer was down.
 *
 * Driven with a real drag rather than by calling the handler, because the half
 * that was broken was `dataTransfer` — a test that dispatched the drop directly
 * would have passed against the bug.
 *
 * The task is made here rather than borrowed. Moving one is the whole point of
 * the step, and a step that consumes what a later one reads is a step that
 * passes once.
 */
await step('a card dragged onto a project in the sidebar is filed there', async () => {
  await page.keyboard.press('Escape');
  await openProject(page);
  await page.click(`button[aria-pressed][title="${LABELS.board}"]`);
  await page.waitForSelector('.board-column', { timeout: 6000 });

  await newTask(page);
  await page.fill('.sheet input >> nth=0', 'Smoke: filed elsewhere');
  await page.click(`button:has-text("${LABELS.createTask}")`);
  await page.waitForTimeout(1400);

  const onBoard = () => page.locator('.task-card').filter({ hasText: 'Smoke: filed elsewhere' });
  await onBoard().first().waitFor({ timeout: 6000 });

  await onBoard().first().dragTo(page.locator('.sidebar .nav-project:has-text("Public API")').first());
  await page.waitForTimeout(1500);

  if (await onBoard().count()) throw new Error('the card is still on the board it was dragged off');

  // And the server agrees — the half a purely local move cannot prove, and the
  // half that decides whether the column it landed in actually exists there.
  const landed = await page.evaluate(async () => {
    const ws = localStorage.getItem('kolibri.workspace');
    const json = async (url) => (await fetch(url, { credentials: 'include' })).json();
    const tasks = await json(`/api/workspaces/${ws}/tasks?limit=200`);
    const task = (tasks.tasks ?? tasks).find((one) => one.title === 'Smoke: filed elsewhere');
    if (!task) return null;
    const projects = await json(`/api/workspaces/${ws}/projects`);
    const states = await json(`/api/workspaces/${ws}/states`);
    const state = (states.states ?? states).find((one) => one.id === task.state_id);
    return {
      identifier: task.identifier,
      project: (projects.projects ?? projects).find((one) => one.id === task.project_id)?.name ?? '(gone)',
      stateBelongsHere: !!state && state.project_id === task.project_id,
    };
  });
  if (!landed) throw new Error('the task is not on the server at all');
  if (landed.project !== 'Public API') throw new Error(`it was filed under ${landed.project}`);
  if (!landed.stateBelongsHere) throw new Error('it landed in a column belonging to the project it left');
  // The address somebody may already have pasted somewhere does not change.
  if (!/^WEB-/.test(landed.identifier)) throw new Error(`the identifier became ${landed.identifier}`);
  console.log('     ', landed.identifier, 'is now in', landed.project, 'and in a column that project has');

  /*
   * And no card is left looking disabled.
   *
   * The board dimmed the card being dragged and cleared that only when one
   * landed in one of its own columns. Every other ending — a project in the
   * sidebar, a row that refused it, a release over nothing, Escape — left the
   * card sitting at 45% opacity until the board was rebuilt, which reads as a
   * task that has been switched off. `dragend` is the event that fires for all
   * of them, and this is the check that says so.
   */
  const faded = () => page.locator('.task-card').evaluateAll(
    (nodes) => nodes.filter((node) => getComputedStyle(node).opacity !== '1')
      .map((node) => node.querySelector('.mono')?.textContent?.trim() ?? '?'));
  if ((await faded()).length) throw new Error(`greyed out after the move: ${(await faded()).join(', ')}`);

  // The ending that reproduced it: a drop the row declines, because the task is
  // already filed there.
  await page.locator('.task-card').first().dragTo(page.locator('.sidebar .nav-project:has-text("Website")').first());
  await page.waitForTimeout(900);
  const stuck = await faded();
  if (stuck.length) throw new Error(`greyed out after a refused drop: ${stuck.join(', ')}`);
  if (await page.locator('.drop-line').count()) throw new Error('a drop line outlived the drag');
});

/**
 * The move, from a screen that is not a board.
 *
 * The drag above is the oldest way in and reaches the fewest people: a phone
 * has no HTML5 drag, a keyboard has none at all, and the card it starts from
 * only exists on one of five layouts. A task opened from a list, a table, a
 * search hit, the calendar, My work or a pasted link had no way out of its
 * project at all — the rule had been in `@kolibri/shared` for as long as the
 * drag had, and six screens could not reach it.
 *
 * So this is the same move through the sheet's own picker, and it checks the
 * part a unit test cannot: that the control is on the screen, that the menu is
 * built from the projects that can hold a task, and that the sub-task made in
 * the same breath went with its parent rather than staying behind on a board
 * nobody would think to look at.
 */
await step('a task filed from the sheet takes its sub-tasks with it', async () => {
  await page.keyboard.press('Escape');
  await openProject(page);
  await page.waitForTimeout(600);

  await newTask(page);
  await page.fill('.sheet input >> nth=0', 'Smoke: refiled from the sheet');
  await page.click(`button:has-text("${LABELS.createTask}")`);
  await page.waitForTimeout(1400);

  await page.locator('.task-card, .task-row').filter({ hasText: 'Smoke: refiled from the sheet' }).first().click();
  await page.waitForSelector('.sheet', { timeout: 6000 });
  await page.waitForTimeout(500);
  const parent = (await page.locator('.sheet .mono').first().innerText()).trim();

  await page.getByPlaceholder(LABELS.addSubtask).fill('Smoke: and its part');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1200);

  const picker = page.locator(`.sheet button[title="${LABELS.moveToProject}"]`);
  if (!(await picker.count())) throw new Error('the sheet offers no way to change the project');
  const was = (await picker.innerText()).trim();
  if (!was.includes('Website')) throw new Error(`the picker says "${was}" rather than the project it is in`);

  await picker.click();
  await page.waitForTimeout(400);
  const offered = page.locator('[role=menuitem], [role=menuitemradio]');
  const names = (await offered.allInnerTexts()).map((one) => one.trim()).filter(Boolean);
  // Its own project is not a destination, and neither is a container.
  if (names.some((one) => one === 'Website')) throw new Error('the picker offered the project it is already in');
  const target = offered.filter({ hasText: 'Public API' }).first();
  if (!(await target.count())) throw new Error(`no destination to pick from: ${names.join(', ')}`);
  await target.click();
  await page.waitForTimeout(1500);

  // Said out loud, with the column it is in now and the way back, because the
  // sheet has gone on to the next task of the list and shows neither.
  const said = (await page.locator(`.toast:has-text("${parent}")`).innerText()).replace(/\s+/g, ' ');
  if (!said.includes('Public API')) throw new Error(`the move was not said: "${said}"`);
  if (!said.includes(LABELS.undo)) throw new Error(`the move cannot be taken back: "${said}"`);
  const next = (await page.locator('.sheet .mono').first().innerText()).trim();
  if (next === parent) throw new Error('the sheet stayed on the task that left the list');

  /*
   * And the server agrees about both rows — the half a local move cannot
   * prove. The sub-task is the one that was silently left behind: it is not on
   * the screen that performed the move, so nothing about the sheet would have
   * shown it staying put.
   */
  const landed = await page.evaluate(async (identifier) => {
    const ws = localStorage.getItem('kolibri.workspace');
    const json = async (url) => (await fetch(url, { credentials: 'include' })).json();
    const rows = await json(`/api/workspaces/${ws}/tasks?limit=400`);
    const tasks = rows.tasks ?? rows;
    const projects = await json(`/api/workspaces/${ws}/projects`);
    const states = await json(`/api/workspaces/${ws}/states`);
    const name = (id) => (projects.projects ?? projects).find((one) => one.id === id)?.name ?? '(gone)';
    const where = (task) => {
      const state = (states.states ?? states).find((one) => one.id === task.state_id);
      return {
        identifier: task.identifier,
        project: name(task.project_id),
        stateBelongsHere: !!state && state.project_id === task.project_id,
      };
    };
    const top = tasks.find((one) => one.identifier === identifier);
    const child = tasks.find((one) => one.title === 'Smoke: and its part');
    return { top: top && where(top), child: child && where(child) };
  }, parent);

  if (!landed.top) throw new Error(`${parent} is not on the server at all`);
  if (landed.top.project !== 'Public API') throw new Error(`${parent} was filed under ${landed.top.project}`);
  if (!landed.top.stateBelongsHere) throw new Error('it landed in a column belonging to the project it left');
  if (!landed.child) throw new Error('the sub-task is not on the server at all');
  if (landed.child.project !== 'Public API') throw new Error(`the sub-task stayed in ${landed.child.project}`);
  if (!landed.child.stateBelongsHere) throw new Error('the sub-task kept a column of the project it left');
  if (!/^WEB-/.test(landed.top.identifier)) throw new Error(`the identifier became ${landed.top.identifier}`);
  console.log('     ', landed.top.identifier, 'and', landed.child.identifier, 'are both in Public API; the sheet went on to', next);
});

/**
 * And the same for a milestone, which had the gap one step longer.
 *
 * A milestone's scope was chosen on the one-line form that made it and never
 * again, because it had no editor at all: the name went in a text box, the
 * target date was an input on the card, and the scope was a dropdown beside the
 * box that vanished on submit. So there was nowhere for a warning to sit, which
 * is the reason the cycle got this first. It has a sheet now, the cycle's twin.
 *
 * Checked the same way and for the same reason: that the control is there on an
 * *existing* milestone with its stored scope selected, and that narrowing it
 * names what it would leave behind before the save rather than after.
 */
await step('an existing milestone can be re-scoped, and says what that costs', async () => {
  await page.keyboard.press('Escape');

  const label = `Smoke: milestone ${Date.now().toString(36)}`;
  const built = await page.evaluate(async (name) => {
    const ws = localStorage.getItem('kolibri.workspace');
    const call = async (path, body) => {
      const response = await fetch(path, {
        method: body ? 'POST' : 'GET',
        headers: body ? { 'content-type': 'application/json' } : {},
        credentials: 'include',
        body: body ? JSON.stringify(body) : undefined,
      });
      return response.json();
    };
    const all = await call(`/api/workspaces/${ws}/projects`);
    const projects = all.projects ?? all;
    const web = projects.find((one) => one.name === 'Website');
    const api = projects.find((one) => one.name === 'Public API');
    const milestone = await call(`/api/workspaces/${ws}/modules`, {
      project_id: null, projects: [web.id, api.id], name,
    });
    const risked = await call(`/api/workspaces/${ws}/tasks`, {
      project_id: api.id, title: 'Smoke: milestone work at risk', module_id: milestone.id,
    });
    const kept = await call(`/api/workspaces/${ws}/tasks`, {
      project_id: web.id, title: 'Smoke: milestone work kept', module_id: milestone.id,
    });
    return { web: web.id, moduleId: milestone.id, risked: risked.identifier, kept: kept.identifier };
  }, label);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.sidebar', { timeout: 15000 });
  await page.waitForTimeout(2500);
  await closeTour(page);
  await openProject(page);
  await page.click(`.tabs button:has-text("${LABELS.planTab}")`);
  await page.click(`button[aria-pressed]:has-text("${LABELS.modulesTab}")`);
  await page.waitForSelector('.grid > div', { timeout: 6000 });

  // The tab leads with a button now; the scope used to be a dropdown beside a
  // text box, which is why it could only ever be set once.
  await page.locator('button', { hasText: LABELS.newModule }).first().waitFor({ timeout: 5000 })
    .catch(() => { throw new Error('the Modules tab offers no way to make one'); });

  const card = page.locator('.grid > div').filter({ hasText: label }).first();
  await card.locator(`button[aria-label="${LABELS.moreActions}"]`).click();
  await page.getByRole('menuitem', { name: LABELS.edit }).click();
  await page.waitForSelector('.sheet #m-scope', { timeout: 6000 });

  const shown = await page.locator('.sheet #m-scope').inputValue();
  if (shown !== 'some') throw new Error(`a shared milestone reopened on "${shown}" rather than its own scope`);

  await page.locator('.sheet .check-row').filter({ hasText: 'Public API' }).locator('input').uncheck();
  await page.waitForTimeout(600);

  const sheet = await page.locator('.sheet').innerText();
  if (!sheet.includes(built.risked)) throw new Error(`the warning does not name ${built.risked}`);
  if (sheet.includes(built.kept)) throw new Error(`the warning names ${built.kept}, whose project is still covered`);

  await page.locator('.sheet').last().getByRole('button', { name: LABELS.save }).click();
  await page.waitForSelector('.sheet:has-text("' + LABELS.confirmTitle + '")', { timeout: 6000 });
  await page.locator('.sheet').last().getByRole('button', { name: LABELS.cancel }).click();
  await page.waitForTimeout(1200);

  const afterCancel = await page.evaluate(async (id) => {
    const ws = localStorage.getItem('kolibri.workspace');
    const rows = await (await fetch(`/api/workspaces/${ws}/modules`, { credentials: 'include' })).json();
    return ((rows.modules ?? rows).find((one) => one.id === id).projects ?? []).length;
  }, built.moduleId);
  if (afterCancel !== 2) throw new Error(`declining the confirm re-scoped it anyway (${afterCancel} projects)`);

  await page.locator('.sheet').last().getByRole('button', { name: LABELS.save }).click();
  await page.waitForTimeout(700);
  if (await page.locator('.sheet').count() > 1) {
    await page.locator('.sheet').last().getByRole('button', { name: LABELS.save }).click();
  }
  await page.waitForTimeout(1800);

  const landed = await page.evaluate(async (info) => {
    const ws = localStorage.getItem('kolibri.workspace');
    const json = async (url) => (await fetch(url, { credentials: 'include' })).json();
    const rows = await json(`/api/workspaces/${ws}/modules`);
    const milestone = (rows.modules ?? rows).find((one) => one.id === info.moduleId);
    const tasks = await json(`/api/workspaces/${ws}/tasks?limit=400`);
    const mine = (tasks.tasks ?? tasks).filter((one) => [info.risked, info.kept].includes(one.identifier));
    return {
      owner: milestone.project_id,
      shared: (milestone.projects ?? []).length,
      stillIn: mine.filter((one) => one.module_id === info.moduleId).map((one) => one.identifier),
    };
  }, built);

  if (landed.shared) throw new Error(`a list of one should have collapsed to an owner, got ${landed.shared}`);
  if (landed.owner !== built.web) throw new Error('the milestone did not narrow to the project left ticked');
  if (landed.stillIn.length !== 2) {
    throw new Error(`work was taken out of the milestone: ${landed.stillIn.join(', ') || 'none left'}`);
  }
  console.log(`      ${built.risked} is still in the milestone its project left, and ${built.kept} is untouched`);

  await openProject(page);
  await page.click(`.tabs button:has-text("${LABELS.tasksTab}")`);
  await page.click(`button[aria-pressed][title="${LABELS.board}"]`);
  await page.waitForSelector('.board-column', { timeout: 6000 });
});

/**
 * The same move for a selection, which is the one bulk action that works
 * across projects.
 *
 * State, labels and a cycle are a project's own vocabulary and the bar hides
 * them for a mixed selection; "file all of this over there" means the same
 * thing whatever the rows start out as, and a mixed selection is exactly when
 * somebody is tidying up.
 *
 * Its two tasks are made here and ticked by name, for the reason the drag step
 * gives: a step that consumes what a later one reads is a step that passes
 * once. It leaves the project on the layout it found it on for the same reason.
 *
 * Moved, taken back, and moved again: the undo is one press for the lot, and it
 * has to reach the server and not only the screen.
 */
await step('a selection is filed elsewhere in one go, and taken back in one', async () => {
  await page.keyboard.press('Escape');
  await openProject(page);
  await page.waitForTimeout(600);

  const titles = ['Smoke: two of a kind', 'Smoke: and the other one'];
  for (const title of titles) {
    await newTask(page);
    await page.fill('.sheet input >> nth=0', title);
    await page.click(`button:has-text("${LABELS.createTask}")`);
    await page.waitForTimeout(1200);
    await page.keyboard.press('Escape');
  }

  await page.click(`button[aria-pressed][title="${LABELS.list}"]`);
  await page.waitForSelector('.task-row', { timeout: 6000 });

  const picked = [];
  const bar = page.locator('.selection-bar');
  const refile = async () => {
    picked.length = 0;
    for (const title of titles) {
      const row = page.locator('.task-row').filter({ hasText: title }).first();
      await row.waitFor({ timeout: 6000 });
      // A list row spells its identifier in `.id`; only a board card uses `.mono`.
      picked.push((await row.locator('.id').first().innerText()).trim());
      await row.locator(`input[aria-label="${LABELS.selectRow}"]`).check();
    }
    await bar.waitFor({ timeout: 5000 });
    const button = bar.locator(`button[title="${LABELS.moveToProject}"]`);
    if (!(await button.count())) throw new Error('the selection bar offers no project');
    await button.click();
    await page.waitForTimeout(400);
    await page.locator('[role=menuitem], [role=menuitemradio]').filter({ hasText: 'Mobile app' }).first().click();
    await page.waitForTimeout(1600);
    if (await bar.count()) throw new Error('the selection outlived the move');
  };
  /** Which of the picked tasks the server has somewhere other than in this project. */
  const notIn = (name) => page.evaluate(async ([identifiers, wanted]) => {
    const ws = localStorage.getItem('kolibri.workspace');
    const json = async (url) => (await fetch(url, { credentials: 'include' })).json();
    const rows = await json(`/api/workspaces/${ws}/tasks?limit=400`);
    const projects = await json(`/api/workspaces/${ws}/projects`);
    const id = (projects.projects ?? projects).find((one) => one.name === wanted)?.id;
    return (rows.tasks ?? rows)
      .filter((task) => identifiers.includes(task.identifier) && task.project_id !== id)
      .map((task) => task.identifier);
  }, [picked, name]);

  await refile();
  let stranded = await notIn('Mobile app');
  if (stranded.length) throw new Error(`still where they were: ${stranded.join(', ')}`);

  // The next one ticked while the last is still being said.
  const next = page.locator(`.task-row input[aria-label="${LABELS.selectRow}"]`).first();
  await next.check();
  await bar.waitFor({ timeout: 5000 });
  const covered = await underMessages(page);
  if (covered.length) throw new Error(`the message lies on ${covered.join(', ')}`);
  // Its menus open upwards, into the place where the message stands.
  await bar.getByRole('button', { name: LABELS.priority }).click();
  await page.waitForTimeout(400);
  const hidden = await underMessages(page, CHOICES);
  if (hidden.length) throw new Error(`the message lies on ${hidden.join(', ')} in the menu`);
  await page.keyboard.press('Escape');
  await next.uncheck();

  await page.locator(`.toast:has-text("Mobile app") button:has-text("${LABELS.undo}")`).last().click();
  await page.waitForTimeout(1200);
  stranded = await notIn('Website');
  if (stranded.length) throw new Error(`the undo left these behind: ${stranded.join(', ')}`);

  await refile();
  stranded = await notIn('Mobile app');
  if (stranded.length) throw new Error(`still where they were the second time: ${stranded.join(', ')}`);
  console.log('     ', picked.join(' and '), 'are in Mobile app');

  // Left on the layout the step before it was using.
  await page.click(`button[aria-pressed][title="${LABELS.board}"]`);
  await page.waitForSelector('.board-column', { timeout: 6000 });
});

/**
 * The way back up from a sub-task.
 *
 * A task sheet has always listed what is under it and never said what it was
 * under: the link ran one way, so from a child the only way to the parent was
 * remembering which one it was. Three things have to hold — the trail is there,
 * it goes somewhere, and the field that sets it refuses the choices that would
 * make a loop.
 *
 * The loop half is worth a browser rather than a unit test: `family.test.ts`
 * proves the arithmetic, and this proves the menu is actually built from it.
 */
await step('a sub-task can find its way back to its parent', async () => {
  await page.keyboard.press('Escape');
  await openProject(page);
  await page.waitForTimeout(600);
  // Either layout: an earlier step leaves this project on the board, and which
  // view a device last chose is not what this step is about.
  await page.locator('.task-card, .task-row').first().click();
  await page.waitForSelector('.sheet', { timeout: 6000 });
  await page.waitForTimeout(500);

  const parent = (await page.locator('.sheet .mono').first().innerText()).trim();
  if (!/^WEB-\d+$/.test(parent)) throw new Error(`opened something that is not a task: ${parent}`);
  if (await page.locator('.sheet .parent-trail').count()) throw new Error('a task with no parent drew a trail anyway');

  await page.getByPlaceholder(LABELS.addSubtask).fill('Smoke: a part of something');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1200);
  await page.locator('.sheet button', { hasText: 'Smoke: a part of something' }).first().click();
  await page.waitForTimeout(900);

  const trail = page.locator('.sheet .parent-trail');
  if (!(await trail.count())) throw new Error('the sub-task shows no way up');
  const shown = await trail.innerText();
  if (!shown.includes(parent)) throw new Error(`the trail says "${shown.replace(/\n/g, ' ')}", not ${parent}`);

  const child = (await page.locator('.sheet .mono').first().innerText()).trim();
  await trail.locator('button').first().click();
  await page.waitForTimeout(900);
  const landed = (await page.locator('.sheet .mono').first().innerText()).trim();
  if (landed !== parent) throw new Error(`the trail led to ${landed} rather than ${parent}`);

  // And the field cannot be used to make a circle. It is one of the fields a
  // task keeps folded until somebody asks for them or fills one in.
  if (!(await page.locator(`.sheet button[title="${LABELS.taskParent}"]`).count())) {
    await page.locator('.sheet button', { hasText: LABELS.moreFields }).first().click();
  }
  await page.locator(`.sheet button[title="${LABELS.taskParent}"]`).first().click();
  await page.waitForTimeout(400);
  const offered = await page.getByRole('menuitem').allInnerTexts();
  await page.keyboard.press('Escape');
  if (offered.some((one) => one.includes(parent))) throw new Error('a task is offered as its own parent');
  if (offered.some((one) => one.includes(child))) throw new Error('a task is offered its own child as a parent');
  if (!offered.length) throw new Error('the parent menu is empty, so it proves nothing');
  console.log(`     ${child} leads back to ${parent}, and neither is offered as its parent (${offered.length} that are)`);
  // Opened a task from a task, so this is a stack rather than one sheet.
  await closeSheets(page);
});

/**
 * What a task is, said at the moment it is made.
 *
 * This step used to be about work item types: the create form offered a
 * project, a state, a priority, an assignee, a due date and a template, and no
 * type at all, while the task's own sheet had a picker for one. Types are gone
 * — a task carries labels and nothing else answers that question — and the
 * check that matters is the same one it always was: what the form says on the
 * way in has to be what the server stored on the way out.
 */
await step('a task can be told what it is on the way in', async () => {
  await page.keyboard.press('Escape');
  await newTask(page);
  // `*label` is the quick-add syntax the form advertises in its own help.
  await page.fill('.sheet input >> nth=0', 'Smoke: labelled on creation *bug');
  // The line is parsed as it is typed, and the form is what carries the result
  // into the task. Clicking create in the same tick as the fill submits what
  // the box said before anything had read it.
  await page.waitForTimeout(400);
  // What the form says it understood, kept for the failure message: "no label
  // arrived" and "the line was never read" are different bugs.
  const understood = (await page.locator('.sheet').innerText()).split('\n').slice(0, 6).join(' / ');
  await page.click(`button:has-text("${LABELS.createTask}")`);
  await page.waitForTimeout(1500);

  const carried = await page.evaluate(async () => {
    const ws = localStorage.getItem('kolibri.workspace');
    const json = async (url) => (await fetch(url, { credentials: 'include' })).json();
    const tasks = await json(`/api/workspaces/${ws}/tasks?limit=200`);
    const task = (tasks.tasks ?? tasks).find((one) => one.title.startsWith('Smoke: labelled on creation'));
    if (!task) return null;
    const labels = await json(`/api/workspaces/${ws}/labels`);
    const all = labels.labels ?? labels;
    return (task.labels ?? []).map((id) => all.find((one) => one.id === id)?.name ?? '(gone)');
  });
  if (carried === null) throw new Error('the task never reached the server');
  if (!carried.some((name) => /bug/i.test(name))) {
    throw new Error(`typed *bug, server stored ${JSON.stringify(carried)} — the form said: ${understood}`);
  }
  console.log(`     chosen on creation and kept: ${carried.join(', ')}`);
});

await step('task reached the server', async () => {
  const res = await page.request.get(`${base}/api/health`);
  const body = await res.json();
  if (!body.seq) throw new Error('no seq');
  const search = await page.request.get(`${base}/api/workspaces/${await page.evaluate(() => localStorage.getItem('kolibri.workspace'))}/search?q=playwright`);
  const data = await search.json();
  if (!data.results.length) throw new Error('task not indexed on server');
  console.log('     server found:', data.results[0].title);
});

/**
 * A label deleted out from under the tasks that carry it.
 *
 * A task stores label ids, and deleting a label does not go and edit every task
 * holding it — so a stale id is a normal state, not a corrupt one. Every place
 * that shows labels resolves the id and skips what is gone; the count on the
 * task's own label button did not, and went on reporting "1 label" over a menu
 * with nothing ticked and a row of chips showing none.
 *
 * It is asserted here rather than in a unit test because the whole of it is the
 * round trip: a real delete, a real sync, and a real render afterwards.
 *
 * The label is made here rather than borrowed from the project's own. The first
 * draft took the first one it found, and since the step's whole job is to
 * delete it, a second run ate the next one and a fourth run failed for having
 * nothing left. A step that consumes what it depends on passes exactly once.
 */
await step('a deleted label stops being counted on the tasks that had it', async () => {
  const ws = await page.evaluate(() => localStorage.getItem('kolibri.workspace'));
  const made = await page.evaluate(async (workspace) => {
    const json = async (url, init) => (await fetch(url, { credentials: 'include', ...init })).json();
    const projects = await json(`/api/workspaces/${workspace}/projects`);
    const project = (projects.projects ?? projects)[0];
    const label = await json(`/api/workspaces/${workspace}/labels`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ project_id: project.id, name: 'smoke-throwaway', color: '#f59e0b' }),
    }).then((made) => made.label ?? made);
    if (!label?.id) return null;
    const task = await json(`/api/workspaces/${workspace}/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Smoke: stale label', project_id: project.id, labels: [label.id] }),
    });
    return { label: label.id, name: label.name, task: (task.task ?? task).id };
  }, ws);
  if (!made) throw new Error('could not create a label to delete');

  /**
   * What the task's own label button says about itself.
   *
   * Found by its title, which is translated — so the title comes from the table
   * above rather than from a word in this file. The first version matched
   * `/label/i` and passed in English and German for the same reason: both
   * translations happen to be the English word. French says Étiquettes, found
   * nothing, and read the empty string as "the label was never applied".
   */
  const counted = async () => {
    await page.goto(`${base}/t/${made.task}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(600);
    return page.evaluate((title) => {
      const button = [...document.querySelectorAll('button')]
        .find((one) => (one.getAttribute('title') ?? '') === title);
      return button ? button.textContent.trim() : null;
    }, LABELS.taskLabels);
  };

  const before = await counted();
  // `null` and "not on it" are different failures and were reported as one.
  if (before === null) throw new Error(`no button titled "${LABELS.taskLabels}" on the task`);
  if (!before.includes(made.name)) throw new Error(`the label was not applied — button reads "${before}"`);

  await page.evaluate(async (id) => {
    await fetch(`/api/labels/${id}`, { method: 'DELETE', credentials: 'include' });
  }, made.label);
  await page.waitForTimeout(1500);

  const after = await counted();
  if (after === null) throw new Error(`the label button vanished after the delete`);
  if (/\d/.test(after) || after.includes(made.name)) throw new Error(`still showing a label that was deleted: "${after}"`);
  console.log(`     "${made.name}" deleted — button went from "${before}" to "${after}"`);
});

/**
 * A project, made the way somebody makes one.
 *
 * This walkthrough visited every screen and created a task, a channel, a page
 * and a comment — and never once created a project, which is why *Create
 * project* could sit there doing nothing for four commits. The button was not
 * disabled and threw no error: the port had turned it into `type="button"`
 * inside a `<form onSubmit>`, so clicking it submitted nothing at all.
 *
 * The assertion is therefore not "the form is there" but "the server has it":
 * a screen that looks right is exactly what this bug looked like.
 */
await step('a project can be created, and the server ends up with it', async () => {
  await page.goto(`${base}/projects/new`, { waitUntil: 'networkidle' });
  await closeTour(page);
  const key = `S${Date.now().toString().slice(-4)}`;
  await page.fill('#p-name', `Smoke ${locale} ${key}`);
  await page.fill('#p-key', key);
  await page.click(`form button:has-text("${LABELS.createProject}")`);
  // Landing on the project is the only proof the submit ran at all — the form
  // stays put, silently, when it does not.
  await page.waitForURL(/\/projects\/[0-9a-f-]{8}/, { timeout: 8000 });
  const workspace = await page.evaluate(() => localStorage.getItem('kolibri.workspace'));
  const list = await (await page.request.get(`${base}/api/workspaces/${workspace}/projects`)).json();
  const made = (list.projects ?? list).find?.((project) => project.key === key);
  if (!made) throw new Error(`the project reached no server row (key ${key})`);
  console.log('     project created:', made.name, `(${made.key})`);
});

await step('pages', async () => {
  await page.goto(`${base}/pages`, { waitUntil: 'networkidle' });
  await page.waitForSelector('a[href^="/pages/"]', { timeout: 5000 });
  await page.click('a:has-text("Team handbook")');
  await page.waitForSelector('.md h1', { timeout: 5000 });
});
await page.screenshot({ path: `${shots}/4-page.png` });

/**
 * A board on a canvas keeps running its script after it is redrawn.
 *
 * The first canvas wrote each new render into the frame it already had, which
 * keeps the frame's JavaScript realm — so the seeded Pipeline board, whose
 * script declares `const values`, threw "already been declared" on the second
 * render and its tiles stopped adding up. Nothing but a browser can see that:
 * the source is right, the server is right, and the frame is a sandbox no
 * unit test runs. So: read the tile, change the board the way a colleague
 * would from another device, and read the tile again from what is on screen.
 * Locale-free on purpose — it runs in both walkthroughs.
 */
await step('a canvas board keeps working when it is redrawn', async () => {
  const found = await page.evaluate(async () => {
    const ws = localStorage.getItem('kolibri.workspace');
    const pages = await (await fetch(`/api/workspaces/${ws}/pages?limit=500`, { credentials: 'include' })).json();
    const canvas = (pages.items ?? pages).find((row) => row.format === 'canvas');
    const boards = await (await fetch(`/api/workspaces/${ws}/artboards?limit=500`, { credentials: 'include' })).json();
    const board = canvas && (boards.items ?? boards).find((row) => row.page_id === canvas.id && row.content.includes('id="total"'));
    return canvas && board ? { canvas: canvas.id, board: board.id, content: board.content } : null;
  });
  if (!found) throw new Error('the seed has no canvas with a scripted board');
  const total = async () => {
    for (const frame of page.frames().filter((one) => one.url().includes('artboard.html'))) {
      const visible = await frame.frameElement().then((el) => el.evaluate((node) => getComputedStyle(node).visibility !== 'hidden')).catch(() => false);
      if (!visible) continue;
      const text = await frame.locator('#total').textContent({ timeout: 500 }).catch(() => null);
      if (text) return text;
    }
    return null;
  };
  await page.goto(`${base}/pages/${found.canvas}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.canvas-board iframe', { timeout: 5000 });
  let first = null;
  for (let tries = 0; tries < 20 && !first; tries++) { first = await total(); if (!first) await page.waitForTimeout(250); }
  if (!first) throw new Error('the board\'s script did not run on the first render');
  const patch = (content) => page.evaluate(async ([id, body]) => {
    await fetch(`/api/artboards/${id}`, { method: 'PATCH', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: body }) });
  }, [found.board, content]);
  // Twice: the second redraw is the one the old frame failed on.
  for (const content of [found.content.replace('Pipeline this quarter', 'Pipeline this quarter '), found.content]) {
    await patch(content);
    await page.waitForTimeout(2500);
  }
  let again = null;
  for (let tries = 0; tries < 20 && !again; tries++) { again = await total(); if (!again) await page.waitForTimeout(250); }
  if (again !== first) throw new Error(`after two redraws the board says ${again}, not ${first}`);
  console.log('     the board adds up to', again, 'before and after two redraws');
});

/**
 * A note keeps what was typed into it when the canvas is clicked.
 *
 * A note saved its text when its textarea lost focus. Clicking the canvas
 * background — the most ordinary way to leave a note — deselects it, and that
 * takes the textarea out of the page before the browser has sent it a blur, so
 * the words disappeared the moment anybody clicked away. Escape and the
 * toolbar both blurred first and kept them, which is why it survived every
 * test that left a note some other way; it was found on a real instance.
 * Locale-free: the note is made through the API and found by its id.
 */
await step('a note keeps its text when the canvas is clicked', async () => {
  const words = `left by clicking the canvas, ${locale}`;
  const note = await page.evaluate(async () => {
    const ws = localStorage.getItem('kolibri.workspace');
    const pages = await (await fetch(`/api/workspaces/${ws}/pages?limit=500`, { credentials: 'include' })).json();
    const canvas = (pages.items ?? pages).find((row) => row.format === 'canvas');
    const boards = await (await fetch(`/api/workspaces/${ws}/artboards?limit=500`, { credentials: 'include' })).json();
    const mine = (boards.items ?? boards).filter((row) => row.page_id === canvas.id);
    // Beside everything already there, so opening the canvas fits it in and nothing covers it.
    const x = Math.max(...mine.map((row) => row.x + row.w)) + 80;
    const y = Math.min(...mine.map((row) => row.y));
    const made = await (await fetch(`/api/workspaces/${ws}/artboards`, {
      method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ page_id: canvas.id, kind: 'note', title: '', content: '', x, y, w: 240, h: 180 }),
    })).json();
    return { canvas: canvas.id, id: made.id, ws };
  });
  await page.goto(`${base}/pages/${note.canvas}`, { waitUntil: 'networkidle' });
  await page.locator(`[data-board="${note.id}"] .canvas-hit`).dblclick({ timeout: 5000 });
  await page.locator(`[data-board="${note.id}"] textarea`).fill(words);
  const viewport = await page.locator('.canvas-viewport').boundingBox();
  await page.mouse.click(viewport.x + 12, viewport.y + viewport.height - 12);
  let saved = null;
  for (let tries = 0; tries < 20 && saved !== words; tries++) {
    await page.waitForTimeout(250);
    saved = await page.evaluate(async ([ws, id]) => {
      const boards = await (await fetch(`/api/workspaces/${ws}/artboards?limit=500`, { credentials: 'include' })).json();
      return (boards.items ?? boards).find((row) => row.id === id)?.content ?? null;
    }, [note.ws, note.id]);
  }
  if (saved !== words) throw new Error(`the note says "${saved}" on the server, not what was typed into it`);
  const shown = await page.locator(`[data-board="${note.id}"] .canvas-note-body`).textContent();
  if (shown !== words) throw new Error(`the note shows "${shown}" on the canvas`);
  await page.evaluate(async (id) => { await fetch(`/api/artboards/${id}`, { method: 'DELETE', credentials: 'include' }); }, note.id);
});

/**
 * A board page shows all of its board, and the page scrolls rather than the board.
 *
 * A board on a canvas is a window of a fixed size; a board on a page of its
 * own is a document, and a document taller than its window that scrolls
 * inside a page that scrolls too is the thing everybody dislikes about
 * embedded documents. So the frame measures what it drew and the page grows
 * to it. Only a browser can see whether it did: the measuring is a script
 * inside the sandbox. The seeded one-pager is taller than its 720px frame on
 * purpose. Locale-free: found by its format, measured by its elements.
 */
await step('a board page grows to its board', async () => {
  const found = await page.evaluate(async () => {
    const ws = localStorage.getItem('kolibri.workspace');
    const pages = await (await fetch(`/api/workspaces/${ws}/pages?limit=500`, { credentials: 'include' })).json();
    const one = (pages.items ?? pages).find((row) => row.format === 'board');
    const boards = await (await fetch(`/api/workspaces/${ws}/artboards?limit=500`, { credentials: 'include' })).json();
    const board = one && (boards.items ?? boards).find((row) => row.page_id === one.id);
    return one && board ? { page: one.id, h: board.h } : null;
  });
  if (!found) throw new Error('the seed has no board page with a board on it');
  await page.goto(`${base}/pages/${found.page}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.board-sheet iframe', { timeout: 5000 });
  let tall = 0;
  for (let tries = 0; tries < 20 && tall <= found.h; tries++) {
    tall = await page.locator('.board-sheet-inner').evaluate((el) => el.offsetHeight);
    if (tall <= found.h) await page.waitForTimeout(250);
  }
  if (tall <= found.h) throw new Error(`the board page stayed ${tall}px tall, its frame's height, with its content cut off`);
  const inner = await page.frameLocator('.board-sheet iframe').first().locator('body')
    .evaluate(() => document.documentElement.scrollHeight - document.documentElement.clientHeight);
  if (inner > 1) throw new Error(`the board still scrolls ${inner}px inside its frame`);
  console.log('     the board page is', tall, 'px tall, past its', found.h, 'px frame, with nothing scrolling inside it');
});

/**
 * A shared canvas shows a stranger its boards, scripts running.
 *
 * Two policies, one inside the other: the share document is the app's, and
 * each board inside it is served from its own URL under the board frame's —
 * sandboxed, framed only by this origin. A browser is the only thing that
 * applies both at once, so a `DENY` left on the inner one, or a frame the outer
 * one refuses, gives the stranger an empty box while every server test passes.
 * Locale-free: the link is made through the API and the board read by its id.
 */
await step('a shared canvas shows a stranger its boards', async () => {
  const made = await page.evaluate(async () => {
    const ws = localStorage.getItem('kolibri.workspace');
    const pages = await (await fetch(`/api/workspaces/${ws}/pages?limit=500`, { credentials: 'include' })).json();
    const canvas = (pages.items ?? pages).find((row) => row.format === 'canvas');
    const share = await (await fetch(`/api/workspaces/${ws}/shares`, {
      method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'page', page_id: canvas.id }),
    })).json();
    return { token: share.token, id: share.id };
  });
  if (!made.token) throw new Error('no share link was made for the canvas');
  const stranger = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const tab = await stranger.newPage();
    await tab.goto(`${base}/s/${made.token}`, { waitUntil: 'networkidle' });
    let total = null;
    for (let tries = 0; tries < 20 && !total; tries++) {
      for (const frame of tab.frames()) {
        total = total ?? await frame.evaluate(() => document.getElementById('total')?.textContent ?? null).catch(() => null);
      }
      if (!total) await tab.waitForTimeout(250);
    }
    if (!total) throw new Error('the stranger saw the shared canvas without a working board in it');
    console.log('     a stranger reads the pipeline at', total);
  } finally {
    await stranger.close();
    await page.evaluate(async (id) => { await fetch(`/api/shares/${id}`, { method: 'DELETE', credentials: 'include' }); }, made.id);
  }
});

/**
 * Selecting a passage in a page leaves the passage selected.
 *
 * A regression test for something no unit test can see. Selecting text sets
 * state — that is what offers the comment button — and the render that follows
 * used to rebuild the whole rendered body: `dangerouslySetInnerHTML={{ … }}` is
 * a fresh object every time, React diffs props by reference, and the update it
 * commits for that prop replaces every node under the div without ever
 * comparing the markup. A Selection points at text nodes, so replacing them
 * collapsed it, and relaying every block moved the page at the same moment.
 *
 * What made it hard to notice from the outside is that the *offer* survived:
 * the comment button had already read the range, so commenting still worked
 * and only the highlight vanished. So this checks all three of the things that
 * went wrong, not just the one that showed.
 */
await step('selecting a passage in a page keeps it selected', async () => {
  await page.goto(`${base}/pages`, { waitUntil: 'networkidle' });
  await closeTour(page);
  await page.click('a:has-text("Team handbook")');
  await page.waitForSelector('.md', { timeout: 5000 });
  await page.waitForTimeout(400);

  const result = await page.evaluate(async () => {
    const body = document.querySelector('.md');
    // Any text node long enough to select a phrase inside.
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node && node.data.trim().length < 40) node = walker.nextNode();
    if (!node) return { skipped: 'no passage long enough to select' };

    let replaced = 0;
    const observer = new MutationObserver((records) => {
      for (const record of records) if (record.type === 'childList') replaced += record.removedNodes.length;
    });
    observer.observe(body, { childList: true, subtree: true, characterData: true });

    const range = document.createRange();
    range.setStart(node, 2);
    range.setEnd(node, 32);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    const wanted = selection.toString();

    // What a pointer does at the end of a drag, and what the app listens for.
    document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    await new Promise((done) => setTimeout(done, 600));
    observer.disconnect();

    return {
      wanted,
      kept: selection.isCollapsed ? '' : selection.toString(),
      replaced,
    };
  });

  if (result.skipped) {
    console.log('     skipped:', result.skipped);
    return;
  }
  if (result.replaced) {
    throw new Error(`selecting text rebuilt ${result.replaced} nodes of the page body`);
  }
  if (result.kept !== result.wanted) {
    throw new Error(`the selection did not survive: wanted "${result.wanted}", kept "${result.kept}"`);
  }
  console.log('     selection survived:', JSON.stringify(result.kept.slice(0, 32)));
  console.log('     body nodes replaced:', result.replaced);
});

/**
 * An inline comment lands on the passage it was made from.
 *
 * Two bugs, one root, and neither is visible to a unit test: the browser holds
 * the page as it *reads* and the anchor is expressed against the *source*, and
 * the two were being compared character for character.
 *
 * - A paragraph written over two lines renders as one sentence. Selecting
 *   across that join could not be found in the source, so the comment button
 *   was not offered — which from the outside looks exactly like a cap on how
 *   many characters one is allowed to select, because it is a cap: the rest of
 *   the source line.
 * - The highlight was painted on the first copy of the quote in the page,
 *   whichever copy the comment was actually about. On a page that says the
 *   same sentence twice, a comment on the second underlined the first.
 *
 * The fixture is made here rather than found in the seed: both cases need text
 * that is exactly this shape, and a demo page that happens to have it today is
 * a test that stops testing when somebody rewrites the demo.
 */
await step('a comment anchors to the passage it was made from', async () => {
  const workspace = await page.evaluate(() => localStorage.getItem('kolibri.workspace'));
  // Line two continues the sentence on line one, and the last line says the
  // same thing as line two — the two shapes the bugs needed.
  const content = [
    'We ship on Friday and the API is frozen until then.',
    'Ask Grace if you are unsure about anything at all.',
    '',
    'A second paragraph, so the sentence below is not the first one.',
    '',
    'Ask Grace if you are unsure about anything at all.',
  ].join('\n');
  const made = await (await page.request.post(`${base}/api/workspaces/${workspace}/pages`, {
    data: { title: `smoke anchors ${locale} ${Date.now()}`, content },
  })).json();
  const id = made.page?.id ?? made.id;
  if (!id) throw new Error(`the fixture page reached no server row: ${JSON.stringify(made).slice(0, 120)}`);

  await page.goto(`${base}/pages/${id}`, { waitUntil: 'networkidle' });
  await closeTour(page);
  await page.waitForSelector('.annotatable', { timeout: 8000 });

  /**
   * Select the nth copy of a phrase, reading the page the way a person does.
   *
   * Flattened, because the phrase has to be allowed to run from one text node
   * into the next — that is the case being tested — and because the whitespace
   * between two nodes is one space to the eye and whatever the markup left
   * behind to `data`.
   */
  const select = (text, nth) => page.evaluate(({ text, nth }) => {
    const body = document.querySelector('.annotatable');
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    const runs = [];
    let raw = '';
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      runs.push({ node, at: raw.length });
      raw += node.data;
    }
    // Flat text, and the raw offset each of its characters came from.
    let flat = '';
    const from = [];
    let run = -1;
    for (let at = 0; at < raw.length; at++) {
      if (/\s/.test(raw[at])) { if (run < 0) { run = at; flat += ' '; from.push(at); } continue; }
      run = -1;
      flat += raw[at];
      from.push(at);
    }
    const hits = [];
    for (let at = flat.indexOf(text); at !== -1; at = flat.indexOf(text, at + 1)) hits.push(at);
    if (hits.length <= nth) return { error: `wanted copy ${nth + 1} of "${text}", the page has ${hits.length}` };

    const spot = (index) => {
      const run = [...runs].reverse().find((candidate) => candidate.at <= index) ?? runs[0];
      return { node: run.node, offset: index - run.at };
    };
    const head = spot(from[hits[nth]]);
    const tail = spot(from[hits[nth] + text.length - 1]);
    const range = document.createRange();
    range.setStart(head.node, head.offset);
    range.setEnd(tail.node, tail.offset + 1);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    return { copies: hits.length, selected: range.toString() };
  }, { text, nth });

  // One: a selection that crosses the line break the source has and the page
  // does not.
  const across = 'until then. Ask Grace if you are unsure';
  const crossed = await select(across, 0);
  if (crossed.error) throw new Error(crossed.error);
  if (!(await page.waitForSelector('.anchor-bubble', { timeout: 4000 }).then(() => true, () => false))) {
    throw new Error(`no comment offered for ${across.length} characters across a line break in the source`);
  }
  console.log('     offered a comment on:', JSON.stringify(crossed.selected));

  // Two: the copy that was commented on is the copy that gets underlined.
  const twice = 'Ask Grace if you are unsure about anything at all.';
  const second = await select(twice, 1);
  if (second.error) throw new Error(second.error);
  if (second.copies !== 2) throw new Error(`the fixture should say it twice, the page says it ${second.copies} times`);
  // The comment button by what it offers, not the bubble's middle: that was
  // "comment" while the bubble held two buttons, and "suggest" once it held
  // three (assign).
  await page.click('.anchor-bubble [data-offer="comment"]');
  await page.fill('.comment-thread textarea, textarea', 'This is about the second one.');
  await page.keyboard.press('Control+Enter');
  await page.waitForSelector('mark.anchor', { timeout: 8000 });

  const painted = await page.evaluate((text) => {
    const body = document.querySelector('.annotatable');
    const marks = [...body.querySelectorAll('mark.anchor')];
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    let raw = '';
    let at = -1;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (at < 0 && marks.some((mark) => mark.contains(node))) at = raw.length;
      raw += node.data;
    }
    const flat = raw.replace(/\s+/g, ' ');
    const hits = [];
    for (let i = flat.indexOf(text); i !== -1; i = flat.indexOf(text, i + 1)) hits.push(i);
    const before = raw.slice(0, at).replace(/\s+/g, ' ').length;
    return {
      nth: hits.findIndex((hit) => Math.abs(hit - before) <= 1),
      of: hits.length,
      under: marks.map((mark) => mark.textContent).join('').replace(/\s+/g, ' ').trim(),
    };
  }, twice);

  if (painted.nth !== 1) {
    throw new Error(`the highlight sits on copy ${painted.nth + 1} of ${painted.of}, the comment was made on copy 2`);
  }
  if (painted.under !== twice) {
    throw new Error(`the highlight covers "${painted.under}" rather than the sentence`);
  }
  console.log('     underlined copy', painted.nth + 1, 'of', painted.of);
});

/**
 * Take a step's fixture pages away again.
 *
 * Not tidiness — a correctness fix with a measurement behind it. Four of these
 * steps' pages, all created seconds ago, filled the index's "Recently edited"
 * cards and pushed `Team handbook` out of the six it shows. The `pages` step
 * above clicks that card by name, so the *German* walkthrough — which CI runs
 * second, against the same instance the English one just walked — failed on a
 * step that has nothing to do with either of these. Measured: two runs against
 * one data directory, and `pages` and the selection step both timed out on the
 * click.
 *
 * So a step that makes pages puts them back. The deletion is a tombstone, so
 * they stay out of every list without the walkthrough needing a fresh seed.
 */
const unmake = async (ids) => {
  for (const id of ids) await page.request.delete(`${base}/api/pages/${id}`);
};

/**
 * A comment can be rewritten by whoever left it, in place.
 *
 * Checked from the outside because the two ways to get this wrong both pass
 * every unit test: an "edit" that posts a second comment and leaves the first
 * one standing, and an edit that lands without the row ever saying it was
 * edited — which is the half the server stamps and the half a client used to
 * be able to claim for itself. So this counts the comments before and after,
 * and reads the mark rather than the database.
 */
await step('a comment can be rewritten by the person who left it', async () => {
  const workspace = await page.evaluate(() => localStorage.getItem('kolibri.workspace'));
  const made = await (await page.request.post(`${base}/api/workspaces/${workspace}/pages`, {
    data: { title: `smoke comment edit ${locale} ${Date.now()}`, content: 'Something to talk about.' },
  })).json();
  const id = made.page?.id ?? made.id;
  if (!id) throw new Error(`the fixture page reached no server row: ${JSON.stringify(made).slice(0, 120)}`);

  await page.goto(`${base}/pages/${id}`, { waitUntil: 'networkidle' });
  await closeTour(page);
  await page.waitForSelector('.comment, textarea', { timeout: 8000 });

  // Leave one, with a typo in it on purpose.
  const composer = page.locator('textarea').last();
  await composer.click();
  await composer.fill('Ships on Tusday');
  await page.locator(`button:has-text("${LABELS.comment}")`).last().click();
  await page.waitForSelector('.comment', { timeout: 8000 });
  const before = await page.locator('.comment').count();

  // Nothing says it was edited yet, which is the half a client must not be
  // able to claim — see `comment-edit.test.ts` for the same thing from the API.
  if ((await page.locator(`.comment:has-text("${LABELS.edited}")`).count())) {
    throw new Error('a comment nobody has edited already says it was');
  }

  await page.locator(`.comment button[aria-label="${LABELS.editComment}"]`).first().click();
  const editor = page.locator('.comment textarea').first();
  await editor.waitFor({ timeout: 5000 });
  await editor.fill('Ships on Tuesday');
  await page.locator(`.comment button:has-text("${LABELS.save}")`).first().click();
  await page.waitForTimeout(700);

  const body = (await page.locator('.comment').first().innerText()).replace(/\s+/g, ' ');
  if (!body.includes('Ships on Tuesday')) throw new Error(`the edit did not land: "${body}"`);
  if (body.includes('Tusday')) throw new Error(`the old text is still on the page: "${body}"`);
  if (!body.includes(LABELS.edited)) throw new Error(`the comment does not say it was edited: "${body}"`);

  const after = await page.locator('.comment').count();
  if (after !== before) throw new Error(`editing changed the comment count from ${before} to ${after}`);
  console.log('     comment rewritten in place, marked:', LABELS.edited);
  await unmake([id]);
});

/**
 * The wiki can be tidied, and the tree says what it is.
 *
 * Three things that were each invisible before, and are each a *drawing*
 * problem rather than an arithmetic one — so `pagetidy.test.ts` cannot see any
 * of them:
 *
 * - The findings screen exists, is reachable from the button that counts them,
 *   and names a duplicate title that this step makes on purpose.
 * - The filter keeps the path to a match, so a page three levels down can be
 *   found *and placed* by typing.
 * - Folding one branch leaves a count behind, rather than hiding how much.
 */
await step('the wiki reports what is untidy, and the tree can be filtered and folded', async () => {
  const workspace = await page.evaluate(() => localStorage.getItem('kolibri.workspace'));
  const stamp = `${locale}-${Date.now()}`;
  const make = async (data) => {
    const answer = await (await page.request.post(`${base}/api/workspaces/${workspace}/pages`, { data })).json();
    const id = answer.page?.id ?? answer.id;
    if (!id) throw new Error(`a fixture page reached no server row: ${JSON.stringify(answer).slice(0, 120)}`);
    return id;
  };
  // Two pages answering to one title, and a child under one of them so the
  // filter has a path to keep.
  const parent = await make({ title: `Smoke notes ${stamp}`, content: 'The first one.' });
  const second = await make({ title: `smoke notes ${stamp}`, content: 'The second one, folded differently.' });
  // Deepest first when they go: a child whose parent is already a tombstone is
  // exactly the `detached` case this step is about, and leaving one behind
  // would make the next run report a finding it did not create.
  const buried = await make({ title: `Smoke buried ${stamp}`, parent_id: parent, content: 'Three levels in.' });

  // The button carries the count, which is what makes the screen get visited.
  await page.goto(`${base}/pages`, { waitUntil: 'networkidle' });
  await closeTour(page);
  // The button is a label and deliberately carries no count — the number it
  // used to show summed the findings and the archive, which is not what the
  // screen behind it reports. The counts are asserted on that screen instead.
  await page.locator(`button:has-text("${LABELS.tidy}")`).first().click();
  await page.waitForURL('**/pages/tidy', { timeout: 8000 });
  await page.waitForSelector('.tidy-counts', { timeout: 8000 });

  const screen = (await page.locator('.tidy-counts').innerText()).replace(/\s+/g, ' ');
  const found = await page.locator(`h3:has-text("${LABELS.duplicateTitles}")`).count();
  if (!found) throw new Error(`the tidying screen does not report the duplicate title it was given: ${screen}`);
  console.log('     tidying screen:', screen);
  await page.screenshot({ path: `${shots}/4b-tidy.png` });

  // The filter: a match three levels down, drawn with the pages it sits under.
  await page.goto(`${base}/pages`, { waitUntil: 'networkidle' });
  await closeTour(page);
  await page.waitForSelector('.page-row', { timeout: 8000 });
  const hunt = page.locator(`input[aria-label="${LABELS.findPage}"]`).first();
  await hunt.fill(`Smoke buried ${stamp}`);
  await page.waitForTimeout(400);
  const narrowed = await page.locator('.page-row').count();
  const shown = (await page.locator('.page-row').allInnerTexts()).join(' | ').replace(/\s+/g, ' ');
  if (!shown.includes('Smoke buried')) throw new Error(`the filter hid its own match: ${shown}`);
  if (!shown.includes('Smoke notes')) throw new Error(`the filter dropped the path to the match: ${shown}`);
  console.log('     filtered to', narrowed, 'rows, path kept');

  // Folding: the count behind a shut chevron.
  await hunt.fill('');
  await page.waitForTimeout(300);
  /*
   * Which row to read after the click, settled *before* it.
   *
   * A Playwright locator resolves when it is used, so
   * `.filter({ has: [aria-expanded=true] }).first()` evaluated after the click
   * matches whichever *other* branch is still open — and this step spent its
   * first run reporting that a folded branch says nothing, about a row that was
   * never folded. The index is the only handle that survives the state change.
   */
  const rows = page.locator('.page-row');
  const expanded = await rows.evaluateAll((nodes) =>
    nodes.findIndex((node) => node.querySelector('button[aria-expanded="true"]')));
  if (expanded >= 0) {
    const row = rows.nth(expanded);
    const before = (await row.innerText()).replace(/\s+/g, ' ');
    await row.locator('button[aria-expanded="true"]').click();
    await page.waitForTimeout(250);
    const after = (await row.innerText()).replace(/\s+/g, ' ');
    if (!/\d/.test(after)) throw new Error(`a folded branch says nothing about how much is behind it: "${after}"`);
    if (after === before) throw new Error(`folding changed nothing about the row: "${after}"`);
    console.log('     folded branch reports:', JSON.stringify(after.slice(0, 60)));

    // And it survives a reload, which is the whole point of keeping it.
    await page.reload({ waitUntil: 'networkidle' });
    await closeTour(page);
    await page.waitForSelector('.page-row', { timeout: 8000 });
    const again = (await rows.nth(expanded).innerText()).replace(/\s+/g, ' ');
    if (again !== after) throw new Error(`the fold did not survive a reload: "${again}" rather than "${after}"`);
    console.log('     fold survived the reload');
  } else {
    console.log('     skipped the fold: nothing in this workspace has children');
  }

  // And the guides, which are what makes depth readable at all.
  const guides = await page.locator('.page-guide').count();
  console.log('     indent guides drawn:', guides);

  /*
   * And the selection, which is the half no browser had ever touched.
   *
   * It had to be added because of what it found: the bulk bar called a
   * `useMemo` *after* its `if (!selected.length) return null`, so the first
   * tick of a checkbox ran one hook more than the render before and React
   * threw the whole screen into the error boundary. Every static check passed,
   * and so did a walkthrough that filtered, folded and read the findings
   * without ever pressing Select. So this presses it, ticks a row, and asserts
   * the bar is actually there — a crash here leaves the error boundary, not a
   * missing button, and both are the same timeout without the assertion.
   */
  await page.locator(`button:has-text("${LABELS.selectPages}")`).first().click();
  await page.waitForTimeout(250);
  const boxes = page.locator('.page-row .select-box input');
  if (!(await boxes.count())) throw new Error('Select pages drew no checkboxes');
  await boxes.first().click();
  await page.waitForTimeout(400);

  const bar = page.locator('.selection-bar');
  if (!(await bar.count())) throw new Error('ticking a page drew no bulk bar — the screen may have crashed');
  const said = (await bar.innerText()).replace(/\s+/g, ' ');
  if (!/\d/.test(said)) throw new Error(`the bulk bar does not say how much is selected: "${said}"`);
  console.log('     bulk bar:', JSON.stringify(said.slice(0, 70)));

  // The menu the crash was hiding: it is built from the `targets` memo that was
  // on the wrong side of the early return.
  await bar.locator(`button:has-text("${LABELS.bulkOrganise}")`).first().click();
  await page.waitForTimeout(300);
  const offered = await page.locator('[role="menu"] [role="menuitem"], .menu [role="menuitem"]').count();
  if (!offered) throw new Error('the Organise menu offered nothing');
  /*
   * The ladder is in that menu too, which is the one thing about the page
   * status only a browser can be asked: it is read out of a *seeded* table, so
   * an empty menu here means the workspace never got its rungs — and that is a
   * bootstrap failure no unit test can see, because the seeding happens on a
   * real workspace being created.
   */
  await page.locator('[role=menuitem]').filter({ hasText: new RegExp(`^${LABELS.bulkStatusDrawer}`) }).first().click();
  await page.waitForTimeout(250);
  const rungs = await rungItem(page.locator('[role=menu]').last(), RUNGS.final).count();
  if (!rungs) throw new Error(`the Organise menu offers no page statuses — the workspace has no ladder`);
  console.log('     organise menu offers:', offered, '· including the ladder');
  await page.keyboard.press('Escape');

  // Archive the one page that is selected, and read it back off the screen.
  await bar.locator(`button:has-text("${LABELS.archive}")`).first().click();
  await page.waitForTimeout(600);
  await page.goto(`${base}/pages/tidy`, { waitUntil: 'networkidle' });
  await closeTour(page);
  await page.waitForSelector('.tidy-counts', { timeout: 8000 });
  const counts = (await page.locator('.tidy-counts').innerText()).replace(/\s+/g, ' ');
  if (!await page.locator(`.page-row button:has-text("${LABELS.unarchive}")`).count()) {
    throw new Error(`the archived page is not offered back: ${counts}`);
  }
  console.log('     archived through the bar, and offered back:', counts);

  /*
   * And put it back, which is both halves of one point.
   *
   * The row ticked above is whichever page the tree draws first — a *seeded*
   * one, not a fixture — so leaving it archived hands the next walkthrough a
   * wiki missing a page it clicks by name, and CI runs the German leg against
   * the instance the English one just walked. It is also the only place
   * `unarchive` from this screen gets exercised.
   */
  await page.locator(`.page-row button:has-text("${LABELS.unarchive}")`).first().click();
  await page.waitForTimeout(500);
  if (await page.locator(`.page-row button:has-text("${LABELS.unarchive}")`).count()) {
    throw new Error('the page came back from the archive and the archive still lists it');
  }
  console.log('     and put back');

  await unmake([buried, second, parent]);
});

await step('chat: a channel, a message, and a badge that clears', async () => {
  await page.goto(`${base}/chat`, { waitUntil: 'networkidle' });
  await closeTour(page);
  // A fresh name each run: the walkthrough runs three times against one
  // instance, and a channel that already exists is refused by name.
  const name = `smoke ${locale} ${Date.now()}`;
  await page.click(`button:has-text("${LABELS.newChannel}")`);
  await page.waitForSelector('.sheet input');
  await page.fill('.sheet input', name);
  await page.click(`button:has-text("${LABELS.createChannel}")`);
  await page.waitForSelector('.chat-header', { timeout: 5000 });

  await page.fill('.chat-composer textarea', 'Hello from the walkthrough.');
  await page.click(`.chat-composer button:has-text("${LABELS.send}")`);
  await page.waitForSelector('.thread [data-line]', { timeout: 5000 });
  const said = await page.locator('.thread [data-line] .thread-bubble').last().innerText();
  if (!said.includes('Hello from the walkthrough')) throw new Error(`message did not appear: "${said}"`);
  console.log('     messages in the new channel:', await page.locator('.thread [data-line]').count());

  // Reading is what marks it read, so the badge must not be left behind.
  await page.waitForTimeout(600);
  const badge = await page.locator('.panel a[href="/chat"] .count').count();
  if (badge) throw new Error('the unread badge stayed up on a conversation just read');

  // And a direct conversation names the other person rather than showing a key.
  await page.goto(`${base}/chat`, { waitUntil: 'networkidle' });
  await page.locator('.chat-list .chat-row, .chat-list .chat-person').last().click();
  await page.waitForSelector('.chat-header', { timeout: 5000 });
  const title = await page.locator('.chat-header strong').innerText();
  if (!title.trim() || title.includes('.')) throw new Error(`direct conversation titled "${title}"`);
  console.log('     direct conversation with:', title);
});

await step('chat: a picture, a reaction, and a member list that can be added to', async () => {
  await page.goto(`${base}/chat`, { waitUntil: 'networkidle' });
  await closeTour(page);
  await page.locator('.chat-list .chat-row').first().click();
  await page.waitForSelector('.chat-composer textarea', { timeout: 5000 });

  // A screenshot, pasted the way somebody pastes one. Generated here rather
  // than checked in, so the test carries no binary.
  await page.locator('.chat-composer textarea').click();
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 120; canvas.height = 60;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#4f46e5'; ctx.fillRect(0, 0, 120, 60);
    const blob = await new Promise((done) => canvas.toBlob(done, 'image/png'));
    const data = new DataTransfer();
    data.items.add(new File([blob], 'pasted.png', { type: 'image/png' }));
    document.querySelector('.chat-composer textarea')
      .dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await page.waitForTimeout(2500);
  if (!/!\[.*\]\(.*\)/.test(await page.locator('.chat-composer textarea').inputValue())) {
    throw new Error('pasting an image put nothing in the box');
  }
  await page.click(`.chat-composer button:has-text("${LABELS.send}")`);
  await page.waitForSelector('.thread img', { timeout: 6000 });
  await page.waitForTimeout(1200);
  // Rendered, not merely referenced: a broken image has no natural size.
  const drawn = await page.locator('.thread img').last()
    .evaluate((img) => img.naturalWidth > 0 && img.naturalHeight > 0);
  if (!drawn) throw new Error('the pasted image did not render');

  await page.locator('.thread [data-line]').first().hover();
  await page.locator('.thread [data-line] .thread-actions button').first().click();
  // Six emoji in a row rather than a column of menu rows: a picker is a
  // different shape from a list of commands, so it is a popover of plain
  // buttons and not `role=menuitem` under `role=menu`.
  await page.waitForSelector('.reaction-pick', { timeout: 3000 });
  await page.locator('.reaction-pick').first().click();
  await page.waitForTimeout(500);
  const chips = await page.locator('.thread .reaction').count();
  if (!chips) throw new Error('reacting left no chip');
  console.log('     reaction chips:', chips);
});
await page.screenshot({ path: `${shots}/4c-chat-rich.png` });
await page.screenshot({ path: `${shots}/4b-chat.png` });

/**
 * Presence, with two people actually in the room.
 *
 * The only way to test this is with two browsers: a dot that lights up for
 * yourself proves nothing, and the whole feature is one person seeing another
 * person's state. Grace opens a direct conversation with Ada and starts typing;
 * Ada, who is already looking at it, has to see both the dot and the line —
 * and has to see the line go away when Grace stops.
 */
await step('chat: a dot says who is here, and a line says who is typing', async () => {
  const second = await browser.newContext({ viewport: { width: 1100, height: 800 }, locale });
  const other = await second.newPage();
  try {
    await other.goto(base, { waitUntil: 'domcontentloaded' });
    await other.evaluate((value) => localStorage.setItem('kolibri.locale', value), locale);
    await other.goto(base, { waitUntil: 'networkidle' });
    await other.fill('#email', 'grace@kolibri.dev');
    await other.fill('#password', 'kolibri-demo');
    await other.click('button[type=submit]');
    await other.waitForSelector('.sidebar', { timeout: 15000 });
    await closeTour(other);

    // Grace opens the conversation with Ada. The id is derived, so this is the
    // same row Ada will open from her side.
    await other.goto(`${base}/chat`, { waitUntil: 'networkidle' });
    await closeTour(other);
    // Matched on the *title*, not the row.
    //
    // Either shape will do — somebody you have never written to is a name
    // under "People", and somebody you have is a conversation row — but a
    // conversation row also carries the last thing said in it, so a channel
    // where somebody mentioned Ada matches "Ada" just as well as Ada does,
    // and sorts above her when it is the more recent. Clicking the title
    // reaches the row: the span is inside the button.
    await other.locator('.chat-list .chat-row-title, .chat-list .chat-person')
      .filter({ hasText: 'Ada' }).first().click();
    await other.waitForSelector('.chat-composer textarea', { timeout: 5000 });

    await page.goto(`${base}/chat`, { waitUntil: 'networkidle' });
    await closeTour(page);
    await page.locator('.chat-list .chat-row-title, .chat-list .chat-person')
      .filter({ hasText: 'Grace' }).first().click();
    await page.waitForSelector('.chat-composer textarea', { timeout: 5000 });

    // The dot: Grace is here, and Ada's copy of the header says so.
    await page.waitForSelector('.chat-header [role=img]', { timeout: 8000 });
    console.log('     presence dots on Ada\'s screen:', await page.locator('.chat-list [role=img], .chat-header [role=img]').count());

    // The line: Grace types, Ada reads it within a second or two.
    await other.locator('.chat-composer textarea').fill('writing something…');
    await page.waitForFunction(
      () => (document.querySelector('.chat-composer [aria-live]')?.textContent ?? '').trim().length > 0,
      null,
      { timeout: 8000 },
    );
    const line = (await page.locator('.chat-composer [aria-live]').innerText()).trim();
    console.log('     typing line:', JSON.stringify(line));
    if (!line.includes('Grace')) throw new Error(`typing line did not name Grace: "${line}"`);

    // And it goes away again: an emptied composer is not "still typing".
    await other.locator('.chat-composer textarea').fill('');
    await page.waitForFunction(
      () => (document.querySelector('.chat-composer [aria-live]')?.textContent ?? '').trim().length === 0,
      null,
      { timeout: 8000 },
    );
  } finally {
    await second.close();
  }
});

/**
 * References to work, written in a chat line.
 *
 * The half that matters is the half that must *not* link: the renderer is told
 * which project keys exist rather than given a pattern, because `[A-Z]+-\d+`
 * also matches `UTF-8` and a conversation about an encoding should not fill up
 * with links to tasks nobody has.
 */
await step('chat: a message can point at a task and a project', async () => {
  await page.goto(`${base}/chat`, { waitUntil: 'networkidle' });
  await closeTour(page);
  await page.locator('.chat-list .chat-row, .chat-list .chat-person').last().click();
  await page.waitForSelector('.chat-composer textarea');

  // The `#` menu offers projects and tasks, and puts in the bare token.
  await page.locator('.chat-composer textarea').fill('');
  await page.locator('.chat-composer textarea').type('Look at #WEB-3', { delay: 20 });
  await page.waitForSelector('.mention-menu button', { timeout: 5000 });
  const offered = await page.locator('.mention-menu button').first().innerText();
  await page.keyboard.press('Enter');
  const typed = await page.locator('.chat-composer textarea').inputValue();
  /*
   * Which task the menu chose is not this step's business — that a reference
   * goes in as a bare token and comes back as a link is.
   *
   * It used to be spelled `WEB-3` here and asserted three times over, which
   * held only while the workspace had under thirty tasks in that project: the
   * menu is a prefix search, so once `WEB-30` exists it is offered above
   * `WEB-3` for the same keystrokes and Enter takes it. Both walkthroughs run
   * against one seeded instance, so the German one inherits everything the
   * English one made and crosses that line first — which is how adding two
   * steps elsewhere in this file turned this one red, with a message about a
   * reference that was never wrong.
   *
   * `includes('WEB-3')` did not catch it either, because `WEB-31` contains
   * `WEB-3`. So the identifier is read back from what was inserted, and every
   * assertion below is made against that.
   */
  const picked = typed.match(/WEB-\d+/)?.[0];
  if (!picked) throw new Error(`the menu put in "${typed}" rather than an identifier`);
  if (typed.includes('](')) throw new Error('a reference went in as a link, not as what somebody would type');

  await page.locator('.chat-composer textarea').type('and #WEB, but not UTF-8 or NOPE-1.', { delay: 5 });
  await page.click(`.chat-composer button:has-text("${LABELS.send}")`);
  await page.waitForTimeout(900);
  const said = page.locator('.thread [data-line]').last();
  const refs = await said.locator('a.md-ref').evaluateAll((links) => links.map((a) => `${a.textContent}→${a.getAttribute('href')}`));
  if (refs.length !== 2) throw new Error(`expected a task and a project, got ${JSON.stringify(refs)}`);
  if (refs[0] !== `${picked}→/t/${picked}`) throw new Error(`the task reference is ${refs[0]}, not ${picked}`);
  if (!refs[1].startsWith('#WEB→/projects/')) throw new Error(`the project reference is ${refs[1]}`);
  const html = await said.locator('.thread-bubble').innerHTML();
  if (!html.includes('UTF-8') || !html.includes('NOPE-1')) throw new Error('the message lost some of its text');
  if (/href="\/t\/(UTF-8|NOPE-1)"/.test(html)) throw new Error('something that is not a task was linked');
  console.log('     references:', refs.join('  '), '· offered:', offered.replace(/\n/g, ' '));

  // And following one opens the task over the conversation rather than reloading.
  await said.locator('a.md-ref').first().click();
  await page.waitForTimeout(900);
  if (!page.url().endsWith(`/t/${picked}`)) throw new Error(`clicking the reference went to ${page.url()}`);
  await page.waitForSelector('.sheet', { timeout: 5000 });
  // Closing it is a step back in the history, and the next step's page load
  // is aborted by one that is still on its way.
  await page.keyboard.press('Escape');
  await page.waitForURL((url) => !url.pathname.startsWith('/t/'), { timeout: 5000 });
});

/**
 * Starting a conversation with somebody who is not beside you in the sidebar.
 *
 * The People list is the workspace's members, which is the right shortcut and
 * the wrong answer to "can I write to this colleague at all" — a direct
 * conversation belongs to no workspace, so it needs none in common. The
 * cross-workspace rules are proved in `test/chat.test.ts`; what this walks is
 * the way in, which no server test can see.
 */
await step('chat: anybody on the instance can be written to', async () => {
  await page.goto(`${base}/chat`, { waitUntil: 'networkidle' });
  await closeTour(page);
  await page.click(`.chat-list button:has-text("${LABELS.findPerson}")`);
  await page.waitForSelector('#find-person', { timeout: 5000 });
  await page.fill('#find-person', 'grace');
  await page.waitForTimeout(700);
  const found = await page.locator('.sheet button').allInnerTexts();
  if (!found.some((row) => /grace/i.test(row))) throw new Error(`the search offered ${JSON.stringify(found)}`);
  await page.locator('.sheet button').first().click();
  await page.waitForSelector('.chat-composer textarea', { timeout: 5000 });
  const title = await page.locator('.chat-header strong').innerText();
  if (!/grace/i.test(title)) throw new Error(`opened a conversation with "${title}"`);
  console.log('     opened a conversation with:', title);
});

/**
 * The four that were broken, and are not allowed to break again.
 *
 * Every one of these lived in the screen rather than in the model, which is
 * why a thorough set of unit tests never saw them: the history could not be
 * scrolled, a draft followed you into the next conversation and sat one click
 * from the wrong audience, a batch of messages could read out of order, and
 * Enter did not send. They are here rather than beside the other chat steps
 * because they are not a feature — they are four assertions standing over
 * four specific holes.
 *
 * Set up through the API rather than by typing thirty messages: this is about
 * what the screen does with a conversation, not about how it got one, and a
 * walkthrough that spends forty seconds sending is a walkthrough people turn
 * off.
 */
await step('chat: history, drafts, order and Enter — the four that were broken', async () => {
  const stamp = `${locale} ${Date.now()}`;
  const rooms = await page.evaluate(async (mark) => {
    const ws = localStorage.getItem('kolibri.workspace');
    const make = async (name) => (await (await fetch(`/api/workspaces/${ws}/channels`, {
      method: 'POST', credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name }),
    })).json()).id;
    const long = await make(`long ${mark}`);
    const other = await make(`other ${mark}`);
    for (let i = 1; i <= 40; i++) {
      await fetch(`/api/workspaces/${ws}/messages`, {
        method: 'POST', credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ channel_id: long, body: `line ${String(i).padStart(2, '0')}` }),
      });
    }
    return { long, other };
  }, stamp);

  await page.goto(`${base}/chat/${rooms.long}`, { waitUntil: 'networkidle' });
  await closeTour(page);
  await page.waitForSelector('.thread [data-line]', { timeout: 8000 });
  await page.waitForTimeout(600);

  // The order the lines were written in is the order they read in. A batch
  // like this one lands inside a millisecond or two, so a sort on the
  // timestamp alone decides these by whatever the store happened to return.
  const order = await page.locator('.thread [data-line] .thread-bubble').allInnerTexts();
  const numbers = order.map((line) => Number(line.match(/line (\d+)/)?.[1])).filter(Number.isFinite);
  const ascending = numbers.every((n, i) => i === 0 || numbers[i - 1] < n);
  if (numbers.length < 20) throw new Error(`only ${numbers.length} of the 40 lines were drawn`);
  if (!ascending) throw new Error(`the conversation reads out of order: ${numbers.slice(0, 12).join(', ')}…`);

  // The history can be reached. A stream that bottom-aligns itself with
  // `justify-content` looks identical to one that does not, right up until the
  // messages outgrow the box and everything above the fold becomes unreachable.
  const reachable = await page.evaluate(async () => {
    const stream = document.querySelector('.thread');
    if (stream.scrollHeight <= stream.clientHeight) return 'the conversation is not tall enough to test';
    stream.scrollTop = 0;
    await new Promise((done) => setTimeout(done, 400));
    if (stream.scrollTop !== 0) return 'the stream refused to scroll up';
    // Reaching the top may draw older messages; either way the first line
    // drawn must now be inside the box rather than clipped above it.
    const first = stream.querySelector('[data-line]');
    return first.getBoundingClientRect().top >= stream.getBoundingClientRect().top - 2
      ? null
      : 'the oldest message drawn is still above the top of the stream';
  });
  if (reachable) throw new Error(reachable);

  // A draft belongs to the conversation it was written in, and stays there.
  // Switched by clicking rather than by navigating: the leak this is standing
  // over was one React component being reused across conversations, which a
  // full page load would tear down and hide. Drafts live in memory for the
  // session, so a reload here would prove nothing either way.
  await page.evaluate(() => { document.querySelector('.thread').scrollTop = 1e6; });
  const secret = `draft that must not follow me ${stamp}`;
  await page.fill('.chat-composer textarea', secret);
  await page.waitForTimeout(250);

  const openRow = async (prefix) => {
    await page.locator('.chat-list .chat-row-title').filter({ hasText: prefix }).first().click();
    await page.waitForSelector('.chat-composer textarea', { timeout: 8000 });
    await page.waitForTimeout(300);
  };
  await openRow(`other-${locale}-`);
  const carried = await page.locator('.chat-composer textarea').inputValue();
  if (carried.trim()) throw new Error(`the draft followed into another conversation: "${carried}"`);

  await openRow(`long-${locale}-`);
  const kept = await page.locator('.chat-composer textarea').inputValue();
  if (kept !== secret) throw new Error(`the draft was not waiting where it was written: "${kept}"`);

  // ...and Enter sends it, on a pointer that has a keyboard behind it.
  const before = await page.locator('.thread [data-line]').count();
  await page.locator('.chat-composer textarea').click();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(900);
  const after = await page.locator('.thread [data-line]').count();
  if (after !== before + 1) throw new Error(`Enter did not send: ${before} messages, then ${after}`);
  if ((await page.locator('.chat-composer textarea').inputValue()).trim()) {
    throw new Error('Enter sent the message and left it in the box');
  }
  console.log('     40 lines in order, history reachable, draft kept, Enter sends');
});

/**
 * Support from both sides, as people use it: the team resolves and the
 * visitor is told; the visitor marks a chat done and starts a new one, and
 * still finds the earlier one — with the answer that came into it afterwards;
 * a conversation becomes a task that links back to it, and can become one
 * again once that task is deleted.
 *
 * Each of these has a server test, and each was still something nobody could
 * do from a screen until the screen had it. The visitor is a stranger here: a
 * browser context of their own, sharing nothing with the member's.
 */
await step('support: resolved is heard, a new chat keeps the old one, a task links back', async () => {
  await closeSheets(page);
  const { widgetId } = await switchOnSupport(page);
  const opened = await page.evaluate(async (widget) => {
    const json = { 'content-type': 'application/json' };
    const session = await (await fetch(`/w/${widget}/session`, {
      method: 'POST', headers: json, body: JSON.stringify({ name: 'Smoke Visitor' }),
    })).json();
    await fetch(`/w/${widget}/messages`, {
      method: 'POST', headers: { ...json, 'x-widget-session': session.session }, body: JSON.stringify({ body: 'Where is my invoice?' }),
    });
    return session;
  }, widgetId);
  const conversation = opened.conversation.id;
  const say = (id, body) => page.evaluate(async ({ id, body }) => {
    const workspace = (await (await fetch('/api/session')).json()).workspaces[0].id;
    await fetch(`/api/workspaces/${workspace}/conversation-messages`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ conversation_id: id, body }),
    });
  }, { id, body });

  const stranger = await browser.newContext({ viewport: { width: 400, height: 640 }, locale });
  try {
    const visitor = await stranger.newPage();
    await visitor.goto(`${base}/w/${widgetId}`, { waitUntil: 'domcontentloaded' });
    await visitor.evaluate(({ key, value }) => localStorage.setItem(key, value), {
      key: `kolibri.chat.${widgetId}`, value: JSON.stringify({ session: opened.session, expiresAt: opened.expiresAt }),
    });
    await visitor.reload({ waitUntil: 'networkidle' });
    await visitor.locator('.thread [data-line]', { hasText: 'Where is my invoice?' }).waitFor({ timeout: 10000 });

    // Resolved in the inbox, and the visitor's window says so without a reload.
    await page.goto(`${base}/support/${conversation}`, { waitUntil: 'networkidle' });
    await page.locator(`.chat-header button[aria-label="${LABELS.supportResolve}"]`).click();
    await visitor.waitForSelector('[role=status]', { timeout: 10000 });

    // A new chat begins on the start page, where the old one is listed; the
    // first line opens it, and the old one is not in it.
    await visitor.locator('[role=status] button').click();
    const listed = visitor.locator('main li button', { hasText: 'Where is my invoice?' });
    await listed.waitFor({ timeout: 10000 });
    await visitor.locator('textarea').fill('And one more question.');
    await visitor.keyboard.press('Enter');
    await visitor.locator('.thread [data-line]', { hasText: 'And one more question.' }).waitFor({ timeout: 10000 });
    if (await visitor.locator('.thread [data-line]', { hasText: 'Where is my invoice?' }).count()) {
      throw new Error('the new chat still shows the old one');
    }

    // The visitor can call it done themselves.
    await visitor.locator('header button[aria-haspopup=menu]').click();
    await visitor.locator('[role=menuitem]', { hasText: LABELS.visitorDone }).click();
    await visitor.waitForSelector('[role=status]', { timeout: 10000 });

    // An answer that lands in the old chat afterwards is shown while they are
    // still here — a dot beside it, without a reload — and found there.
    await visitor.locator('[role=status] button').click();
    await listed.waitFor({ timeout: 10000 });
    await say(conversation, 'It is attached to your account now.');
    const old = visitor.locator('main li button', { hasText: 'It is attached to your account now.' });
    await old.locator('.sr-only').waitFor({ timeout: 10000 });
    await old.click();
    await visitor.locator('.thread [data-line]', { hasText: 'It is attached to your account now.' }).waitFor({ timeout: 10000 });
  } finally {
    await stranger.close();
  }

  // The conversation as a task: a link back to it, and once that task is gone, a task again.
  await page.goto(`${base}/support/${conversation}`, { waitUntil: 'networkidle' });
  await page.locator('.chat-header button', { hasText: LABELS.supportMakeTask }).click();
  await page.waitForSelector(`.sheet a[href="/support/${conversation}"]`, { timeout: 10000 });
  await closeSheets(page);
  const task = await page.evaluate(async (id) => {
    const workspace = (await (await fetch('/api/session')).json()).workspaces[0].id;
    const rows = await (await fetch(`/api/workspaces/${workspace}/conversations`)).json();
    return rows.find((row) => row.id === id)?.task_id;
  }, conversation);
  if (!task) throw new Error('the conversation does not name the task it became');
  if (await page.locator('.chat-header button', { hasText: LABELS.supportMakeTask }).count()) {
    throw new Error('the inbox still offers to make the task it has just made');
  }
  await page.evaluate((id) => fetch(`/api/tasks/${id}`, { method: 'DELETE' }), task);
  await page.locator('.chat-header button', { hasText: LABELS.supportMakeTask }).waitFor({ timeout: 10000 });
  console.log('     resolved heard, done by the visitor, new chat, earlier chat with its answer, task links back and comes again');
});

/**
 * Who is waiting for the team.
 *
 * A conversation in which a person had been asked for looked like an answered
 * one in the list, and opened, its header ran over itself: at 1,440 pixels and
 * less the facts about it lay under the buttons and the visitor's name was
 * gone — in exactly the conversations somebody had to answer (30 December 2026).
 */
await step('support: who waits is marked in the list, listed alone, and named in the header', async () => {
  await closeSheets(page);
  const { widgetId } = await switchOnSupport(page);
  const conversation = await page.evaluate(async (widget) => {
    const json = { 'content-type': 'application/json' };
    const session = await (await fetch(`/w/${widget}/session`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'Waits for you' }) })).json();
    const headers = { ...json, 'x-widget-session': session.session };
    await fetch(`/w/${widget}/messages`, { method: 'POST', headers, body: JSON.stringify({ body: 'Can I talk to somebody?' }) });
    await fetch(`/w/${widget}/handover`, { method: 'POST', headers, body: '{}' });
    return session.conversation.id;
  }, widgetId);
  const size = page.viewportSize();
  await page.goto(`${base}/support/${conversation}`, { waitUntil: 'networkidle' });
  await page.locator('.chat-row[aria-current=true] [data-waits]').waitFor({ timeout: 10000 });
  try {
    for (const width of [1024, 1280, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForTimeout(150);
      const { name, over } = await page.locator('.chat-header').evaluate((header) => {
        const parts = [...header.querySelectorAll('strong, .fact, button')].filter((part) => part.offsetWidth)
          .map((part) => ({ said: part.textContent.trim(), box: part.getBoundingClientRect() }));
        const over = parts.flatMap((one, at) => parts.slice(at + 1)
          .filter(({ box }) => one.box.left < box.right - 1 && box.left < one.box.right - 1 && one.box.top < box.bottom - 1 && box.top < one.box.bottom - 1)
          .map((other) => `"${one.said}" and "${other.said}"`));
        return { name: header.querySelector('strong').getBoundingClientRect().width, over };
      });
      if (over.length) throw new Error(`at ${width}px the header draws ${over.join(', ')} on top of each other`);
      if (name < 40) throw new Error(`at ${width}px the header leaves the visitor's name ${Math.round(name)}px`);
    }
  } finally {
    await page.setViewportSize(size);
  }
  const filter = page.locator('.header button[aria-pressed]', { hasText: LABELS.supportWaiting });
  await filter.click();
  // The inbox's rows are buttons; the team's own chats beside them are links that look the same.
  const rows = await page.locator('button.chat-row').count();
  const marked = await page.locator('button.chat-row [data-waits]').count();
  const counted = Number((await filter.innerText()).replace(/\D/g, ''));
  if (!rows || rows !== marked || rows !== counted) throw new Error(`${counted} said to wait, ${rows} listed, ${marked} of them marked`);
  console.log(`     ${counted} waiting, listed and marked · the header clear at 1024, 1280 and 1440px`);
});

/**
 * Who of the team answered.
 *
 * The team is one side of the conversation, and its lines were drawn like
 * one's own: no name, no face. Two colleagues in one chat were two unsigned
 * bubbles, and the list said "You:" before either's (23 December 2026).
 */
await step('support: an answer says who of the team wrote it, in the chat and in the list', async () => {
  await closeSheets(page);
  const { widgetId } = await switchOnSupport(page);
  const conversation = await page.evaluate(async (widget) => {
    const json = { 'content-type': 'application/json' };
    const session = await (await fetch(`/w/${widget}/session`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'Two answers' }) })).json();
    await fetch(`/w/${widget}/messages`, { method: 'POST', headers: { ...json, 'x-widget-session': session.session }, body: JSON.stringify({ body: 'Is anybody there?' }) });
    return session.conversation.id;
  }, widgetId);
  const answer = (from, body) => from.evaluate(async ({ id, body }) => {
    const workspace = (await (await fetch('/api/session')).json()).workspaces[0].id;
    const reply = await fetch(`/api/workspaces/${workspace}/conversation-messages`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ conversation_id: id, body }),
    });
    if (!reply.ok) throw new Error(`the answer was refused: ${reply.status}`);
  }, { id: conversation, body });

  const second = await browser.newContext({ viewport: { width: 1100, height: 800 }, locale });
  try {
    const grace = await second.newPage();
    await grace.goto(base, { waitUntil: 'networkidle' });
    await grace.fill('#email', 'grace@kolibri.dev');
    await grace.fill('#password', 'kolibri-demo');
    await grace.click('button[type="submit"]');
    await grace.waitForSelector('.shell', { timeout: 15000 });
    await answer(page, 'Ada here.');
    await answer(page, 'One moment.');
    await answer(grace, 'I have it.');
  } finally {
    await second.close();
  }

  await page.goto(`${base}/support/${conversation}`, { waitUntil: 'networkidle' });
  await page.locator('.thread [data-line]', { hasText: 'I have it.' }).waitFor({ timeout: 10000 });
  const lines = await page.locator('.thread [data-line]').evaluateAll((all) => all.map((line) => ({
    said: line.querySelector('.md')?.textContent.trim(),
    who: line.querySelector('.thread-who')?.textContent.trim() ?? '',
    face: line.querySelector('.avatar')?.getAttribute('aria-label') ?? '',
  })));
  const wanted = [['Is anybody there?', 'Two answers'], ['Ada here.', 'Ada Lovelace'], ['One moment.', ''], ['I have it.', 'Grace Hopper']];
  for (const [said, who] of wanted) {
    const line = lines.find((one) => one.said === said);
    if (line?.who !== who || line.face !== who) throw new Error(`"${said}" should be signed "${who}" and is ${JSON.stringify(line)}`);
  }
  // The newest one stays in sight while an answer to it is written.
  await page.locator('.chat-main textarea').fill('one\ntwo\nthree\nfour\nfive');
  await page.waitForTimeout(300);
  const under = await page.locator('.thread').evaluate((box) => {
    const last = [...box.querySelectorAll('[data-line]')].at(-1);
    return Math.round(last.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom);
  });
  await page.locator('.chat-main textarea').fill('');
  if (under > 0) throw new Error(`with five lines written the newest message is ${under}px under the edge`);
  const row = (await page.locator('.chat-row[aria-current=true] .chat-row-said').innerText()).trim();
  if (!row.includes('Grace') || !row.includes('I have it.')) throw new Error(`the list says "${row}" of Grace's answer`);
  console.log(`     ${lines.map((line) => line.who || '〃').join(', ')} · list: ${row}`);
});

/**
 * The chat window where it lives: on somebody else's site.
 *
 * A site of its own, on a port of its own, with this instance's loader in it —
 * the one arrangement in which the loader, the frame, its allowed sites and the
 * host's own storage all have a say. A real server rather than a page answered
 * by the browser's own routing: Chromium lets a page it cannot place nowhere
 * near `localhost`, and the loader would never arrive. What is walked is what a
 * visitor can lose: a question asked with nothing asked of them first, an
 * address left once they have to wait, and an answer that arrives while they
 * read the site's next page.
 */
await step('support: asked on another site, answered on its next page', async () => {
  const { widgetId } = await switchOnSupport(page);
  const question = `Do you deliver on Saturdays? ${Date.now()}`;
  const host = createServer((_, response) => {
    response.setHeader('content-type', 'text/html');
    response.end(`<!doctype html><title>A shop</title><body style="background:#fff"><h1>A shop</h1>
      <script>window.kolibriChat = { widget: '${widgetId}' };</script><script src="${base}/widget.js" async></script>`);
  });
  await new Promise((done) => host.listen(0, 'localhost', done));
  const address = `http://localhost:${host.address().port}`;
  const allow = (origins) => page.evaluate(async ({ id, origins }) => {
    const workspace = (await (await fetch('/api/session')).json()).workspaces[0].id;
    const before = (await (await fetch(`/api/workspaces/${workspace}/widgets`)).json()).find((one) => one.id === id).origins;
    await fetch(`/api/widgets/${id}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ origins }),
    });
    return before;
  }, { id: widgetId, origins });
  const before = await allow([address]);
  const site = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale });
  try {
    const shop = await site.newPage();
    const asked = [];
    shop.on('request', (request) => { if (request.url().startsWith(base)) asked.push(new URL(request.url()).pathname); });
    await shop.goto(`${address}/`);
    await shop.locator('.launcher').waitFor();
    await shop.waitForTimeout(400);
    if (asked.join() !== '/widget.js') throw new Error(`a visitor who pressed nothing cost ${asked.join(', ')}`);

    await shop.locator('.launcher').click();
    const chat = shop.frameLocator('iframe');
    await chat.locator('textarea').fill(question);
    await chat.locator('textarea').press('Enter');
    await chat.locator('.thread [data-line]', { hasText: question }).waitFor({ timeout: 10000 });
    // Asked for now, and not before: there is somebody to wait for.
    await chat.locator('input[type=email]').fill('linus@example.com');
    await chat.locator('input[type=email]').press('Enter');
    await chat.locator('input[type=email]').waitFor({ state: 'detached', timeout: 10000 });

    await shop.goto(`${address}/delivery`);
    await shop.waitForSelector('iframe', { state: 'attached', timeout: 10000 });
    if (await shop.locator('.panel').isVisible()) throw new Error('the next page opened the chat by itself');
    const row = await page.evaluate(async (words) => {
      const workspace = (await (await fetch('/api/session')).json()).workspaces[0].id;
      const lines = await (await fetch(`/api/workspaces/${workspace}/conversation-messages?limit=500`)).json();
      const line = (lines.items ?? lines).find((one) => one.body === words);
      const rows = await (await fetch(`/api/workspaces/${workspace}/conversations`)).json();
      await fetch(`/api/workspaces/${workspace}/conversation-messages`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ conversation_id: line.conversation_id, body: 'Yes, until noon.' }),
      });
      return rows.find((one) => one.id === line.conversation_id);
    }, question);
    if (row.visitor_email !== 'linus@example.com') throw new Error(`the address left was kept as ${row.visitor_email}`);

    const note = chat.locator('[data-peek]');
    await note.waitFor({ timeout: 10000 });
    if (!(await note.innerText()).includes('Yes, until noon.')) throw new Error(`the note says "${await note.innerText()}"`);
    // Drawn inside the frame: not a word of the conversation in the shop's own page.
    if ((await shop.evaluate(() => document.querySelector('[data-kolibri-chat]').shadowRoot.textContent)).includes('noon')) {
      throw new Error('the shop\'s page holds the words of the answer');
    }
    await note.locator('button').first().click();
    await chat.locator('.thread [data-line]', { hasText: 'Yes, until noon.' }).waitFor({ timeout: 10000 });
    await note.waitFor({ state: 'detached', timeout: 5000 });
    if (await shop.locator('.badge').isVisible()) throw new Error('an answer being read is still counted');
    console.log('     one request before the press, no form before the question, the answer beside the button on the next page');
  } finally {
    await site.close();
    await allow(before);
    host.close();
  }
});

/**
 * A site whose pages change without reloading, and ask for another widget.
 *
 * The loader stays on the page from one screen to the next, and so did the
 * frame it had opened: a merchant who had only looked at the front page's
 * public chat was answered in the dashboard by that one (23 December 2026).
 * Here the page opens one widget's chat, then — as a router would, with no
 * reload — names another, and the next press has to open that one.
 */
await step('support: a site that changes its widget without reloading opens the new one', async () => {
  const { widgetId } = await switchOnSupport(page);
  const host = createServer((_, response) => {
    response.setHeader('content-type', 'text/html');
    response.end(`<!doctype html><title>An app</title><body style="background:#fff"><h1>An app</h1>
      <script>window.kolibriChat = { widget: '${widgetId}' };</script><script src="${base}/widget.js" async></script>`);
  });
  await new Promise((done) => host.listen(0, 'localhost', done));
  const address = `http://localhost:${host.address().port}`;
  const made = await page.evaluate(async ({ first, address }) => {
    const json = { 'content-type': 'application/json' };
    const workspace = (await (await fetch('/api/session')).json()).workspaces[0].id;
    const widgets = await (await fetch(`/api/workspaces/${workspace}/widgets`)).json();
    const one = widgets.find((row) => row.id === first);
    await fetch(`/api/widgets/${first}`, { method: 'PATCH', headers: json, body: JSON.stringify({ origins: [address] }) });
    const second = await (await fetch(`/api/workspaces/${workspace}/widgets`, {
      method: 'POST', headers: json,
      body: JSON.stringify({ project_id: one.project_id, name: 'Behind the login', identity: 'anonymous', origins: [address] }),
    })).json();
    return { before: one.origins, second: second.id };
  }, { first: widgetId, address });
  const site = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale });
  try {
    const app = await site.newPage();
    await app.goto(`${address}/`);
    await app.locator('.launcher').click();
    const frames = () => app.evaluate(() =>
      [...document.querySelector('[data-kolibri-chat]').shadowRoot.querySelectorAll('iframe')].map((frame) => new URL(frame.src).pathname));
    const first = await frames();
    if (first.join() !== `/w/${widgetId}`) throw new Error(`the first press opened ${first.join(', ')}`);
    await app.locator('.launcher').click();

    // The router moves on and names the other widget; nothing reloads.
    await app.evaluate((id) => { window.kolibriChat = { widget: id }; }, made.second);
    await app.locator('.launcher').click();
    const then = await frames();
    if (then.join() !== `/w/${made.second}`) throw new Error(`after the switch the chat is ${then.join(', ') || 'none'}, one frame for /w/${made.second} expected`);
    await app.frameLocator('iframe').locator('textarea').waitFor({ timeout: 10000 });
    console.log('     the first widget, then — with no reload — the one the page names now, in a single frame');
  } finally {
    await site.close();
    await page.evaluate(async ({ first, before, second }) => {
      const json = { 'content-type': 'application/json' };
      await fetch(`/api/widgets/${first}`, { method: 'PATCH', headers: json, body: JSON.stringify({ origins: before }) });
      await fetch(`/api/widgets/${second}`, { method: 'DELETE' });
    }, { first: widgetId, before: made.before, second: made.second });
    host.close();
  }
});

/** A line of a chat, on either side of it, and the inbox open on the chat whose last line is `last`. */
const saying = (window, words) => window.locator('.thread [data-line]', { hasText: words });
const openInInbox = async (last) => {
  await page.goto(`${base}/support`, { waitUntil: 'networkidle' });
  await page.locator('button.chat-row', { hasText: last }).first().click();
  await saying(page, last).waitFor({ timeout: 10000 });
};

/**
 * What stands under an assistant's answer: a question to go on with, and "not
 * quite". Both are pressed rather than typed, and both have to arrive like a
 * line that was: said in the visitor's name, and answered. What was not right
 * is read under that answer in the inbox, by whoever can mend the page.
 *
 * And the one fact a member gives the assistant, typed and sent with Enter: the
 * visitor gets the answer made of it and never the fact. The first person to use
 * it sent them the fact.
 */
await step('support: a suggested question is tapped, and "not quite" says what was missing', async () => {
  const { widgetId, close } = await switchOnAssistant(page, [
    { answer: 'The shop plan costs 29 EUR.', suggestions: ['Is there a trial?', 'Can I pay by invoice?'] },
    { answer: 'Yes, there is one.' },
    { answer: 'It is 14 days long and ends by itself.' },
    { answer: 'Somebody of the team will tell you.', sources: [], handover: true },
    { answer: 'There is none in Kiel yet.', sources: [] },
  ]);
  const stranger = await browser.newContext({ viewport: { width: 400, height: 640 }, locale });
  try {
    const visitor = await stranger.newPage();
    await visitor.goto(`${base}/w/${widgetId}`, { waitUntil: 'networkidle' });
    await visitor.locator('textarea').fill('What does it cost?');
    await visitor.keyboard.press('Enter');
    await saying(visitor, 'The shop plan costs 29 EUR.').locator('button', { hasText: 'Is there a trial?' }).click();
    const second = saying(visitor, 'Yes, there is one.');
    await second.waitFor({ timeout: 10000 });
    await visitor.locator('.thread-line.mine', { hasText: 'Is there a trial?' }).waitFor({ timeout: 10000 });
    if (await visitor.locator('button', { hasText: 'Can I pay by invoice?' }).count()) throw new Error('a question that was passed over is still offered');

    await second.locator('button', { hasText: LABELS.notQuite }).click();
    await second.locator('button', { hasText: LABELS.somethingMissing }).click();
    await visitor.locator('.thread-line.mine', { hasText: LABELS.saidMissing }).waitFor({ timeout: 10000 });
    await saying(visitor, 'It is 14 days long').waitFor({ timeout: 10000 });

    await openInInbox('It is 14 days long');
    const rated = await saying(page, LABELS.ratedMissing).allInnerTexts();
    if (rated.length !== 1 || !rated[0].includes('Yes, there is one.')) throw new Error(`the inbox marks ${JSON.stringify(rated)} as the answer something was missing from`);

    await visitor.locator('textarea').fill('Is there a branch in Kiel?');
    await visitor.keyboard.press('Enter');
    await page.locator('.chat-main button', { hasText: LABELS.giveFact }).click({ timeout: 10000 });
    await page.locator('.chat-main textarea').fill('no, bare fact');
    await page.keyboard.press('Enter');
    await saying(visitor, 'There is none in Kiel yet.').waitFor({ timeout: 10000 });
    await saying(page, 'There is none in Kiel yet.').waitFor({ timeout: 10000 });
    if ((await visitor.content()).includes('bare fact') || await saying(page, 'bare fact').count()) throw new Error('the visitor was sent the fact and not the answer');
    console.log('     tapped and answered, doubted and answered again, the inbox says which answer lacked something, and a fact became an answer');
  } finally {
    await stranger.close();
    await close();
  }
});

/**
 * The chat inside the site's own app: opened from a button of the page's with
 * the question in the field, aware of the screen it is on, and offering what
 * the page can do — which happens when the visitor presses, and not before.
 */
await step('support: the page asks for the visitor, says where they are, and does what they press', async () => {
  let widgetId = '';
  const host = createServer((_, response) => {
    response.setHeader('content-type', 'text/html');
    response.end(`<!doctype html><title>An app</title><body style="background:#fff"><h1>Marketing</h1>
      <button data-kolibri-ask="Write me a campaign for Friday">?</button>
      <script>window.kolibriChat = { widget: '${widgetId}', page: 'Marketing', actions: { campaign: (values) => { window.form = values.text; } } };</script>
      <script src="${base}/widget.js" async></script>`);
  });
  await new Promise((done) => host.listen(0, 'localhost', done));
  const address = `http://localhost:${host.address().port}`;
  const desk = await switchOnAssistant(page, [
    { answer: 'The button opens the form with this text.', action: 'campaign', values: [{ field: 'text', value: 'Two for one on Friday' }] },
  ], {
    origins: [address], app_actions: [{ name: 'campaign', label: 'Create a campaign', saves: false, fields: [{ key: 'text', label: 'Message' }] }],
  });
  widgetId = desk.widgetId;
  const site = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale });
  try {
    const app = await site.newPage();
    await app.goto(`${address}/`);
    await app.locator('.launcher').waitFor();
    await app.locator('[data-kolibri-ask]').click();
    const chat = await (await app.waitForSelector('iframe')).contentFrame();
    await chat.waitForFunction(() => document.querySelector('textarea')?.value === 'Write me a campaign for Friday', null, { timeout: 10000 });
    await chat.locator('main', { hasText: `${LABELS.youAreOn}Marketing` }).waitFor({ timeout: 10000 });
    if (await chat.locator('.thread [data-line]').count()) throw new Error('a question put in the field was sent without the visitor');

    await chat.locator('textarea').press('Enter');
    const offer = saying(chat, 'The button opens the form').locator('button', { hasText: LABELS.openForm });
    await offer.waitFor({ timeout: 10000 });
    if (await app.evaluate(() => window.form)) throw new Error('the page did something nobody had pressed for');
    await offer.click();
    await chat.locator('[role=status]', { hasText: LABELS.formOpen }).waitFor({ timeout: 10000 });
    const form = await app.evaluate(() => window.form);
    if (form !== 'Two for one on Friday') throw new Error(`the page's form was given "${form}"`);

    await openInInbox('The button opens the form');
    await saying(page, `${LABELS.writtenOn}Marketing`).waitFor({ timeout: 10000 });
    await saying(page, `${LABELS.openedInApp}Create a campaign`).waitFor({ timeout: 10000 });
    console.log('     asked by a button of the page, written on Marketing, the form opened on the press and not before');
  } finally {
    await site.close();
    await desk.close();
    host.close();
  }
});

/**
 * A note is for the team, and so is the next one, typed straight after it: the
 * field stays on notes until the button is pressed again. It once did not, and
 * the second note went to the visitor. The answer that follows is what says the
 * visitor's window has heard everything there was to hear — and a reload, that
 * the note is not in what the chat is read from either.
 *
 * The tenth chat opened from this address within the minute, on a fresh
 * instance, and ten is what the server lets one address have
 * (`LIMITS.widgetSession`). A step after this one has to go on in a chat there
 * is, or it meets a 429 that looks like a window which lost the visitor's line.
 */
await step('support: a note to the team is not in the visitor\'s window', async () => {
  const { widgetId } = await switchOnSupport(page);
  const [question, note, second, answer] = ['Is my order on its way?', 'Careful, they left us once', 'And no discount', 'It left this morning'].map((words) => `${words} ${Date.now()}`);
  const stranger = await browser.newContext({ viewport: { width: 400, height: 640 }, locale });
  try {
    const visitor = await stranger.newPage();
    await visitor.goto(`${base}/w/${widgetId}`, { waitUntil: 'networkidle' });
    await visitor.locator('textarea').fill(question);
    await visitor.keyboard.press('Enter');
    await openInInbox(question);
    const noting = page.locator('.chat-main button', { hasText: LABELS.noteToTeam });
    await noting.click();
    for (const words of [note, second, answer]) {
      if (words === answer) await noting.click();
      await page.locator('.chat-main textarea').fill(words);
      await page.keyboard.press('Enter');
      await saying(page, words).waitFor({ timeout: 10000 });
    }
    if (await page.locator('.thread-line.aside').count() !== 2) throw new Error('the notes are not told apart from the answer after them');
    const shown = async () => {
      await saying(visitor, answer).waitFor({ timeout: 10000 });
      const seen = await visitor.content();
      if (seen.includes(note) || seen.includes(second)) throw new Error('the visitor is shown the team\'s note');
    };
    await shown();
    await visitor.reload({ waitUntil: 'networkidle' });
    await shown();
    console.log('     two notes in the inbox, the answer after them with the visitor, and nothing of the notes');
  } finally {
    await stranger.close();
  }
});

/**
 * What a widget reads and by which rules, from the knowledge base down to one
 * page: the card, the chart, a branch, and the page behind a box.
 */
await step('pages: a widget\'s pages and rules are drawn, and a branch opens', async () => {
  const widgetId = await switchOnKnowledge(page);
  await page.goto(`${base}/pages/knowledge`, { waitUntil: 'networkidle' });
  await page.locator(`a[href="/pages/knowledge/${widgetId}"]`, { hasText: 'Help centre' }).click();
  await page.waitForURL(`**/pages/knowledge/${widgetId}`, { timeout: 8000 });
  const box = (words) => page.locator('.flow-node', { hasText: words });
  // Few pages, so all of them stand open; the one that is not read is named above the chart and marked in it.
  await box('A refund step by step').waitFor({ timeout: 8000 });
  if (!await box('What we never tell a customer').locator('.text-warn').count()) throw new Error('a page no visitor may read is not marked');
  const outline = await page.locator('.flow > li > ul > li > ul > li').count();
  const more = box('Paying and invoices').locator('button');
  await more.click();
  if (await more.getAttribute('aria-expanded') !== 'false' || await box('A refund step by step').count()) throw new Error('the branch did not close');
  if (await box('Say du in German.').count()) throw new Error('a rule stands open before anybody asked for it');
  await page.locator('[data-flow="rule:style"] button').click();
  await box('Say du in German.').waitFor({ timeout: 4000 });
  await page.locator('.flow a', { hasText: 'Paying and invoices' }).click();
  await page.waitForURL('**/pages/*', { timeout: 8000 });
  console.log(`     ${outline} boxes beside the two halves, a branch closed, the rules opened, a page behind its box`);
});

/**
 * The editor's conveniences, and a checkbox that can actually be ticked.
 *
 * `shared/src/modules/pages/editor.ts` is tested as what it is — pure rewrites of a string —
 * so what is left for a browser is the wiring: that Enter reaches the rewrite
 * at all, and that a box ticked in the preview changes the *markdown* rather
 * than only the pixel.
 */
await step('editor: Enter continues a list, and a box can be ticked', async () => {
  await page.goto(`${base}/chat`, { waitUntil: 'networkidle' });
  await closeTour(page);
  await page.locator('.chat-list .chat-row, .chat-list .chat-person').last().click();
  await page.waitForSelector('.chat-composer textarea');
  const box = page.locator('.chat-composer textarea');
  // Typed as fast as the browser will accept, deliberately. Restoring the caret
  // one animation frame after the rewrite instead of in the same commit loses
  // whatever is typed inside that frame — 10 of 12 runs came out as `- [ ] wo`
  // with the `t` somewhere further down — and nobody pauses after Enter.
  await box.fill('');
  await box.type('- [ ] one', { delay: 0 });
  await page.keyboard.press('Enter');
  await box.type('two', { delay: 0 });
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await box.type('nested', { delay: 0 });
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  const typed = await box.inputValue();
  if (typed !== '- [ ] one\n- [ ] two\n  - [ ] nested\n') throw new Error(`Enter produced ${JSON.stringify(typed)}`);

  await page.click(`.chat-composer button:has-text("${LABELS.preview}")`);
  await page.waitForSelector('.editor .md input[type=checkbox]');
  const boxes = page.locator('.editor .md input[type=checkbox]');
  if (await boxes.first().isDisabled()) throw new Error('the preview offers a checkbox nobody can tick');
  await boxes.nth(1).click();
  await page.waitForTimeout(300);
  await page.click(`.chat-composer button:has-text("${LABELS.write}")`);
  const ticked = await box.inputValue();
  if (!ticked.includes('- [x] two')) throw new Error(`ticking the second box left ${JSON.stringify(ticked)}`);
  if (ticked.includes('- [x] one')) throw new Error('ticking one box ticked another');
  console.log('     the list wrote itself, and the box that was clicked is the box that changed');
  await box.fill('');
});

/**
 * A checklist in a page, ticked where it is read.
 *
 * It was inert here until the tick had somewhere honest to go. A page's body is
 * a CRDT, and the only way to write that field used to be to replace it — which
 * for a tick means tombstoning every character of the document to change one,
 * and losing whatever somebody else had typed meanwhile. So the box was drawn
 * disabled and the answer was "open the editor".
 *
 * What a browser has to prove is the half a unit test cannot: that the click
 * reaches `crdt.edit` rather than a replacement, and therefore that the *two
 * halves of the row still agree afterwards*. `content` is what every screen
 * renders; the CRDT is what the editor opens on. They disagreed once before,
 * for weeks, and nothing but a screen noticed — so this step reads both.
 */
await step('a box in a page is ticked where it is read, and the editor agrees', async () => {
  const id = await page.evaluate(async () => {
    const workspace = localStorage.getItem('kolibri.workspace');
    const made = await (await fetch(`/api/workspaces/${workspace}/pages`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'include',
      body: JSON.stringify({
        title: `Smoke: Abnahme ${Date.now()}`,
        content: '# Abnahme\n\n- [ ] Server\n- [ ] Client\n\nDer Satz darunter bleibt, wie er ist.\n',
      }),
    })).json();
    return made.id ?? made.page?.id;
  });
  if (!id) throw new Error('the fixture page reached no server row');

  await page.goto(`${base}/pages/${id}`, { waitUntil: 'networkidle' });
  await closeTour(page);
  await page.waitForSelector('.annotatable .md input[type=checkbox]', { timeout: 8000 });
  const boxes = page.locator('.annotatable .md input[type=checkbox]');
  if (await boxes.first().isDisabled()) throw new Error('the page offers a checkbox nobody can tick');

  // The second one, so "the box that was clicked is the box that changed" is a
  // claim with something to be wrong about.
  await boxes.nth(1).click();
  await page.waitForTimeout(600);

  const stored = await page.evaluate(
    (pid) => fetch(`/api/pages/${pid}`, { credentials: 'include' }).then((res) => res.json()),
    id,
  );
  const text = String(stored.content ?? '');
  if (!text.includes('- [x] Client')) throw new Error(`the tick never reached the server: ${JSON.stringify(text)}`);
  if (text.includes('- [x] Server')) throw new Error('ticking one box ticked another');
  if (!text.includes('Der Satz darunter bleibt')) throw new Error('the rest of the page did not survive the tick');

  // The editor is the one screen that reads the CRDT rather than `content`.
  // If the tick had gone in as a replacement this is where it would show.
  await page.locator(`button:has-text("${LABELS.edit}")`).first().click();
  await page.waitForSelector('.page-reading textarea', { timeout: 8000 });
  const editing = await page.locator('.page-reading textarea').inputValue();
  if (!editing.includes('- [x] Client') || editing.includes('- [x] Server')) {
    throw new Error(`the editor disagrees with the page: ${JSON.stringify(editing)}`);
  }
  console.log('     ticked in the page, same in `content` and in the CRDT the editor opens on');
});

/**
 * Signing in an assistant that cannot hold a header.
 *
 * `test/oauth.test.ts` proves the protocol — discovery, PKCE, single-use codes,
 * rotation. What only a browser can prove is that somebody can actually press
 * the button: the instance sends `form-action 'self'` on everything, and a
 * browser applies that to where a form's *redirect* lands, so the consent page
 * silently refused to submit until its policy named the client. Nothing on the
 * server could see that.
 */
await step('a connector can be authorised in a browser', async () => {
  const redirect = 'https://claude.example/callback';
  const verifier = 'smoke-verifier-that-is-long-enough-to-be-one';
  const challenge = createHash('sha256').update(verifier).digest('base64url');

  const meta = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
  const client = await (await fetch(meta.registration_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Smoke', redirect_uris: [redirect] }),
  })).json();

  const query = new URLSearchParams({
    response_type: 'code', client_id: client.client_id, redirect_uri: redirect,
    code_challenge: challenge, code_challenge_method: 'S256', scope: 'read write', state: 'smoke',
  });

  // A fresh context carrying the signed-in session, the way a connector's popup
  // arrives once somebody is already signed in here.
  const popup = await browser.newContext({ viewport: { width: 900, height: 800 }, locale, storageState: await ctx.storageState() });
  const view = await popup.newPage();
  let code = '';
  /*
   * Waited for, not slept through.
   *
   * This used to press Allow, sleep a flat 1.2s and read `code`, and it failed
   * on a CI runner reporting a form-action policy that was never wrong. The
   * request trace says why: the 302 is followed immediately, but Chromium
   * issues the callback request *twice* — once during the click, and again
   * about 1.05s later — and only the second one is the one the route handler
   * is given. The old budget straddled that gap by roughly 150ms, so which
   * side of it a run landed on was the runner's business, not this instance's.
   *
   * So wait for the redirect itself. Then the gap can be whatever it likes.
   *
   * And wait for it as a *request*, not only as a route. Playwright does not
   * route the target of a redirect, so the first callback request goes to the
   * network: on a runner without one it fails to resolve and Chromium tries
   * again, and the retry is what the route handler was given. Behind a proxy —
   * a sandboxed agent's browser — it fails at the tunnel instead, is never
   * retried, and the handler never ran: the step reported a form-action policy
   * that was letting the redirect through every time. The request event fires
   * either way, before the network is asked, and it is exactly the proof this
   * step wants: a policy that refused the redirect would stop it before any
   * request was made.
   */
  let arrived = () => {};
  const back = new Promise((resolve) => { arrived = resolve; });
  const heard = (url) => {
    const found = new URL(url).searchParams.get('code');
    if (found) code = found;
    arrived();
  };
  view.on('request', (request) => { if (request.url().startsWith(redirect)) heard(request.url()); });
  await view.route(`${redirect}*`, (route) => {
    heard(route.request().url());
    route.fulfill({ status: 200, contentType: 'text/html', body: 'ok' });
  });
  try {
    await view.goto(`${base}/oauth/authorize?${query}`);
    await view.waitForSelector('.box form', { timeout: 10000 });
    await view.locator('button.primary').click();
    const pressed = Date.now();
    // `unref`, so a redirect that never comes cannot hold the process open past
    // the failure it is about to report.
    await Promise.race([back, new Promise((resolve) => setTimeout(resolve, 15000).unref())]);
    if (!code) throw new Error('pressing Allow produced no code — check the page\'s form-action policy');
    // Printed rather than assumed: the next time this drifts, the log says how
    // close it came instead of only whether it made it.
    console.log('     the browser came back with a code after', Date.now() - pressed, 'ms');

    const granted = await (await fetch(`${base}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code', code, client_id: client.client_id,
        redirect_uri: redirect, code_verifier: verifier,
      }).toString(),
    })).json();
    if (granted.token_type !== 'Bearer') throw new Error(`the token endpoint said ${JSON.stringify(granted)}`);

    const call = await (await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${granted.access_token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    })).json();
    const tools = call.result?.tools?.length ?? 0;
    if (tools < 10) throw new Error(`the granted token reached ${tools} tools`);
    console.log('     authorised in a browser, and the token reaches', tools, 'tools');
  } finally {
    await popup.close();
  }
});

/**
 * The same button, for a client whose callback is not the end of the line.
 *
 * Gemini registers a relay: it takes the code and forwards the browser to
 * another origin. Chrome holds `form-action` against that hop too, so a policy
 * naming only the registered address let the step above pass while everybody
 * adding this instance to Gemini sat on a consent page that did not move.
 *
 * Two real loopback servers rather than routes, because Playwright does not
 * route the target of a redirect and the second hop is the whole question.
 * `localhost` and `127.0.0.1` are two origins, which is all it takes.
 */
await step('a connector whose callback forwards elsewhere can be authorised too', async () => {
  const serve = (handler) => new Promise((resolve) => {
    const server = createServer(handler).listen(0, () => resolve(server));
  });
  const app = await serve((_, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>connected</h1>'));
  const finish = `http://127.0.0.1:${app.address().port}/done`;
  let code = '';
  const relay = await serve((req, res) => {
    code = new URL(req.url, 'http://localhost').searchParams.get('code') ?? code;
    res.writeHead(302, { location: finish }).end();
  });
  const redirect = `http://localhost:${relay.address().port}/r/smoke`;
  const popup = await browser.newContext({ viewport: { width: 900, height: 800 }, locale, storageState: await ctx.storageState() });
  try {
    const client = await (await fetch(`${base}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'Smoke relay', redirect_uris: [redirect] }),
    })).json();
    const query = new URLSearchParams({
      response_type: 'code', client_id: client.client_id, redirect_uri: redirect,
      code_challenge: createHash('sha256').update('smoke-relay-verifier').digest('base64url'),
      code_challenge_method: 'S256', scope: 'read write', state: 'smoke',
    });
    const view = await popup.newPage();
    await view.goto(`${base}/oauth/authorize?${query}`);
    await view.waitForSelector('.box form', { timeout: 10000 });
    await view.locator('button.primary').click({ noWaitAfter: true });
    await view.waitForURL(finish, { timeout: 10000 }).catch(() => {
      throw new Error(`the browser stopped at ${new URL(view.url()).pathname} ${code ? 'after the relay had the code' : 'before the relay was asked'} — check the consent page's form-action policy`);
    });
    if (!code) throw new Error('the browser arrived, but the relay was never given a code');
    console.log('     through the relay and on to another origin');
  } finally {
    await popup.close();
    relay.close();
    app.close();
  }
});

await step('command palette', async () => {
  await page.keyboard.press('Control+k');
  await page.waitForSelector('.palette input');
  await page.fill('.palette input', 'dark mode');
  await page.waitForTimeout(300);
  const hits = await page.locator('.palette .results button').count();
  if (!hits) throw new Error('no palette hits');
  console.log('     palette hits:', hits);
  await page.keyboard.press('Escape');

  // What it opens goes back to where the palette was called up, which by then is long gone itself.
  const from = page.locator('.rail nav a').nth(1);
  await from.focus();
  await page.keyboard.press('Control+k');
  await page.locator('.palette .results button').filter({ hasText: LABELS.newTask }).last().click();
  await page.waitForSelector('.sheet');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.sheet', { state: 'detached' });
  await page.waitForTimeout(200);
  if (!(await from.evaluate((link) => link === document.activeElement))) throw new Error('a sheet opened from the palette dropped the keyboard on the page');
});

await step('search: prose finds work, and @ offers the people', async () => {
  await page.goto(`${base}/search`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('input');
  const box = page.locator('input').first();
  await box.click();
  // The whole point of the box: a character nobody had to be told about opens
  // a list of real names. If the list is empty the feature is decoration.
  await box.type('@');
  await page.waitForSelector('#search-suggestions [role=option]', { timeout: 5000 });
  const offered = await page.locator('#search-suggestions [role=option]').count();
  if (offered < 2) throw new Error(`the @ list offered ${offered} people`);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  const picked = await box.inputValue();
  if (!/^@\S/.test(picked)) throw new Error(`picking a name left "${picked}" in the box`);
  console.log('     picked:', picked.trim());
  // And prose on its own still answers.
  await box.fill('');
  await box.type('the');
  await page.waitForTimeout(1200);
  const rows = await page.locator('.task-row').count();
  if (!rows) throw new Error('typing words found nothing at all');
  console.log('     rows for a plain word:', rows);
});

/**
 * The three things the box understands that nothing offers a list for.
 *
 * Asserted on structure rather than on headings, so the same run works in
 * every language: which row is first, how many rows there are, and where Enter
 * lands. The identifier is the one that cannot be checked anywhere else — it
 * reaches from the local mirror through the pinned block to the task sheet, and
 * every layer in between has to agree about what `WEB-3` means.
 */
/**
 * The planner's two controls, which both read as doing nothing.
 *
 * **The weeks.** A window is drawn at 12px a day, so four weeks is 348px of
 * timeline — and the box it sits in is as wide as the screen. The lanes used to
 * stop at the timeline's end, leaving row rules ending in mid-air, a today line
 * ending with them, and names clipped at an edge with empty space past it.
 * Changing the weeks moved that edge, so the control looked like it shifted the
 * view rather than lengthening it. The plot fills the box now; what grows is
 * empty timeline, and the days stay 12px.
 *
 * **The comfortable figure.** It only ever tinted a 5px strip on the days
 * actually over it, so on a team under the line it changed nothing visible and
 * read as broken. The number beside each name is the busiest day now, and it
 * answers to the figure.
 *
 * Both are measured rather than eyeballed: a screenshot would have shown the
 * dead space to a person and to nothing else.
 */
await step('the planner fills its box, and the comfortable figure marks who is over', async () => {
  await page.keyboard.press('Escape');
  await page.goto(`${base}/planner`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.planner-scroll', { timeout: 10000 });
  await page.waitForTimeout(1500);

  const weeks = page.getByLabel(LABELS.plannerWeeks);

  // A short window is the one that used to leave the box half empty.
  for (const span of ['4', '8']) {
    await weeks.selectOption(span);
    await page.waitForTimeout(700);
    const fit = await page.evaluate(() => {
      const scroll = document.querySelector('.planner-scroll');
      const names = document.querySelector('.planner-names');
      const lane = document.querySelector('.planner-lane');
      if (!lane) return null;
      const over = scroll.scrollWidth > scroll.clientWidth + 1;
      const dead = Math.round(
        scroll.getBoundingClientRect().width - names.getBoundingClientRect().width - lane.getBoundingClientRect().width,
      );
      return { over, dead };
    });
    if (!fit) throw new Error('the planner drew no lanes to measure');
    // Either it is wider than the box and scrolls, or it fills it. Four pixels
    // of slack for a scrollbar and the sub-pixel rounding of a flex row.
    if (!fit.over && fit.dead > 4) throw new Error(`${span} weeks left ${fit.dead}px of dead space beside the lanes`);
  }

  const limitBox = page.getByLabel(LABELS.plannerLimit);
  const marked = async (value) => {
    await limitBox.fill(value);
    await page.waitForTimeout(600);
    return page.locator('.planner-peak.over').count();
  };
  const peaks = await page.locator('.planner-peak').evaluateAll((els) => els.map((el) => Number(el.textContent)));
  const busiest = Math.max(0, ...peaks);
  if (!busiest) throw new Error('nobody in the seeded workspace has two tasks at once to count');

  // Under the busiest day somebody is over; at it, nobody is.
  const tight = await marked(String(busiest - 1));
  const loose = await marked(String(busiest));
  if (!tight) throw new Error(`a figure of ${busiest - 1} marked nobody, with a busiest day of ${busiest}`);
  if (loose) throw new Error(`a figure of ${busiest} still marked ${loose} people`);
  console.log(`     busiest day ${busiest} · ${tight} over the line at ${busiest - 1}, none at ${busiest}`);

  await limitBox.fill('3');
  await page.waitForTimeout(400);
});

/**
 * The query box, pressed rather than only typed into.
 *
 * This is here because of what it found the first time it ran: Apply spread
 * `field: undefined` into the filter, the header's badge handed that key to
 * `Object.values`, and the screen came down with "This screen did not arrive".
 * Every Apply, on every filter without a custom field in it. The box had unit
 * tests for what it parses and prints, and nothing had ever pressed the button
 * — which is the one thing only a browser can do.
 *
 * So the assertion is not about the parser. It is that the list is still there
 * afterwards, and shorter, and that reopening the box shows the search back
 * with its quotes on.
 */
await step('a page says how finished it is, and the word can be changed', async () => {
  await page.goto(`${base}/pages`, { waitUntil: 'networkidle' });
  await closeTour(page);
  await page.waitForSelector('.page-row', { timeout: 8000 });

  /*
   * The ladder is seeded per workspace, so the first thing worth asserting is
   * that it exists at all — a bootstrap that never ran leaves every page with
   * no status and every one of these assertions passing vacuously.
   */
  const before = await page.locator('.page-row').count();

  // The demo puts the handbook on the settled rung, so there is something to
  // read rather than three identical drafts.
  await page.locator('.page-row-main:has-text("Team handbook")').first().click();
  await page.waitForTimeout(900);
  const chips = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
  if (!chips.includes(RUNGS.final)) {
    throw new Error(`the page does not say which rung it is on: ${chips.slice(0, 120)}`);
  }

  // Changed through the page's own menu, and read back off the chip.
  await page.locator(`.header button[aria-label="${LABELS.moreActions}"]`).click();
  await page.waitForTimeout(400);
  await page.locator('[role=menuitem]').filter({ hasText: new RegExp(`^${LABELS.statusDrawer}`) }).first().click();
  await page.waitForTimeout(250);
  const draft = rungItem(page.locator('[role=menu]').last(), RUNGS.draft).first();
  if (!await draft.count()) throw new Error('the page menu offers no rungs to move to');
  await draft.click();
  await page.waitForTimeout(900);
  const moved = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
  if (!moved.includes(RUNGS.draft)) throw new Error(`the chip did not follow the menu: ${moved.slice(0, 120)}`);
  console.log(`     ${RUNGS.final} -> ${RUNGS.draft} on the handbook`);

  /*
   * And the filter, which is the half that makes the word useful: a wiki where
   * the status is only visible once a page is open is a wiki where nobody ever
   * asks "what is still a draft".
   */
  await page.goto(`${base}/pages`, { waitUntil: 'networkidle' });
  await closeTour(page);
  await page.waitForSelector('.page-row', { timeout: 8000 });
  // In the row above the pages, where it moved from a header too crowded to
  // show the page's own title.
  await page.locator('.list-tools button')
    .filter({ hasText: new RegExp(`${LABELS.filterPages}|${RUNGS.final}`) }).first().click();
  await page.waitForTimeout(350);
  // The rungs are a drawer of the filter, beside the labels and the types —
  // three lists that grow with the workspace, which `check:menus` keeps out of
  // the top level — so the walk opens it the way it opens the page menu's.
  await page.locator('[role=menuitem]').filter({ hasText: new RegExp(`^${LABELS.statusDrawer}`) }).first().click();
  await page.waitForTimeout(250);
  const pick = rungItem(page.locator('[role=menu]').last(), RUNGS.final).first();
  if (!await pick.count()) throw new Error('the filter offers no rungs');
  await pick.click();
  await page.waitForTimeout(800);
  const left = await page.locator('.page-row').count();
  if (!(left > 0 && left < before)) throw new Error(`filtering by a rung left ${left} of ${before} rows`);
  console.log(`     filtered to ${RUNGS.final}: ${left} of ${before} rows`);

  // Put the handbook back, so the next walkthrough reads the wiki this one did.
  await page.goto(`${base}/pages`, { waitUntil: 'networkidle' });
  await closeTour(page);
  await page.locator('.page-row-main:has-text("Team handbook")').first().click();
  await page.waitForTimeout(800);
  await page.locator(`.header button[aria-label="${LABELS.moreActions}"]`).click();
  await page.waitForTimeout(400);
  await page.locator('[role=menuitem]').filter({ hasText: new RegExp(`^${LABELS.statusDrawer}`) }).first().click();
  await page.waitForTimeout(250);
  await rungItem(page.locator('[role=menu]').last(), RUNGS.final).first().click();
  await page.waitForTimeout(700);
});

await step('one box, two places: the list filters and the search finds', async () => {
  await page.goto(`${base}/`, { waitUntil: 'networkidle' });
  await closeTour(page);
  // `.my-work-list` and not `.task-row` anywhere: the overdue bucket above the
  // list and the "created by you" section below it draw the same row and are
  // not filtered, so counting the page counts a superset of what the filter
  // touched — which passes a narrowing assertion while proving nothing.
  const rows = page.locator('.my-work-list .task-row');
  await rows.first().waitFor();
  const before = await rows.count();
  // Asked of the list rather than hard-coded, so the case stays true whatever
  // this walk has already created and assigned by the time it gets here.
  const first = (await rows.first().innerText()).replace(/\s+/g, ' ');
  const identifier = first.match(/[A-Z][A-Z0-9]*-\d+/)?.[0];
  const phrase = first.replace(/^\S+\s+/, '').match(/^[\p{L}\p{N}]+ [\p{L}\p{N}]+/u)?.[0];
  if (!identifier || !phrase) throw new Error(`could not read a task out of "${first}"`);

  // Above the list, in the row of tools that used to be squeezed into the
  // header — where, in German at 1024px, it pushed the page's title down to
  // six letters and the sync status out of sight.
  const field = page.locator('.list-tools input[type=text]').first();
  await field.waitFor({ timeout: 5000 });

  const apply = async (query) => {
    await field.fill(query);
    // Longer than the field's own settle, which is what makes it a filter.
    await page.waitForTimeout(900);
    // The list is still a list rather than an error screen. It was not, for as
    // long as this box has existed: applying wrote `field: undefined` into the
    // filter and the badge that counts it handed that to `Object.values`. Unit
    // tests for what the box parses and prints could not see it, because
    // nothing had ever typed into the real one.
    if (await page.locator('button:has-text("Reload"), button:has-text("Neu laden"), button:has-text("Recharger")').count()) {
      throw new Error(`applying "${query}" took the screen down`);
    }
    return rows.count();
  };

  // A task by its own name is one row, and the right one.
  const one = await apply(identifier);
  if (one !== 1) throw new Error(`"${identifier}" left ${one} of ${before} rows`);
  if (!(await rows.first().innerText()).includes(identifier)) {
    throw new Error(`"${identifier}" left a row that is not it`);
  }

  // And two words of its title, quoted, still find it — which the substring
  // this used to be could only do when they were already adjacent and exact.
  const some = await apply(`"${phrase}"`);
  if (!(some >= 1 && some <= before)) throw new Error(`"${phrase}" left ${some} of ${before} rows`);

  /*
   * The half that only a browser can be asked: a name is *picked*, not typed.
   *
   * The list hangs in a portal, because the field stood in the header, which
   * is `overflow-x: auto` and would otherwise have clipped it — and the first
   * version of that portal broke picking outright. The box closes its list when a pointer goes down outside
   * itself, and once the list is portalled out it *is* outside itself: every
   * click dismissed the list under the pointer and the field kept the bare `@`.
   * Nothing static could see it. This is what sees it.
   */
  await field.fill('@');
  await page.waitForSelector('[role=option]', { timeout: 5000 });
  const offered = await page.locator('[role=option]').count();
  const panel = await page.locator('[role=listbox]').first().boundingBox();
  const tools = await page.locator('.list-tools').first().boundingBox();
  if (!(panel.y + panel.height > tools.y + tools.height)) {
    throw new Error('the list of names is drawn inside the row it hangs from, which clips it');
  }
  await page.locator('[role=option]').first().click();
  await page.waitForTimeout(500);
  const carried = await field.inputValue();
  if (carried.trim().length <= 1) throw new Error(`picking a name left the field as "${carried}"`);
  console.log(`     ${before} rows · ${identifier} -> 1 · "${phrase}" -> ${some} · ${offered} names offered · picked into ${JSON.stringify(carried.trim())}`);

  // Put it back, so the filter does not follow the rest of the walk around.
  const restored = await apply('');
  if (restored !== before) throw new Error(`clearing left ${restored} of ${before} rows`);

  /*
   * And the same sentence in the other box.
   *
   * `state`, `priority` and `due` were plain words to the search screen until
   * the two boxes started sharing one reading of a line; a clause typed here
   * searched for its own letters and found nothing. This asks the question the
   * feature is for: does the language mean the same thing in both places.
   */
  await page.goto(`${base}/search?q=${encodeURIComponent('priority = urgent')}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1600);
  const urgent = await page.locator('.task-row').count();
  if (urgent < 1) throw new Error('a clause typed into the search box found nothing');

  // A name nobody has is still prose, in both boxes, and not an error.
  await page.goto(`${base}/search?q=${encodeURIComponent('state = Dnoe')}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1400);
  if (!(await page.locator('main').innerText()).includes('Dnoe')) {
    throw new Error('the search box swallowed a clause it could not resolve');
  }
  console.log(`     search: "priority = urgent" -> ${urgent} tasks · an unresolvable state is named`);
});

await step('search: a phrase, an exclusion, and a task by its own name', async () => {
  await page.goto(`${base}/search`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('input');
  const box = page.locator('input').first();

  const found = async (query) => {
    await box.fill('');
    await box.type(query);
    await page.waitForTimeout(1200);
    return page.locator('.task-row');
  };

  // Two words in that order. `mode dark` is the same two words and is not the
  // phrase, which is the whole of what a quote buys.
  const phrase = await (await found('"dark mode"')).first().innerText();
  if (!/dark mode/i.test(phrase)) throw new Error(`a phrase found "${phrase.replace(/\s+/g, ' ')}"`);
  const reversed = await (await found('"mode dark"')).count();
  if (reversed) throw new Error(`the words the wrong way round still found ${reversed} rows`);

  // The same word, minus what carries the other.
  const loose = await (await found('dark')).count();
  const fewer = await (await found('dark -mode')).count();
  if (!(fewer < loose)) throw new Error(`excluding a word left ${fewer} of ${loose} rows`);
  console.log('     "dark" found', loose, '· "dark -mode" found', fewer);

  // A task's own name, above whatever the words turned up — and Enter is
  // enough, because there is nothing else on this screen Enter could mean.
  const named = (await (await found('WEB-3')).first().locator('.id').innerText()).trim();
  if (named !== 'WEB-3') throw new Error(`an identifier put "${named}" first`);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(800);
  if (!/\/t\//.test(page.url())) throw new Error(`Enter on an identifier went to ${page.url()}`);
  console.log('     WEB-3 opened', new URL(page.url()).pathname);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
});

await step('the server\'s own settings are editable, and stick', async () => {
  await page.goto(`${base}/settings?tab=instance`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('label:has-text("KOLIBRI_MAIL_FROM_NAME")');
  // The variable's own name is on screen beside every field, which is also
  // what makes this findable in three languages.
  const named = await page.locator('label:has-text("KOLIBRI_")').count();
  if (named < 10) throw new Error(`only ${named} settings on the screen`);
  console.log('     settings on the screen:', named);

  const field = page.locator('label:has-text("KOLIBRI_MAIL_FROM_NAME") input');
  await field.fill('Smoke test');
  await page.locator('section:has-text("KOLIBRI_MAIL_FROM_NAME")').getByRole('button', { name: LABELS.save }).click();
  await page.waitForTimeout(600);

  // Written, and read back by a fresh load rather than by the form it was
  // typed into: the point of the screen is that the running server changed.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('label:has-text("KOLIBRI_MAIL_FROM_NAME")');
  const back = page.locator('label:has-text("KOLIBRI_MAIL_FROM_NAME") input');
  if ((await back.inputValue()) !== 'Smoke test') throw new Error('the setting did not survive a reload');

  // And handed back to the environment again, so the run leaves nothing behind.
  await page.locator('label:has-text("KOLIBRI_MAIL_FROM_NAME")').getByRole('button').click();
  await page.locator('section:has-text("KOLIBRI_MAIL_FROM_NAME")').getByRole('button', { name: LABELS.save }).click();
  await page.waitForTimeout(600);
  console.log('     saved, read back, and cleared again');
});

await step('mobile layout', async () => {
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale });
  const m = await mobile.newPage();
  await m.goto(base, { waitUntil: 'domcontentloaded' });
  await m.evaluate((value) => localStorage.setItem('kolibri.locale', value), locale);
  await m.goto(base, { waitUntil: 'networkidle' });
  await m.fill('#email', 'ada@kolibri.dev');
  await m.fill('#password', 'kolibri-demo');
  await m.click('button[type=submit]');
  await m.waitForSelector('.tabbar', { timeout: 15000 });
  await closeTour(m);
  await m.waitForTimeout(1500);
  await m.screenshot({ path: `${shots}/5-mobile.png` });
  await m.emulateMedia({ colorScheme: 'dark' });
  await m.screenshot({ path: `${shots}/6-mobile-dark.png` });
  await m.emulateMedia({ colorScheme: 'light' });

  /*
   * Everything the panel reaches, a phone reaches too.
   *
   * Each area is a button in the bottom bar and a screen that lists its places,
   * except Today, whose button goes to the day and whose other places are
   * behind the reader's face. Anything the desktop has and those screens have
   * not is *unreachable* on a phone. Chat was, once, and nobody noticed until
   * somebody tried to use it on a phone. So the desktop is walked area by area
   * for its destinations and the phone is asked for the same ones, instead of a
   * list here that has to be remembered when an area grows.
   */
  const wanted = new Set();
  await page.goto(base, { waitUntil: 'networkidle' });
  const areas = await page.locator('.rail nav a').count();
  for (let index = 0; index < areas; index += 1) {
    await page.locator('.rail nav a').nth(index).click();
    await page.waitForTimeout(400);
    for (const href of await page.locator('.panel a[href]').evaluateAll((links) => links.map((a) => a.getAttribute('href')))) {
      // The places and the projects. What somebody was last in is this device's
      // own history, and no phone is owed it.
      if (href !== '/' && (/^\/[^/]+$/.test(href) || href.startsWith('/projects/'))) wanted.add(href);
    }
  }
  if (wanted.size < 8) throw new Error(`the panels list only ${wanted.size} places, so this proves nothing`);

  const reachable = new Set();
  const collect = async () => {
    await m.waitForFunction(() => document.querySelectorAll('main.content a[href]').length > 1, null, { timeout: 5000 });
    for (const href of await m.evaluate(() => [...document.querySelectorAll('main.content a[href]')]
      .filter((a) => a.offsetParent !== null)
      .map((a) => a.getAttribute('href')))) reachable.add(href);
  };
  const bar = m.locator('.tabbar a');
  // The address changes a moment before the screen does, and until then the
  // links on show are the last screen's. The screen has arrived when its own
  // name stands over it.
  const arrive = async (press) => {
    const heading = await m.locator('main.content h1').first().innerText();
    await press();
    await m.waitForFunction((was) => (document.querySelector('main.content h1')?.innerText ?? was) !== was, heading, { timeout: 5000 });
  };
  if (await bar.count() !== areas) throw new Error(`the bar has ${await bar.count()} areas and the rail ${areas}`);
  for (let index = 0; index < areas; index += 1) {
    if (index) await arrive(() => bar.nth(index).click());
    await collect();
  }
  await arrive(() => bar.first().click());
  await arrive(() => m.locator('.header a[href="/more"]').click());
  await collect();
  const missing = [...wanted].filter((href) => !reachable.has(href));
  if (missing.length) throw new Error(`the panel reaches these and a phone does not: ${missing.join(', ')}`);
  console.log('     reachable on a phone:', wanted.size, 'of', wanted.size, 'destinations, over', areas, 'areas');
  await m.screenshot({ path: `${shots}/7-mobile-more.png` });
  await mobile.close();
});

/**
 * A menu on a phone: the sheet, the step in, and whether a tap in there acts.
 *
 * `check:menus` measures the geometry of all of this at 390px — that nothing
 * stands outside the window, that the way back works — but it deliberately
 * changes nothing, so the one thing it cannot answer is whether a row *inside*
 * a drawer still does what it says. That matters here more than it looks: on a
 * phone a drawer row is an ordinary menu item that calls `preventDefault` to
 * stay open, and the rows beneath it are ordinary menu items that must not.
 * Get that wrong in either direction and the menu either closes on the way in
 * or never closes at all, and every geometric check stays green.
 *
 * It puts the rung back, because the steps after this one share the workspace.
 */
await step('a drawer on a phone opens into the menu, and a tap in it acts', async () => {
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale });
  const m = await phone.newPage();
  await m.goto(base, { waitUntil: 'domcontentloaded' });
  await m.evaluate((value) => localStorage.setItem('kolibri.locale', value), locale);
  await m.goto(base, { waitUntil: 'networkidle' });
  await m.fill('#email', 'ada@kolibri.dev');
  await m.fill('#password', 'kolibri-demo');
  await m.click('button[type=submit]');
  await m.waitForSelector('.tabbar', { timeout: 15000 });
  await closeTour(m);

  await m.goto(`${base}/pages`, { waitUntil: 'networkidle' });
  await closeTour(m);
  await m.waitForSelector('.page-row', { timeout: 8000 });
  await m.locator('.page-row-main:has-text("Team handbook")').first().click();
  await m.waitForTimeout(900);

  /*
   * The rung it starts on, asserted rather than assumed: setting `draft` on a
   * page that is already a draft proves nothing, and that is exactly how this
   * step would pass while the drawer did nothing at all.
   */
  const first = (await m.locator('main').innerText()).replace(/\s+/g, ' ');
  if (!first.includes(RUNGS.final)) {
    throw new Error(`the handbook is not on ${RUNGS.final} to begin with, so this proves nothing: ${first.slice(0, 120)}`);
  }

  // The menu button in the page's own header, not the tab bar's.
  await m.locator(`.header button[aria-label="${LABELS.moreActions}"]`).click();
  await m.waitForTimeout(450);

  /*
   * The sheet stands on the bottom edge at the full width of the screen. This
   * is the half of the report `check:menus` would pass either way: a menu
   * hanging off its button fits a 390px window too — it just has nowhere to
   * put a drawer, which is how all nineteen of them ended up outside it.
   */
  const sheet = m.locator('[role=menu]').first();
  const shape = await sheet.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return { left: Math.round(box.left), width: Math.round(box.width), bottom: Math.round(innerHeight - box.bottom) };
  });
  if (shape.left !== 0 || shape.width !== 390 || shape.bottom > 1) {
    throw new Error(`the menu is not a sheet: left ${shape.left}, width ${shape.width}, ${shape.bottom}px off the bottom`);
  }

  // One level in, and the drawer is the menu rather than something beside it.
  const drawers = await sheet.locator('[data-drawer]').count();
  await sheet.locator('[data-drawer]').filter({ hasText: new RegExp(`^${LABELS.statusDrawer}`) }).first().click();
  await m.waitForTimeout(350);
  if (await m.locator('[role=menu]').count() !== 1) {
    throw new Error('stepping into a drawer opened a second pane — on a phone it is supposed to replace the one it is in');
  }

  const rung = rungItem(m.locator('[role=menu]').first(), RUNGS.draft).first();
  if (!await rung.count()) throw new Error('the drawer offers no rungs to move to');
  await rung.click();
  await m.waitForTimeout(900);
  const moved = (await m.locator('main').innerText()).replace(/\s+/g, ' ');
  if (!moved.includes(RUNGS.draft)) throw new Error(`a tap inside the drawer did nothing: ${moved.slice(0, 120)}`);
  console.log(`     sheet ${shape.width}px wide on the bottom edge · ${drawers} drawers · stepped in and set ${RUNGS.draft}`);

  /*
   * And back onto the rung the demo seeds it on.
   *
   * Not housekeeping: the step before this one ends by putting the handbook
   * back on `final` for exactly the same reason, and the German leg runs
   * against the database the English leg left behind. Getting this wrong cost
   * a run — the leg that failed was the *other* language, three steps earlier,
   * with a message about a rung that said nothing about a phone.
   */
  await m.locator(`.header button[aria-label="${LABELS.moreActions}"]`).click();
  await m.waitForTimeout(450);
  await m.locator('[role=menu] [data-drawer]').filter({ hasText: new RegExp(`^${LABELS.statusDrawer}`) }).first().click();
  await m.waitForTimeout(350);
  await rungItem(m.locator('[role=menu]').first(), RUNGS.final).first().click();
  await m.waitForTimeout(700);
  const back = (await m.locator('main').innerText()).replace(/\s+/g, ' ');
  if (!back.includes(RUNGS.final)) throw new Error(`left the handbook off ${RUNGS.final}: ${back.slice(0, 120)}`);
  await m.screenshot({ path: `${shots}/8-mobile-menu.png` });

  /*
   * And the same sheet from a button that stands where it comes up.
   *
   * The selection bar is fixed to the bottom edge, so its menus open over it.
   * They opened on the press, the finger was lifted over a row, and the row was
   * chosen: touching "Move to project" moved the task to whichever project had
   * come up underneath. A real tap, because a synthetic click has no lift.
   */
  const website = await m.evaluate(async () => {
    const ws = localStorage.getItem('kolibri.workspace');
    const body = await (await fetch(`/api/workspaces/${ws}/projects`, { credentials: 'include' })).json();
    return (body.projects ?? body).find((one) => one.name === 'Website').id;
  });
  await m.goto(`${base}/projects/${website}`, { waitUntil: 'networkidle' });
  await m.locator(`button[aria-pressed][title="${LABELS.list}"]`).click();
  const row = m.locator('.task-row').first();
  await row.waitFor({ timeout: 6000 });
  // A finger held on a row, for real: the lift ends in a click, and another row
  // is there by then. The boxes take room from the titles, which wrap, and the
  // rows slide down; which ones wrap is up to their titles, so here it is the
  // one above the finger.
  const held = m.locator('.task-row + .task-row').first();
  const above = await held.evaluate((node) => node.previousElementSibling.dataset.task);
  const wraps = await m.addStyleTag({ content: `[data-task="${above}"]:has(.select-box:not(.idle)) { padding-bottom: 72px }` });
  const box = await held.boundingBox();
  const finger = await phone.newCDPSession(m);
  await finger.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
  await m.waitForTimeout(700);
  await finger.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const bar = m.locator('.selection-bar');
  await bar.waitFor({ timeout: 5000 });
  await m.waitForTimeout(400);
  if (await m.locator('.sheet').count()) throw new Error('the long press that starts a selection opened a task as well');
  await wraps.evaluate((node) => node.remove());
  const nameless = await bar.locator('button').evaluateAll((buttons) => buttons
    .filter((button) => !(button.getAttribute('aria-label') || button.title || button.innerText.trim())).length);
  if (nameless) throw new Error(`${nameless} buttons on the selection bar have no name where their words are hidden`);
  // Two rows of buttons here, and the message stands above both.
  const say = (words) => m.evaluate((detail) => window.dispatchEvent(new CustomEvent('kolibri:toast', { detail })), words);
  await say('Smoke: said');
  await m.waitForTimeout(300);
  const covered = await underMessages(m);
  if (covered.length) throw new Error(`the message lies on ${covered.join(', ')}`);
  // Its menus come up from the foot of the screen, over where the message stands.
  await bar.getByRole('button', { name: LABELS.priority }).tap();
  await m.waitForTimeout(400);
  await say('Smoke: said under a menu, and wide enough to lie on its choices');
  await m.waitForTimeout(300);
  const hidden = await underMessages(m, CHOICES);
  if (hidden.length) throw new Error(`the message lies on ${hidden.join(', ')} in the menu`);
  await m.keyboard.press('Escape');
  await m.waitForTimeout(400);
  await bar.locator(`button[title="${LABELS.moveToProject}"]`).tap();
  await m.waitForTimeout(600);
  if (!(await bar.count())) throw new Error('a tap on "move to project" moved the task instead of asking where to');
  if (!(await m.locator(CHOICES).count())) throw new Error('a tap on "move to project" opened nothing');
  await m.keyboard.press('Escape');

  // Over an open sheet a message is still there for somebody who cannot see it.
  await m.waitForTimeout(400);
  await bar.locator('button').last().tap();
  await row.locator('.title').first().tap();
  await m.waitForSelector('.sheet', { timeout: 5000 });
  await say('Smoke: said over a sheet');
  await m.waitForTimeout(300);
  if (await m.locator('.toast').last().evaluate((node) => !!node.closest('[aria-hidden=true]'))) throw new Error('what is said over an open sheet is hidden from a screen reader');
  await phone.close();
});

/**
 * A diagram too big for the column, and the way in to read it.
 *
 * Measured before this existed: the diagram on the page that prompted it is
 * 2968×1185 in its own units and was drawn into the 820px reading column at
 * **0.28**, which renders mermaid's 16px labels at 4.4. It could not even be
 * scrolled — `max-width: 100%` shrinks rather than overflows — and widening
 * the window changed nothing, because the column is 820px at every width.
 *
 * None of the browser checks can see this: `check:responsive` and
 * `check:menus` do not open dialogs, and a diagram is not a menu. So the
 * walkthrough does what a reader does — notice it is too small, open it, and
 * get closer.
 *
 * The demo seeds no diagram, so this makes one. A page more is what the
 * tidying step above already does, and nothing after this counts them.
 */
/** The page the step below makes, so the phone step after it opens the same one. */
let diagramPage = '';

await step('a diagram too small to read opens at a size you can read', async () => {
  const source = [
    'flowchart LR',
    '  subgraph A[Externe Dienste]',
    '    GP[Google Places] --> ST[Stripe Tax]',
    '    IM[IMAP / Caddy TLS] --> MM[Mailhammer]',
    '  end',
    '  subgraph B[Plattform]',
    '    SA[Superadmin-App] --> MO[Module: Website - Rewards]',
    '    MO --> BE[Betrieb: Salon - Spa - Studio]',
    '    BE --> BB[Buchung & Betriebsstammdaten]',
    '    EK[Endkunde] --> BB',
    '    SA --> VA[Vertrag & Abrechnung]',
    '  end',
    '  subgraph C[Vertrieb]',
    '    DS[Dunning & Scoring] --> CR[CRM: Kontakt - Opportunity]',
    '    CR --> PM[Partner - Membership - Provision]',
    '    VP[Vertriebspartner] --> CR',
    '  end',
    '  GP --> SA',
    '  VA --> ST',
    '  BB --> UM[Vertriebsstruktur - Umsatzsplit]',
    '  UM --> PM',
    '  CR -.-> BE',
  ].join('\n');

  const id = await page.evaluate(async ({ text }) => {
    const workspace = localStorage.getItem('kolibri.workspace');
    const made = await (await fetch(`/api/workspaces/${workspace}/pages`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'include',
      body: JSON.stringify({ title: 'Smoke: Systemlandschaft' }),
    })).json();
    const pid = made.id ?? made.page?.id;
    // The title is what the create takes; the text is a second write.
    await fetch(`/api/pages/${pid}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, credentials: 'include',
      body: JSON.stringify({ content: `# Systemlandschaft\n\n\`\`\`mermaid\n${text}\n\`\`\`\n` }),
    });
    return pid;
  }, { text: source });

  diagramPage = id;

  await page.goto(`${base}/pages/${id}`, { waitUntil: 'networkidle' });
  await closeTour(page);
  // Mermaid is never in the bundle; the chunk is fetched the first time a
  // screen actually holds a diagram, so this is the one wait that is real.
  await page.waitForSelector('.md-diagram svg', { timeout: 25000 });
  await page.waitForTimeout(600);

  const measure = async (where) => page.evaluate((sel) => {
    const svg = document.querySelector(sel);
    if (!svg) return null;
    const box = svg.getBoundingClientRect();
    const view = (svg.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number);
    return { width: Math.round(box.width), scale: view[2] ? box.width / view[2] : 0 };
  }, where);

  const small = await measure('.md-diagram svg');
  if (!small || small.scale > 0.6) {
    throw new Error(`this diagram is not the squeezed case the viewer is for: ${JSON.stringify(small)}`);
  }

  await page.locator('.md-diagram-open').first().click();
  await page.waitForTimeout(900);
  const open = await measure('.diagram-stage svg');
  if (!open) throw new Error('the diagram did not open');
  if (!(open.scale > small.scale * 1.4)) {
    throw new Error(`opened no larger than the page: ${small.scale.toFixed(2)} → ${open.scale.toFixed(2)}`);
  }

  /* And it goes further than fitting, which is the whole of "zoom". */
  await page.locator('.diagram-frame').click({ position: { x: 300, y: 200 } });
  await page.keyboard.press('+');
  await page.keyboard.press('+');
  await page.waitForTimeout(300);
  const closer = await measure('.diagram-stage svg');
  if (!(closer.scale > open.scale * 1.2)) {
    throw new Error(`the zoom keys did nothing: ${open.scale.toFixed(2)} → ${closer.scale.toFixed(2)}`);
  }
  // ...and back to where it opened, so one key undoes any amount of poking.
  await page.keyboard.press('0');
  await page.waitForTimeout(300);
  const fitted = await measure('.diagram-stage svg');
  if (Math.abs(fitted.scale - open.scale) > 0.02) {
    throw new Error(`0 did not put it back: ${open.scale.toFixed(2)} vs ${fitted.scale.toFixed(2)}`);
  }

  console.log(`     on the page ${small.scale.toFixed(2)} \u00d7 \u2192 opened ${open.scale.toFixed(2)} \u00d7, zoomed ${closer.scale.toFixed(2)} \u00d7, and 0 fits again`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  if (await page.locator('.diagram-frame').count()) throw new Error('Escape left the viewer open');
});

/**
 * And the gesture a hand reaches for first on glass.
 *
 * The viewer shipped with a wheel, a drag and keys, all of which Playwright
 * sends as a mouse — so "it works on a phone" was an inference, and the one
 * thing nobody had actually done was put two fingers on it. This does, through
 * CDP's own touch events rather than synthesised ones, because a synthetic
 * `PointerEvent` carries no live pointer and `setPointerCapture` throws on it:
 * the code under test would take a path no real finger takes.
 *
 * Four things, and the third is the one that is easy to get wrong: two fingers
 * that keep their distance are a *drag*, not a zoom of 1.0 that quietly resets
 * the position.
 */
await step('two fingers zoom a diagram on a phone', async () => {
  const phone = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale,
  });
  const m = await phone.newPage();
  const cdp = await phone.newCDPSession(m);
  await m.goto(base, { waitUntil: 'domcontentloaded' });
  await m.evaluate((value) => localStorage.setItem('kolibri.locale', value), locale);
  await m.goto(base, { waitUntil: 'networkidle' });
  await m.fill('#email', 'ada@kolibri.dev');
  await m.fill('#password', 'kolibri-demo');
  await m.click('button[type=submit]');
  await m.waitForSelector('.tabbar', { timeout: 15000 });
  await closeTour(m);

  await m.goto(`${base}/pages/${diagramPage}`, { waitUntil: 'networkidle' });
  await closeTour(m);
  await m.waitForSelector('.md-diagram svg', { timeout: 25000 });
  await m.waitForTimeout(500);
  await m.locator('.md-diagram-open').first().click();
  await m.waitForTimeout(900);

  const read = async () => m.evaluate(() => {
    const svg = document.querySelector('.diagram-stage svg');
    const frame = document.querySelector('.diagram-frame');
    if (!svg || !frame) return null;
    const box = svg.getBoundingClientRect();
    const seen = frame.getBoundingClientRect();
    const view = (svg.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number);
    return { scale: view[2] ? box.width / view[2] : 0, y: Math.round(box.top - seen.top) };
  });

  /** Both fingers travel from one pose to the other, in steps, like a hand. */
  const gesture = async (from, to, steps = 10) => {
    const send = (type, points) => cdp.send('Input.dispatchTouchEvent', {
      type, touchPoints: points.map((point, at) => ({ x: point.x, y: point.y, id: at + 1 })),
    });
    await send('touchStart', from);
    await m.waitForTimeout(60);
    for (let n = 1; n <= steps; n++) {
      const part = n / steps;
      await send('touchMove', from.map((point, at) => ({
        x: point.x + (to[at].x - point.x) * part,
        y: point.y + (to[at].y - point.y) * part,
      })));
      await m.waitForTimeout(25);
    }
    await send('touchEnd', []);
    await m.waitForTimeout(250);
  };

  const opened = await read();
  if (!opened) throw new Error('the diagram did not open on the phone');

  await gesture([{ x: 160, y: 420 }, { x: 230, y: 420 }], [{ x: 60, y: 420 }, { x: 330, y: 420 }]);
  const apart = await read();
  if (!(apart.scale > opened.scale * 1.5)) {
    throw new Error(`two fingers apart did not magnify: ${opened.scale.toFixed(2)} → ${apart.scale.toFixed(2)}`);
  }

  await gesture([{ x: 60, y: 420 }, { x: 330, y: 420 }], [{ x: 170, y: 420 }, { x: 220, y: 420 }]);
  const together = await read();
  if (!(together.scale < apart.scale * 0.7)) {
    throw new Error(`two fingers together did not shrink: ${apart.scale.toFixed(2)} → ${together.scale.toFixed(2)}`);
  }

  /* Keeping their distance and walking 200px down: a drag, at the same scale. */
  await gesture([{ x: 150, y: 300 }, { x: 250, y: 300 }], [{ x: 150, y: 500 }, { x: 250, y: 500 }]);
  const carried = await read();
  if (Math.abs(carried.scale - together.scale) > 0.01) {
    throw new Error(`a two-finger drag changed the scale: ${together.scale.toFixed(2)} → ${carried.scale.toFixed(2)}`);
  }
  if (Math.abs((carried.y - together.y) - 200) > 12) {
    throw new Error(`a two-finger drag moved ${carried.y - together.y}px where the fingers moved 200`);
  }

  /* ...and one finger still drags, which the second finger must not have taken. */
  const before = await read();
  await gesture([{ x: 200, y: 300 }], [{ x: 280, y: 400 }]);
  const after = await read();
  if (Math.abs((after.y - before.y) - 100) > 12) {
    throw new Error(`one finger moved it ${after.y - before.y}px where the finger moved 100`);
  }

  console.log(`     pinched ${opened.scale.toFixed(2)} \u2192 ${apart.scale.toFixed(2)} \u2192 ${together.scale.toFixed(2)} \u00d7, carried 200px at one scale, one finger still drags`);
  await m.screenshot({ path: `${shots}/9-pinch.png` });
  await phone.close();
});

await step('offline mode', async () => {
  await ctx.setOffline(true);
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' }).catch(() => {});
  await page.waitForTimeout(1000);
  const rows = await page.locator('.task-row').count();
  console.log('     rows while offline:', rows);
  await ctx.setOffline(false);
});

await step('setup checklist reflects the workspace, empty screens offer help', async () => {
  await page.goto(`${base}/`, { waitUntil: 'networkidle' });
  // One line in the panel until somebody opens it: it was a list of its own at
  // the foot of the sidebar, on every screen, until the last box was ticked.
  await page.click('.setup', { timeout: 5000 });
  await page.waitForSelector('.setup-item', { timeout: 5000 });
  const rows = await page.locator('.setup-item').count();
  const done = await page.locator('.setup-item.done').count();
  console.log('     checklist:', `${done}/${rows} already true of the seeded workspace`);
  if (rows < 3) throw new Error(`checklist has only ${rows} items`);
  // The demo workspace has projects, tasks and pages, so those must read as done.
  if (done < 3) throw new Error(`expected the seeded work to tick at least 3, got ${done}`);

  // Settings always carries a hint, so this is the deterministic end of the
  // mechanism: click it and the guide must open on that card, scrolled to it.
  await page.goto(`${base}/settings?tab=api`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.guide-hint', { timeout: 5000 });
  await page.click('.guide-hint');
  await page.waitForSelector('#guide-assistant');
  // Waited for, not slept on: the guide scrolls smoothly, and how long that
  // takes grows with every card above this one. A fixed 1.1s passed until the
  // support and meetings cards made the way longer, then failed on a slow
  // machine in German, whose cards are the tallest.
  const placed = await page.waitForFunction(() => {
    const box = document.getElementById('guide-assistant')?.getBoundingClientRect();
    return box ? box.top > -60 && box.top < 420 : false;
  }, null, { timeout: 5000 }).then(() => true, () => false);
  if (!placed) throw new Error('the linked card was not scrolled into view');

  // The empty screens that do have something to explain carry one too. The
  // demo workspace is not empty everywhere, so this counts rather than demands.
  let offered = 0;
  for (const path of ['/teams', '/pages', '/inbox']) {
    await page.goto(`${base}${path}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(250);
    if (await page.locator('.empty .guide-hint').count()) offered++;
  }
  console.log('     empty screens offering help:', offered, 'of 3 visited');

  // And a checklist button lands on the tab it names.
  await page.goto(`${base}/settings?tab=members`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.tabs button.active');
  const tab = await page.locator('.tabs button.active').innerText();
  console.log('     settings deep link opened:', tab);
});

await step('a rule is built from a suggestion, tried, saved, switched, deleted and brought back', async () => {
  await page.goto(`${base}/settings?tab=automation`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.rule-row', { timeout: 5000 });
  if (!await page.locator('.auto-row .auto-glyph').count()) throw new Error('the seeded template is missing');
  // Every rule is said in words, whichever trigger it has: the old list knew two of the six.
  const said = await page.locator('.rule-row .rule-open').allInnerTexts();
  if (said.some((text) => /rule\.[a-z]|undefined|\{/i.test(text))) throw new Error(`a rule the list cannot say: ${said.join(' | ')}`);

  // "Whoever starts it is on it": when, one condition, one step, all filled in.
  await page.getByRole('button', { name: LABELS.newRule }).click();
  // The suggestions are a drawer: a line under each says what it is for.
  await page.getByRole('menuitem').last().click();
  await page.getByRole('menuitem', { name: LABELS.ruleStarter }).click();
  await page.waitForSelector('#rule-title');
  const sentence = await page.locator('.rule-said').innerText();
  if (!/\S{3,}.*:.*\S{3,}/s.test(sentence)) throw new Error(`the sentence under the rule says nothing: ${sentence}`);

  // Tried on a real task, and nothing changes by it.
  await page.getByRole('button', { name: LABELS.ruleTry }).click();
  await page.locator('[role=menuitem]').first().click();
  await page.waitForSelector('.rule-try [role=status] .rule-check', { timeout: 8000 });
  const answer = await page.locator('.rule-try [role=status]').innerText();
  if (/rule\.[a-z]/i.test(answer)) throw new Error(`untranslated key in the answer: ${answer}`);
  console.log('     tried it:', answer.replace(/\s+/g, ' ').slice(0, 90));

  const before = await page.evaluate(() => document.querySelectorAll('.rule-row').length);
  await page.locator('#rule-title').fill('Smoke rule');
  await page.getByRole('button', { name: LABELS.save, exact: true }).click();
  await page.waitForSelector('#rule-title', { state: 'detached' });
  const row = page.locator('.rule-row', { hasText: 'Smoke rule' });
  await row.waitFor({ timeout: 8000 });

  // Off and on is one press; the sentence stays readable either way.
  await row.locator('.auto-switch').click();
  if (await row.locator('.auto-switch.on').count()) throw new Error('the switch did not switch');

  // Deleted, and back from the list of deleted ones as it was.
  await row.locator('button').last().click();
  await page.locator('[role=menuitem]').last().click();
  await page.locator('.sheet').getByRole('button', { name: LABELS.deleteWord, exact: true }).click();
  await row.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: LABELS.ruleDeleted }).click();
  await page.locator('.rule-run', { hasText: 'Smoke rule' }).getByRole('button').click();
  await page.locator('.rule-row', { hasText: 'Smoke rule' }).waitFor({ timeout: 8000 });
  const after = await page.evaluate(() => document.querySelectorAll('.rule-row').length);
  if (after !== before + 1) throw new Error(`${before} rules before, ${after} after`);
  console.log('     rules:', after);
});

await step('a button of one’s own is pressed with the keyboard, and taken back', async () => {
  await page.getByRole('button', { name: LABELS.newButton }).click();
  await page.getByRole('menuitem', { name: LABELS.buttonStarter }).click();
  await page.waitForSelector('#rule-title');
  // It is for no project until somebody says which, and not the one the first task on Today is in.
  await page.locator('[data-part="step-0"] select').first().selectOption({ label: 'Mobile app' });
  await page.locator('#rule-title').fill('Smoke button');
  await page.getByRole('button', { name: LABELS.save, exact: true }).click();
  await page.waitForSelector('#rule-title', { state: 'detached' });

  await page.goto(`${base}/`, { waitUntil: 'networkidle' });
  const [id] = await page.evaluate(() => [...document.querySelectorAll('#content [data-task]')].map((entry) => entry.dataset.task));
  await page.goto(`${base}/t/${id}`, { waitUntil: 'networkidle' });
  const where = () => page.evaluate(async (task) => (await (await fetch(`/api/tasks/${task}`)).json()).project_id, id);
  const home = await where();
  await page.getByRole('button', { name: 'Smoke button' }).click();
  await page.waitForSelector('[role=combobox]');
  // One name, one Enter: that is the whole form.
  await page.keyboard.type('a');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.toast');
  await page.waitForTimeout(700);
  if (await where() === home) throw new Error('the button left the task where it was');
  await page.locator('.toast button').first().click();
  await page.waitForTimeout(900);
  if (await where() !== home) throw new Error('Undo did not bring the task back');

  // The palette opened over a selection offers it for what is selected, and the selection is still there afterwards.
  await page.goto(`${base}/`, { waitUntil: 'networkidle' });
  await page.locator(`.task-row input[aria-label="${LABELS.selectRow}"]`).first().check();
  await page.keyboard.press('Control+k');
  await page.keyboard.type('Smoke button');
  await page.waitForTimeout(300);
  const offered = await page.locator('#palette-option-0').innerText();
  if (!/Smoke button.*1 /s.test(offered)) throw new Error(`with one task selected the palette offers "${offered}"`);
  await page.keyboard.press('Escape');
  if (!(await page.locator('.selection-bar').count())) throw new Error('looking into the palette lost the selection');

  // And away with both, so a second run of this script finds the same workspace.
  await page.goto(`${base}/settings?tab=automation`, { waitUntil: 'networkidle' });
  for (const name of ['Smoke button', 'Smoke rule']) {
    const row = page.locator('.rule-row', { hasText: name });
    await row.locator('button').last().click();
    await page.locator('[role=menuitem]').last().click();
    await page.locator('.sheet').getByRole('button', { name: LABELS.deleteWord, exact: true }).click();
    await row.waitFor({ state: 'detached' });
  }
});
await page.screenshot({ path: `${shots}/8-automation.png` });

/**
 * A template by hand, from both of its places.
 *
 * The one every workspace starts with belongs to no project, and a task always
 * does: *Use* sent none and was refused, every time. And picked on a sheet with
 * a line written on it, a template filed a task called after itself.
 */
await step('a template for the whole workspace asks for its project, and leaves what was typed', async () => {
  const task = async (identifier) => page.evaluate(async (wanted) => {
    const ws = localStorage.getItem('kolibri.workspace');
    const rows = await (await fetch(`/api/workspaces/${ws}/tasks?limit=400`)).json();
    return (rows.tasks ?? rows).find((one) => one.identifier === wanted);
  }, identifier);
  const filed = async () => {
    const said = page.locator('.toast', { hasText: /WEB-\d+/ }).last();
    await said.waitFor({ timeout: 6000 });
    const row = await task((await said.innerText()).match(/WEB-\d+/)[0]);
    await page.evaluate((id) => fetch(`/api/tasks/${id}`, { method: 'DELETE' }), row.id);
    await said.waitFor({ state: 'detached', timeout: 8000 });
    return row;
  };
  await page.goto(`${base}/settings?tab=automation`, { waitUntil: 'networkidle' });
  await page.locator('.auto-row', { hasText: 'Feedback request' }).getByRole('button', { name: LABELS.useTemplate, exact: true }).click();
  await page.getByRole('menuitem', { name: /Website/ }).click();
  const used = await filed();
  if (!/^Feedback/.test(used.title)) throw new Error(`it filed "${used.title}"`);

  await openProject(page);
  await newTask(page);
  await page.fill('.sheet input >> nth=0', 'Smoke: the sign-in page is empty !high');
  await page.getByRole('button', { name: LABELS.fromTemplate }).click();
  await page.getByRole('menuitem', { name: /Feedback request/ }).click();
  const typed = await filed();
  if (typed.title !== 'Smoke: the sign-in page is empty' || typed.priority !== 'high') throw new Error(`what was typed became "${typed.title}", ${typed.priority}`);
  if (!typed.description) throw new Error('the template filled in nothing');
});

/** The question used to promise that a sub-task stays, and the server took it along. */
await step('a task is deleted with its sub-task, says so, and comes back with it', async () => {
  const [parent, child] = await page.evaluate(async () => {
    const ws = localStorage.getItem('kolibri.workspace');
    const json = async (path, body) => (await fetch(path, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    const projects = await json(`/api/workspaces/${ws}/projects`);
    const project_id = (projects.projects ?? projects).find((one) => one.name === 'Website').id;
    const top = await json(`/api/workspaces/${ws}/tasks`, { project_id, title: 'Smoke: whole' });
    return [top, await json(`/api/workspaces/${ws}/tasks`, { project_id, title: 'Smoke: its part', parent_id: top.id })];
  });
  /** How many of the two are there, asked until it is as many as expected. */
  const live = async (want) => {
    let there = -1;
    for (let tries = 0; tries < 25 && there !== want; tries += 1) {
      there = await page.evaluate(async (ids) => {
        const ws = localStorage.getItem('kolibri.workspace');
        const rows = await (await fetch(`/api/workspaces/${ws}/tasks?limit=400`)).json();
        return (rows.tasks ?? rows).filter((one) => ids.includes(one.id)).length;
      }, [parent.id, child.id]);
      if (there !== want) await page.waitForTimeout(300);
    }
    if (there !== want) throw new Error(`${there} of the two are there, and not ${want}`);
  };
  await page.goto(`${base}/t/${parent.id}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.sheet .task-title');
  await page.locator('.sheet').getByRole('button', { name: LABELS.moreActions }).first().click();
  await page.getByRole('menuitem', { name: LABELS.deleteTask }).click();
  await page.waitForSelector(`.sheet:has-text("${LABELS.confirmTitle}")`, { timeout: 5000 });
  const question = await page.locator('.sheet').last().innerText();
  if (!LABELS.withSubtask.test(question)) throw new Error(`the sub-task is not mentioned: "${question}"`);
  await page.locator('.sheet').last().getByRole('button', { name: LABELS.confirmDelete, exact: true }).click();
  const said = page.locator('.toast', { hasText: parent.identifier });
  if (!LABELS.withSubtask.test(await said.innerText())) throw new Error(`nor afterwards: "${await said.innerText()}"`);
  await live(0);
  await said.getByRole('button').click();
  await live(2);
  await page.evaluate((id) => fetch(`/api/tasks/${id}`, { method: 'DELETE' }), parent.id);
});

await step('a copy of a project is named in the reader’s language', async () => {
  await openProject(page);
  await page.goto(`${page.url().split('?')[0]}?tab=settings`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: LABELS.copyProject }).click();
  const name = await page.inputValue('#copy-name');
  if (!LABELS.copyName.test(name)) throw new Error(`it suggests "${name}"`);
  await page.keyboard.press('Escape');
});

// --- new steps from here
await step('all work: every tab says how many it holds, and a filter word nobody knows is said', async () => {
  await page.goto(`${base}/work`, { waitUntil: 'networkidle' });
  await page.locator('.header h1', { hasText: LABELS.allWork }).waitFor({ timeout: 5000 });
  const tabs = page.locator('.header .tabs button');
  const seen = [];
  for (let at = 0; at < await tabs.count(); at += 1) {
    await tabs.nth(at).click();
    await page.waitForTimeout(250);
    const told = Number((await tabs.nth(at).innerText()).match(/\d+/)?.[0]);
    const rows = await page.evaluate(() => new Set([...document.querySelectorAll('#content [data-task]')].map((row) => row.dataset.task)).size);
    if (told !== rows) throw new Error(`"${await tabs.nth(at).innerText()}" shows ${rows}`);
    seen.push(told);
  }
  if (seen.length !== 6 || !seen[0]) throw new Error(`tabs: ${seen}`);

  // A misspelt word used to become a search for that word, and found nothing without a sound.
  await tabs.first().click();
  const box = page.locator('.text-input').first();
  await box.fill('priorty = high');
  await box.press('Enter');
  const said = page.locator('.text-danger', { hasText: LABELS.filterTypo });
  await said.first().waitFor({ timeout: 4000 });
  await box.fill('');
  await box.press('Enter');
  console.log('     all, and the five lists:', seen.join(' '));
});

await step('a review is asked of one person, who sends it back with a sentence, and takes that back', async () => {
  const task = await page.evaluate(async () => {
    const json = async (path, options) => (await fetch(path, options)).json();
    const { user: me, workspaces: [{ id: ws }] } = await json('/api/session');
    const states = await json(`/api/workspaces/${ws}/states`);
    const review = states.find((state) => state.name === 'In Review');
    const [task] = (await json(`/api/workspaces/${ws}/tasks?project_id=${review.project_id}`)).filter((row) => row.state_id !== review.id && !row.parent_id);
    return json(`/api/tasks/${task.id}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ state_id: review.id, reviewer_id: me.id }),
    });
  });
  const now = () => page.evaluate(async (id) => (await (await fetch(`/api/tasks/${id}`)).json()).state_id, task.id);
  await page.goto(`${base}/`, { waitUntil: 'networkidle' });
  await page.locator('#content', { hasText: task.title }).waitFor({ timeout: 5000 });
  await page.goto(`${base}/t/${task.id}`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: LABELS.sendBack }).first().click();
  const send = page.locator('.sheet').getByRole('button', { name: LABELS.sendBack }).last();
  if (!(await send.isDisabled())) throw new Error('it can be sent back without saying what is missing');
  await page.locator('#review-missing').fill('The prices are missing');
  await send.click();
  await page.waitForSelector('.toast');
  await page.waitForTimeout(700);
  if (await now() === task.state_id) throw new Error('it stands where it stood');
  // The sentence stands on the task as a comment, not only in somebody's inbox.
  await page.getByText('The prices are missing').last().waitFor({ timeout: 4000 });
  await page.locator('.toast button').first().click();
  await page.waitForTimeout(900);
  if (await now() !== task.state_id) throw new Error('Undo did not bring it back to the review');
});

await step('somebody is invited into a private project, is offered in it from then on, and is taken out again', async () => {
  const made = await page.evaluate(async () => {
    const json = async (path, body) => (await fetch(path, body
      ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})).json();
    const { workspaces: [{ id: ws }] } = await json('/api/session');
    const project = await json(`/api/workspaces/${ws}/projects`, { name: 'Smoke private', visibility: 'private' });
    const task = await json(`/api/workspaces/${ws}/tasks`, { project_id: project.id, title: 'Only for us' });
    return { ws, project: project.id, task: task.id };
  });
  const inside = () => page.evaluate(async ({ ws, project }) =>
    (await (await fetch(`/api/workspaces/${ws}/project-members?project_id=${project}`)).json()).length, made);
  /** Whom the task can be given to: what stands in the menu before the row that invites. */
  const offered = async () => {
    await page.goto(`${base}/t/${made.task}`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: LABELS.unassigned }).first().click();
    const rows = page.locator('[role=menu]').last().locator('[role=menuitem]');
    await rows.last().filter({ hasText: LABELS.invite }).waitFor({ timeout: 4000 });
    return (await rows.count()) - 1;
  };
  if (await offered() !== 1) throw new Error('somebody who cannot open the project is offered for a task in it');
  // Nobody by that name is there, so the row that invites is what Enter chooses.
  await page.keyboard.type('Grace');
  await page.keyboard.press('Enter');
  const sheet = page.locator('.sheet', { hasText: LABELS.peopleTitle });
  await sheet.getByRole('button', { name: LABELS.invite }).click();
  await page.keyboard.type('Grace');
  await page.keyboard.press('Enter');
  await sheet.getByRole('listitem').filter({ hasText: 'Grace' }).waitFor({ timeout: 4000 });
  await page.waitForTimeout(700);
  if (await inside() !== 2) throw new Error('the invitation did not reach the server');
  if (await offered() !== 2) throw new Error('whoever was invited is not offered');

  await page.goto(`${base}/projects/${made.project}?tab=settings`, { waitUntil: 'networkidle' });
  const list = page.getByRole('list', { name: LABELS.peopleTitle });
  await list.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${shots}/8b-people.png` });
  await list.getByRole('button', { name: LABELS.takeOut }).click();
  await page.locator('.sheet').getByRole('button', { name: LABELS.takeOut }).click();
  await list.getByRole('listitem').filter({ hasText: 'Grace' }).waitFor({ state: 'detached', timeout: 4000 });
  // The last one has a reason beside their name in place of a button.
  if (await list.getByRole('button').count()) throw new Error('the last person in the project can leave it');
  await page.waitForTimeout(700);
  if (await inside() !== 1) throw new Error('taking somebody out did not reach the server');
  await page.evaluate(({ project }) => fetch(`/api/projects/${project}`, { method: 'DELETE' }), made);
});

await step('what somebody is writing stays on the screen when the project goes from under it', async () => {
  const made = await page.evaluate(async () => {
    const json = async (path, body) => (await fetch(path, body
      ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})).json();
    const { workspaces: [{ id: ws }] } = await json('/api/session');
    const project = await json(`/api/workspaces/${ws}/projects`, { name: 'Smoke fair' });
    const task = await json(`/api/workspaces/${ws}/tasks`, { project_id: project.id, title: 'Book the stand' });
    return { project: project.id, task: task.id };
  });
  const away = (path) => page.evaluate((path) => fetch(path, { method: 'DELETE' }), path);

  await page.goto(`${base}/t/${made.task}`, { waitUntil: 'networkidle' });
  await page.locator('.comment-bar textarea').fill('Half a comment');
  await away(`/api/tasks/${made.task}`);
  const kept = page.locator('textarea[readonly]');
  await kept.waitFor({ timeout: 6000 });
  if (await kept.inputValue() !== 'Half a comment') throw new Error(`the task went, and what is left of the comment is "${await kept.inputValue()}"`);

  await page.goto(`${base}/projects/${made.project}`, { waitUntil: 'networkidle' });
  await page.locator('.header').getByRole('button', { name: LABELS.newTask }).click();
  const title = page.locator('.sheet input').first();
  await title.fill('Half a task');
  await away(`/api/projects/${made.project}`);
  const create = page.locator('.sheet').getByRole('button', { name: LABELS.createTask });
  await page.waitForFunction((words) => [...document.querySelectorAll('.sheet button')].some((one) => one.textContent.includes(words) && one.disabled), LABELS.createTask, { timeout: 6000 });
  if (await title.inputValue() !== 'Half a task') throw new Error('the new task went with its project');
  // And it goes where the sheet says from then on.
  await title.fill('Half a task #WEB');
  await create.click();
  await page.waitForTimeout(900);
  const landed = await page.evaluate(async () => {
    const { workspaces: [{ id: ws }] } = await (await fetch('/api/session')).json();
    return (await (await fetch(`/api/workspaces/${ws}/tasks?limit=400`)).json()).filter((task) => task.title === 'Half a task').map((task) => [task.id, task.identifier]);
  });
  if (landed.length !== 1 || !landed[0][1].startsWith('WEB-')) throw new Error(`the task that named another project is ${JSON.stringify(landed)}`);
  await away(`/api/tasks/${landed[0][0]}`);
});

await step('an alert from another system files one task, says so on its card, and is not filed twice', async () => {
  const made = await page.evaluate(async () => {
    const json = async (path, body, method) => {
      const answer = await fetch(path, body ? { method: method ?? 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
      if (!answer.ok) throw new Error(`${answer.status} ${path} ${await answer.text()}`);
      return answer.json();
    };
    const { workspaces: [{ id: ws }] } = await json('/api/session');
    const [project] = await json(`/api/workspaces/${ws}/projects`);
    const hook = await json(`/api/workspaces/${ws}/webhooks`, { name: 'Smoke alerts', direction: 'in', enabled: 1, url: '', events: '' });
    const { url } = await json(`/api/webhooks/${hook.id}/secret`);
    const rule = await json(`/api/workspaces/${ws}/rules`, {
      name: 'Smoke alerts', project_id: project.id,
      definition: { v: 1, when: { on: 'call', hook: hook.id, key: 'which' }, if: [], then: [{ do: 'task', title: 'Alert: {body.what}', body: '' }] },
    });
    const path = new URL(url, location.origin).pathname;
    const first = await json(path, { which: 'disk-1', what: 'the disk is full' });
    const again = await json(path, { which: 'disk-1', what: 'the disk is still full' });
    const tasks = (await json(`/api/workspaces/${ws}/tasks?project_id=${project.id}`)).filter((task) => task.title.startsWith('Alert:'));
    return { hook: hook.id, rule: rule.id, first, again, tasks };
  });
  if (made.tasks.length !== 1) throw new Error(`${made.tasks.length} tasks for one alert that came twice`);
  if (made.tasks[0].title !== 'Alert: the disk is still full') throw new Error(`the repeat left "${made.tasks[0].title}"`);
  await page.goto(`${base}/settings?tab=automation`, { waitUntil: 'networkidle' });
  const list = page.getByRole('button', { name: new RegExp(`^${LABELS.callsList}`) }).last();
  await list.click();
  await page.locator('#content', { hasText: made.tasks[0].identifier }).waitFor({ timeout: 5000 });
  // Away with all three, so a second run finds the same workspace.
  await page.evaluate(async ({ hook, rule, tasks }) => {
    for (const path of [`automations/${rule}`, `webhooks/${hook}`, ...tasks.map((task) => `tasks/${task.id}`)]) await fetch(`/api/${path}`, { method: 'DELETE' });
  }, made);
  console.log('     one alert, twice:', made.tasks[0].identifier);
});
/**
 * A list too long to be drawn in one go, and what must not show of that.
 *
 * Only what is near is in the document, so everything that reads the document
 * can go wrong in a list of its own length and in no other: the way from task
 * to task, the focus on the way back, and the columns of a table, which a
 * browser makes as wide as what it can see.
 */
await step('a long list gives the keyboard back after fifty steps, goes on past the cards it has drawn, and holds its columns', async () => {
  const wide = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale, storageState: await ctx.storageState() });
  const view = await wide.newPage();
  const { project, ids } = await page.evaluate(async () => {
    const json = async (path, body) => {
      const answer = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
      if (!answer.ok) throw new Error(`${answer.status} ${path} ${await answer.text()}`);
      return answer.json();
    };
    const { workspaces: [{ id: ws }] } = await json('/api/session');
    const project = await json(`/api/workspaces/${ws}/projects`, { name: 'Long list', key: 'LONG' });
    const [state] = await json(`/api/workspaces/${ws}/states?project_id=${project.id}`);
    const stamp = `${Date.now().toString(36).padStart(11, '0')}-0000-smoke`;
    const rows = Array.from({ length: 260 }, (_, at) => ({
      id: crypto.randomUUID(), entity: 'task', entityId: crypto.randomUUID(), op: 'upsert', hlc: stamp,
      // Each stretch has a widest title of its own.
      patch: { project_id: project.id, state_id: state.id, title: `Step ${at + 1} ${'and on '.repeat(at % 40 ? 1 : at / 20)}`, sort_order: `V${String(at).padStart(3, '0')}`, due_date: at > 200 ? '2031-12-28' : null },
    }));
    for (const at of [0, 130]) {
      const { rejected } = await json('/api/sync/push', { workspaceId: ws, clientId: 'smoke', mutations: rows.slice(at, at + 130) });
      if (rejected.length) throw new Error(rejected[0].reason);
    }
    return { project: project.id, ids: rows.map((row) => row.entityId) };
  });
  const lay = async (name) => {
    await view.locator('.list-tools').getByRole('button', { name: LABELS.viewMenu, exact: true }).click();
    await view.locator('[role=menu]').getByText(name, { exact: true }).last().click();
    await view.keyboard.press('Escape');
    await view.waitForTimeout(500);
  };
  const next = view.locator('aside.pane').getByTitle(LABELS.nextTask);
  const shown = () => view.url().match(/\/t\/([^/?]+)/)?.[1];
  const focused = () => view.evaluate(() => document.activeElement?.closest('[data-task]')?.dataset.task);
  /** Open one by the keyboard, step on, close: what was open last, and where the focus is. */
  const walk = async (from, steps) => {
    await view.locator(`#content [data-task="${ids[from]}"]`).first().locator('button.title, .title button, [role="button"].title').first().focus();
    await view.keyboard.press('Enter');
    await view.locator('aside.pane').waitFor({ timeout: 5000 });
    for (let at = 0; at < steps; at += 1) {
      await next.press('Enter');
      await view.waitForFunction((title) => document.querySelector('.task-title')?.value.startsWith(title), `Step ${from + at + 2} `, { timeout: 3000 });
      await view.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }));
    }
    const last = shown();
    await view.locator('aside.pane').focus();
    await view.keyboard.press('Escape');
    await view.locator('aside.pane').waitFor({ state: 'detached' });
    await view.waitForTimeout(600);
    return { last, back: await focused() };
  };
  try {
    await view.goto(`${base}/projects/${project}`, { waitUntil: 'networkidle' });
    await closeTour(view);
    await lay(LABELS.list);
    const listed = await walk(5, 50);
    if (listed.last !== ids[55]) throw new Error('fifty steps down the list did not end on the fiftieth');
    if (listed.back !== listed.last) throw new Error('closing it dropped the keyboard on the page');

    await lay(LABELS.board);
    const carded = await walk(58, 3);
    if (carded.last !== ids[61]) throw new Error('stepping on left out the cards that were not drawn');
    if (carded.back !== carded.last) throw new Error('closing it on the board dropped the keyboard on the page');

    await lay(LABELS.tableLayout);
    const tabled = await walk(5, 3);
    if (tabled.last !== ids[8]) throw new Error('three steps down the table did not end on the third');
    if (tabled.back !== tabled.last) throw new Error('closing it on the table dropped the keyboard on the page');
    const columns = () => view.evaluate(() => [...document.querySelectorAll('#content thead th')].map((head) => Math.round(head.getBoundingClientRect().left)).join());
    const first = await columns();
    await view.mouse.move(700, 500);
    for (let at = 0; at < 12; at += 1) {
      await view.mouse.wheel(0, 900);
      await view.waitForTimeout(100);
      if (await columns() !== first) throw new Error(`the columns moved from ${first} to ${await columns()}`);
    }
  } finally {
    await wide.close();
    // Away with it, so a second run finds the same workspace.
    await page.evaluate((id) => fetch(`/api/projects/${id}`, { method: 'DELETE' }), project);
  }
});
// --- new steps to here

await step('guide opens, explains itself, and leaks no keys', async () => {
  await page.goto(`${base}/`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.sidebar');
  await page.keyboard.press('Shift+Slash');            // the `?` shortcut
  await page.waitForSelector('.guide', { timeout: 5000 });
  if (!page.url().endsWith('/guide')) throw new Error(`? went to ${page.url()}`);

  const tabs = await page.locator('.tabs button').count();
  if (tabs !== 4) throw new Error(`expected 4 sections, found ${tabs}`);

  // Walk every section and make sure no raw translation key reached the screen.
  for (let index = 0; index < tabs; index++) {
    await page.locator('.tabs button').nth(index).click();
    await page.waitForTimeout(150);
    const text = await page.locator('.guide').innerText();
    const leak = text.match(/guide\.[\w.]+/);
    if (leak) throw new Error(`untranslated key on screen: ${leak[0]}`);
  }

  // Every step of every animation has to say something.
  await page.locator('.tabs button').nth(2).click();
  await page.waitForSelector('.guide-feature .stage');
  const stages = page.locator('.stage');
  let steps = 0;
  for (let index = 0; index < await stages.count(); index++) {
    const stage = stages.nth(index);
    const dots = await stage.locator('.dots button').count();
    for (let dot = 0; dot < dots; dot++) {
      await stage.locator('.dots button').nth(dot).click();
      const caption = (await stage.locator('.caption').innerText()).trim();
      if (caption.length < 25) throw new Error(`stage ${index} step ${dot} has no narration`);
      steps++;
    }
  }
  console.log('     narrated animation steps:', steps);
  // Asserted and not only counted, because TODO.md quotes this figure and a
  // logged number nobody reads is how it came to say 32 when it was 41.
  if (steps !== GUIDE.steps) {
    throw new Error(`${steps} narrated animation steps, TODO.md says ${GUIDE.steps} — one of the two is wrong`);
  }

  // Every node of the hierarchy has to explain itself.
  await page.locator('.tabs button').nth(1).click();
  await page.waitForSelector('.gx-hierarchy');
  const nodes = page.locator('.gx-node');
  for (let index = 0; index < await nodes.count(); index++) {
    await nodes.nth(index).click();
    const detail = await page.locator('.gx-detail').innerText();
    if (detail.length < 90) throw new Error(`hierarchy node ${index} is not explained`);
  }
  const nodeCount = await nodes.count();
  console.log('     hierarchy nodes explained:', nodeCount);
  if (nodeCount !== GUIDE.nodes) {
    throw new Error(`${nodeCount} hierarchy nodes, TODO.md says ${GUIDE.nodes} — one of the two is wrong`);
  }
});
await page.screenshot({ path: `${shots}/7-guide.png` });

/**
 * The one combination nobody tries: an OS set to dark, the app pinned to light.
 *
 * Native controls — a checkbox, a date picker, an input with no background of
 * its own — follow `color-scheme`, not the app's variables. Declaring
 * `light dark` and leaving it there means a pinned theme never reaches them, so
 * choosing light on a dark machine gave white dialogs full of dark boxes. It
 * was reported from a real screen, not caught here, which is why it is here now.
 */
await step('a pinned theme reaches the controls the browser paints itself', async () => {
  // The session is carried over rather than signed in for again. Sign-in is
  // rate-limited per account, and this walk already runs three times against one
  // instance — two more logins a run was enough to trip it in the third.
  const session = await ctx.storageState();
  for (const [os, pinned] of [['dark', 'light'], ['light', 'dark']]) {
    const themed = await browser.newContext({
      viewport: { width: 1280, height: 900 }, colorScheme: os, locale, storageState: session,
    });
    const view = await themed.newPage();
    try {
      await view.goto(base, { waitUntil: 'domcontentloaded' });
      await view.evaluate(([t, l]) => {
        localStorage.setItem('kolibri.theme', t);
        localStorage.setItem('kolibri.locale', l);
      }, [pinned, locale]);
      await view.goto(`${base}/chat`, { waitUntil: 'networkidle' });
      await view.waitForSelector('.sidebar', { timeout: 15000 });
      await closeTour(view);
      await view.click(`button:has-text("${LABELS.newChannel}")`);
      await view.waitForSelector('.sheet input', { timeout: 5000 });
      await view.waitForTimeout(300);

      const seen = await view.evaluate(() => {
        // Painted rather than parsed: a computed `oklch(1 0 0)` read for its
        // digits is luma 0, and a white sheet would pass as a dark one.
        const pixel = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        const luma = (c) => {
          pixel.clearRect(0, 0, 1, 1); pixel.fillStyle = c; pixel.fillRect(0, 0, 1, 1);
          const [r, g, b] = pixel.getImageData(0, 0, 1, 1).data;
          return Math.round(0.2126*r + 0.7152*g + 0.0722*b);
        };
        const sheet = document.querySelector('.sheet');
        return {
          scheme: getComputedStyle(document.documentElement).colorScheme,
          sheet: luma(getComputedStyle(sheet).backgroundColor),
          field: luma(getComputedStyle(sheet.querySelector('input')).backgroundColor),
        };
      });
      if (seen.scheme !== pinned) throw new Error(`pinned ${pinned} but color-scheme is "${seen.scheme}"`);
      if (Math.abs(seen.sheet - seen.field) > 90) {
        throw new Error(`OS ${os} + pinned ${pinned}: sheet ${seen.sheet}, field ${seen.field} — a dark box in a light dialog`);
      }
      console.log(`     OS ${os} + pinned ${pinned}: color-scheme ${seen.scheme}, sheet ${seen.sheet}, field ${seen.field}`);
    } finally {
      await themed.close();
    }
  }
});

/**
 * A device that already had the database from an older build.
 *
 * IndexedDB only runs `onupgradeneeded` when the version number goes up, and
 * the version used to be a constant a person had to remember to bump. Chat was
 * added and it was not bumped, so every browser that had ever opened the app
 * before was missing three stores — and the way that showed up was not an error
 * dialog but a channel that appeared, vanished a few seconds later, and came
 * back on the next tab switch: the pull could apply its changes to memory and
 * then fail to save them, so the cursor was never written, so the next pull
 * started from zero and the snapshot that came back emptied the tables first.
 *
 * The version is derived from the store list now. This walks the case that
 * cannot happen on a fresh browser, which is exactly why nothing caught it.
 */
await step('a database from an older build gets the stores it is missing', async () => {
  const session = await ctx.storageState();
  const aged = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale, storageState: session });
  const view = await aged.newPage();
  const faults = [];
  view.on('pageerror', (e) => faults.push(e.message));
  view.on('console', (m) => { if (m.type() === 'error') faults.push(m.text()); });
  try {
    // Let the app build the database first — a signed-in context carries
    // cookies, not IndexedDB, so without this there is nothing to age and the
    // step passes while testing an empty database.
    await view.goto(base, { waitUntil: 'networkidle' });
    await view.waitForSelector('.sidebar', { timeout: 15000 });
    await closeTour(view);
    await view.waitForTimeout(1500);
    // Then somewhere on the origin that is not the app: a page holding a
    // connection blocks `deleteDatabase` for ever, and the app opens one on load.
    await view.goto(`${base}/icon.svg`);
    // Each person and workspace has its own mirror database (WEB-02); age every one.
    const rewound = await view.evaluate(async () => {
      const mirrors = (await indexedDB.databases()).map((d) => d.name).filter((n) => n?.startsWith('kolibri:'));
      let version = 0, stores = 0, dropped = 0;
      for (const mirror of mirrors) {
        const read = await new Promise((res) => { const r = indexedDB.open(mirror); r.onsuccess = () => res(r.result); });
        version = read.version;
        // Any three stores would simulate an older build equally well; these are
        // the three the incident was actually about.
        const all = [...read.objectStoreNames];
        const older = all.filter((n) => !['channel', 'message', 'channelRead'].includes(n));
        read.close();
        await new Promise((res) => {
          const gone = indexedDB.deleteDatabase(mirror);
          gone.onsuccess = gone.onerror = gone.onblocked = () => res();
        });
        await new Promise((res) => {
          const open = indexedDB.open(mirror, version);
          open.onupgradeneeded = () => {
            for (const name of older) open.result.createObjectStore(name, { keyPath: name === 'meta' ? 'key' : 'id' });
          };
          open.onsuccess = () => { open.result.close(); res(); };
        });
        stores = older.length;
        dropped = all.length - older.length;
      }
      return { version, stores, dropped, mirrors };
    });

    faults.length = 0;
    await view.goto(base, { waitUntil: 'networkidle' });
    await view.waitForSelector('.sidebar', { timeout: 15000 });
    await closeTour(view);
    await view.goto(`${base}/chat`, { waitUntil: 'networkidle' });
    await view.waitForTimeout(2500);

    // Only the open workspace's mirror is pulled again; it is the one with a cursor.
    const now = await view.evaluate(async (mirrors) => {
      for (const mirror of mirrors) {
        const db = await new Promise((res) => { const r = indexedDB.open(mirror); r.onsuccess = () => res(r.result); });
        const missing = ['channel', 'message', 'channelRead'].filter((n) => !db.objectStoreNames.contains(n));
        // The sync cursor is only written once a pull has saved its rows, so this
        // is the difference between "opened" and "actually usable".
        const cursor = await new Promise((res) => {
          const get = db.transaction('meta', 'readonly').objectStore('meta').get('sync');
          get.onsuccess = () => res(get.result?.value?.cursor ?? 0);
          get.onerror = () => res(0);
        });
        const version = db.version;
        db.close();
        if (cursor) return { missing, cursor, version };
      }
      return { missing: [], cursor: 0, version: 0 };
    }, rewound.mirrors);

    if (rewound.dropped !== 3) throw new Error(`nothing was aged — the database had ${rewound.stores} stores, so this proved nothing`);
    if (now.missing.length) throw new Error(`still missing: ${now.missing.join(', ')}`);
    if (!now.cursor) throw new Error('the sync cursor was never written — a pull applied rows it could not save');
    if (faults.length) throw new Error(`the app complained: ${faults[0]}`);
    console.log(`     aged to ${rewound.stores} stores at version ${rewound.version}, reopened at ${now.version}, cursor ${now.cursor}`);
  } finally {
    await aged.close();
  }
});

/**
 * A feature that is off leaves no trace.
 *
 * CI runs with no model configured, which is the state almost every instance
 * is in, and that state has one job: look like an app that simply does not
 * have this. Not a disabled button, not a tooltip explaining what somebody
 * else would have to configure — nothing on the task at all. The switch in
 * settings is the one place it is mentioned, and it says who has to act.
 */
await step('with no model configured, reviews leave no trace', async () => {
  await page.goto(`${base}/settings?tab=workspace`, { waitUntil: 'networkidle' });
  const row = page.locator('.check-row').filter({ hasText: LABELS.reviewFeature });
  if (!(await row.count())) throw new Error('the workspace settings never mention reviews');
  const box = row.locator('input[type=checkbox]');
  if (!(await box.isDisabled())) throw new Error('a switch that would do nothing is offered anyway');

  // And nothing of it reaches a task.
  await page.goto(`${base}/t/WEB-1`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.sheet', { timeout: 5000 });
  if (await page.locator('.review').count()) throw new Error('a task shows a review panel with no model configured');
  const headings = await page.locator('.sheet strong').allInnerTexts();
  if (headings.some((one) => one.trim() === LABELS.reviewSection)) {
    throw new Error('a task offers a review with no model configured');
  }
  console.log('     settings say who configures it; the task says nothing');
  await closeSheets(page);
});

/**
 * A screen behind a feature switch, walked the way a person walks it.
 *
 * This step exists because two bugs shipped through everything else in this
 * repository, and both were invisible to every check that already ran.
 *
 * The **feature-switched screens were not in any of the browser scripts' lists**
 * — a seeded instance has budgets, KPIs, the timesheet and mail switched off,
 * so `responsive.mjs`, `contrast.mjs` and this walkthrough all stopped at the
 * door. The mailbox editor shipped with its host field squeezed to two pixels
 * by a `<select>` sharing its row, and nothing noticed, because nothing had
 * opened it.
 *
 * And **a field is only fair to test at typing speed**. `fill()` sets a value
 * in one assignment; a person presses one key at a time. Every box here was
 * written straight through to the synced store on each keystroke, so React put
 * the previous value back between the press and the render: typing `587` into
 * the port produced `57`, and 57 is what the server stored. A `fill()` test
 * passed the whole time.
 *
 * So: switch it on, make one, reload — the state where a stale snapshot can
 * overwrite an edit — then type into it like a person and check that what is on
 * screen, and what the server has, is what was typed.
 */
/**
 * One mailbox's row on the settings screen, addressed by the address.
 *
 * `bg-raised` is the card each connected mailbox is drawn in; the filter picks
 * the one that mentions this address, so everything below — the fields, the
 * dropdowns — is scoped to that mailbox rather than to whichever happens to be
 * first on the screen.
 */
const mailboxRow = (on, address) => on.locator('div.bg-raised').filter({ hasText: address }).first();

await step('a feature-switched screen can be opened, filled in and typed into', async () => {
  await page.goto(`${base}/settings?tab=workspace`, { waitUntil: 'networkidle' });
  const row = page.locator('label.check-row', { hasText: LABELS.mailFeature });
  if (!(await row.count())) throw new Error(`no "${LABELS.mailFeature}" switch on the workspace tab`);
  const box = row.locator('input[type=checkbox]');
  if (!(await box.isChecked())) {
    // A plain click, not `check()`: the box is controlled by the workspace row
    // and only flips once the request has come back, which `check()` reads as a
    // failure to change the state.
    await box.click();
    await page.waitForSelector(`.tabs button:has-text("${LABELS.mailboxesTab}")`, { timeout: 15000 });
  }

  /*
   * Start from no mailbox, every run.
   *
   * The first version of this step reused whatever the last run left behind,
   * and the last run left a mailbox on port 587 — so typing 587 into a box that
   * kept snapping back to 587 looked exactly like success. It passed with the
   * bug deliberately put back, which is the only thing worse than not having
   * the step at all.
   */
  const workspace = await page.evaluate(async () => {
    const session = await (await fetch('/api/session')).json();
    const id = session.workspaces[0].id;
    const answer = await (await fetch(`/api/workspaces/${id}/mailboxes`)).json();
    for (const one of answer.mailboxes) {
      if (one.address === 'smoke@example.com') await fetch(`/api/mailboxes/${one.id}`, { method: 'DELETE' });
    }
    return id;
  });

  await page.goto(`${base}/settings?tab=mailboxes`, { waitUntil: 'networkidle' });
  const address = page.locator('input[placeholder="support@example.com"]');
  await address.waitFor({ timeout: 10000 });
  await address.fill('smoke@example.com');
  await page.locator('form button[type=submit]').last().click();
  await page.waitForTimeout(1200);

  // Reloaded on purpose: a mailbox made in this session is not in the credential
  // snapshot the screen fetches on mount, so every edit sticks whether or not
  // the bug is there. Only a row that was already present when the screen
  // loaded can show it.
  await page.reload({ waitUntil: 'networkidle' });
  /*
   * The row is found by its address, not by being first.
   *
   * It used to be `.first()`, which is the same thing exactly as long as this
   * mailbox is the only one — and silently a different thing the moment
   * something else has left one behind. That happened: the browser checks
   * create their own, and this step then typed into theirs and asserted
   * against ours, reporting a bug in the app that was a bug in the selector.
   */
  const mailbox = mailboxRow(page, 'smoke@example.com');
  await mailbox.locator('button.text-left').first().click();
  await page.waitForTimeout(600);

  const port = mailbox.locator('input[type=number]').first();
  const before = await port.inputValue();
  // The assertion below only means something if the box does not already hold
  // what is about to be typed into it.
  if (before === '587') throw new Error('the new mailbox already had port 587 — this step would prove nothing');

  await port.click();
  await page.keyboard.press('Control+a');
  for (const key of '587') {
    await page.keyboard.type(key);
    // A quarter of a second between keys, which is roughly how fast a person
    // types and is the whole point of the pause. The first version of this used
    // 80ms and passed with the bug deliberately put back: React batches
    // keystrokes that close together, so the stale value lands after all three
    // rather than between them. A test faster than a human is the same mistake
    // as one gentler than a human — `fill()` was the other half of it.
    await page.waitForTimeout(250);
  }
  const typed = await port.inputValue();
  if (typed !== '587') throw new Error(`the port box lost keystrokes: shows "${typed}" after typing 587 over ${before}`);

  await page.keyboard.press('Tab');
  await page.waitForTimeout(1200);
  const kept = await port.inputValue();
  if (kept !== '587') throw new Error(`the port reverted to "${kept}" after leaving the field`);

  const stored = await page.evaluate(async (id) => {
    const answer = await (await fetch(`/api/workspaces/${id}/mailboxes`)).json();
    return answer.mailboxes.find((one) => one.address === 'smoke@example.com')?.port;
  }, workspace);
  if (stored !== 587) throw new Error(`the server stored port ${stored}, not 587`);
});

/**
 * Two controls that have to agree, and the rule for when one moves the other.
 *
 * Reported from a live instance: a mailbox on port 993 with the encryption set
 * to STARTTLS, refusing to connect. Neither control was wrong on its own —
 * 993 is what TLS uses and STARTTLS is a thing you can pick — and together
 * they cannot work, because 993 is encrypted from the first byte and a STARTTLS
 * client waits for a greeting it will never be able to read.
 *
 * So the port follows the encryption, *unless somebody chose it*. That
 * exception is the whole of the design and the only part worth a walkthrough:
 * a port that is not a default is the one number on this form nobody could have
 * guessed, and moving it would throw away the only thing the hosting company
 * had to tell them.
 */
await step('the port follows the encryption, unless somebody chose the port', async () => {
  const workspace = await page.evaluate(async () => (await (await fetch('/api/session')).json()).workspaces[0].id);
  const stored = async () => page.evaluate(async (id) => {
    const answer = await (await fetch(`/api/workspaces/${id}/mailboxes`)).json();
    const box = answer.mailboxes.find((one) => one.address === 'smoke@example.com');
    return `${box?.port}/${box?.encryption}`;
  }, workspace);

  // Put it back on a default, which the previous step typed away from. Setup,
  // not the thing under test, so it goes through the API.
  await page.evaluate(async (id) => {
    const answer = await (await fetch(`/api/workspaces/${id}/mailboxes`)).json();
    const box = answer.mailboxes.find((one) => one.address === 'smoke@example.com');
    await fetch(`/api/mailboxes/${box.id}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ port: 993, encryption: 'tls' }),
    });
  }, workspace);

  await page.goto(`${base}/settings?tab=mailboxes`, { waitUntil: 'networkidle' });
  const row = mailboxRow(page, 'smoke@example.com');
  await row.locator('button.text-left').first().click();
  await page.waitForTimeout(600);

  const port = row.locator('input[type=number]').first();
  // Picked by what it contains rather than by its label: the access dropdown is
  // the other `select` in this row, and both labels are translated.
  const encryption = row.locator('select').filter({ has: page.locator('option[value="starttls"]') }).first();

  if ((await port.inputValue()) !== '993') throw new Error(`expected to start on 993, saw ${await port.inputValue()}`);

  await encryption.selectOption('starttls');
  await page.waitForTimeout(900);
  if ((await port.inputValue()) !== '143') throw new Error(`the port stayed on ${await port.inputValue()} when the encryption became STARTTLS`);
  if ((await stored()) !== '143/starttls') throw new Error(`the server has ${await stored()}, not 143/starttls`);

  // And now the half that must not move. 10993 is nobody's default.
  await port.click();
  await page.keyboard.press('Control+a');
  for (const key of '10993') { await page.keyboard.type(key); await page.waitForTimeout(150); }
  await page.keyboard.press('Tab');
  await page.waitForTimeout(900);

  await encryption.selectOption('tls');
  await page.waitForTimeout(900);
  if ((await port.inputValue()) !== '10993') throw new Error(`a chosen port was overwritten with ${await port.inputValue()}`);
  if ((await stored()) !== '10993/tls') throw new Error(`the server has ${await stored()}, not 10993/tls`);
  console.log('     993→143 with the switch, and 10993 left where it was put');
});

/**
 * The roadmap's decisions are the owner's, and the screen has to say so.
 *
 * Three things that all passed the API suite and could still be wrong on the
 * screen: the rule an admin sets from the line under the board, a member who
 * reads it and is offered no button that would only be refused, and the picker
 * that links work to a product offering what is hidden — apart, under its
 * reason — rather than leaving it out. The fixture's hidden topic is the
 * "out of scope" case; nothing here waits ninety days, the API suite does that
 * with its own clock.
 */
await step('the roadmap: a rule an admin sets, a member reads, and the picker offers what is hidden', async () => {
  const workspace = await switchOnProducts(page);
  const rule = (days) => page.evaluate(async ([id, value]) => (await fetch(`/api/workspaces/${id}/roadmap-rule`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hide_available_after_days: value }),
  })).json(), [workspace, days]);
  // From no rule, every run: a rule left by the last run would make the
  // set-up button absent and this step prove nothing.
  await rule(null);
  const seminar = await page.evaluate(async (id) => (await (await fetch(`/api/workspaces/${id}/products`)).json())
    .find((row) => row.name === 'Projektmanagement-Seminar')?.id, workspace);
  if (!seminar) throw new Error('the catalogue fixture has no seminar to age');
  /*
   * The seminar has been available for a hundred days, as the server's own
   * stamp says — written into the instance's database, because nothing a
   * browser can do moves a server-kept date, and waiting ninety days is not a
   * walkthrough. The same file the server reads (`env.ts`): `KOLIBRI_DB`, or
   * `kolibri.sqlite` in `KOLIBRI_DATA_DIR`, or in `data/` beside the repo.
   */
  const dbFile = process.env.KOLIBRI_DB
    ?? join(process.env.KOLIBRI_DATA_DIR ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'data'), 'kolibri.sqlite');
  if (!existsSync(dbFile)) throw new Error(`no database at ${dbFile} — point KOLIBRI_DATA_DIR at the instance this walks`);
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(dbFile);
  db.prepare(`UPDATE products SET stage = 'available', stage_changed_at = ?, roadmap_hidden = NULL, roadmap_hidden_note = NULL,
    roadmap_hidden_at = NULL, roadmap_hidden_auto = 0, roadmap_shown_at = NULL WHERE id = ?`).run(Date.now() - 100 * 86_400_000, seminar);
  db.close();
  try {
    await page.goto(`${base}/roadmap`, { waitUntil: 'networkidle' });
    await closeTour(page);
    const setUp = page.getByRole('button', { name: LABELS.ruleSetUp, exact: true });
    await setUp.waitFor({ timeout: 10000 });
    await setUp.click();
    await page.selectOption('#rm-rule-days', '90');
    await page.locator('.sheet').getByRole('button', { name: LABELS.save, exact: true }).click();
    await page.getByRole('button', { name: LABELS.ruleChange, exact: true }).waitFor({ timeout: 10000 });
    if (!(await page.getByText(LABELS.ruleOn).count())) throw new Error('the line under the roadmap does not say the rule that was just set');
    const stored = await page.evaluate(async (id) => (await (await fetch(`/api/workspaces/${id}/roadmap-rule`)).json()).hide_available_after_days, workspace);
    if (stored !== 90) throw new Error(`the server kept ${stored}, not 90 days`);

    // Setting the rule applied it: the seminar is off the roadmap as done, by the rule.
    const aged = await page.evaluate(async (id) => (await (await fetch(`/api/products/${id}`)).json()), seminar);
    if (aged.roadmap_hidden !== 'done' || aged.roadmap_hidden_auto !== 1) {
      throw new Error(`a product available for a hundred days was not taken off by a ninety-day rule (${aged.roadmap_hidden}, auto ${aged.roadmap_hidden_auto})`);
    }
    await page.getByRole('button', { name: LABELS.showHidden }).click();
    const offRow = page.locator('section', { hasText: LABELS.hiddenTitle }).locator('div.grid', { hasText: 'Projektmanagement-Seminar' }).last();
    await offRow.waitFor({ timeout: 10000 });
    if (!(await offRow.innerText()).includes(LABELS.hiddenAuto)) throw new Error('the hidden list does not say the rule took the seminar off');
    await page.goto(`${base}/products/${seminar}?tab=roadmap`, { waitUntil: 'networkidle' });
    await closeTour(page);
    await page.getByText(LABELS.historyAutomatic, { exact: true }).first().waitFor({ timeout: 10000 });
    // Its owner is told, as when a person does it — whoever switched the rule on.
    const told = await page.evaluate(async ([id, product]) => ((await (await fetch(`/api/sync/pull?workspace=${id}&since=0`)).json())
      .changes?.notification ?? []).filter((row) => row.product_id === product).length, [workspace, seminar]);
    if (!told) throw new Error('the seminar’s owner was not told the rule took it off');

    // The picker on a milestone offers the hidden topic apart, under its reason.
    const milestone = await page.evaluate(async (id) => {
      const rows = await (await fetch(`/api/workspaces/${id}/modules`)).json();
      return (Array.isArray(rows) ? rows : []).find((row) => !row.deleted_at)?.id;
    }, workspace);
    if (!milestone) throw new Error('no milestone to open the picker from');
    await page.goto(`${base}/modules/${milestone}`, { waitUntil: 'networkidle' });
    await closeTour(page);
    await page.getByRole('button', { name: LABELS.addToProduct }).first().click();
    const apart = page.locator('.sheet section', { hasText: LABELS.hiddenTitle });
    await apart.waitFor({ timeout: 10000 });
    const offered = (await apart.innerText()).replace(/\s+/g, ' ');
    if (!offered.includes('Faxanbindung') || !offered.includes(LABELS.outOfScope)) {
      throw new Error(`the picker's hidden group reads "${offered}", not the hidden topic under its reason`);
    }
    await page.keyboard.press('Escape');

    // A member reads the rule, and is offered nothing that would be refused.
    const second = await browser.newContext({ viewport: { width: 1100, height: 800 }, locale });
    const member = await second.newPage();
    try {
      await member.goto(base, { waitUntil: 'domcontentloaded' });
      await member.evaluate((value) => localStorage.setItem('kolibri.locale', value), locale);
      await member.goto(base, { waitUntil: 'networkidle' });
      await member.fill('#email', 'alan@kolibri.dev');
      await member.fill('#password', 'kolibri-demo');
      await member.click('button[type=submit]');
      await member.waitForSelector('.sidebar', { timeout: 15000 });
      await closeTour(member);
      await member.goto(`${base}/roadmap`, { waitUntil: 'networkidle' });
      await closeTour(member);
      await member.getByText(LABELS.ruleOn).first().waitFor({ timeout: 10000 });
      for (const name of [LABELS.ruleSetUp, LABELS.ruleChange]) {
        if (await member.getByRole('button', { name, exact: true }).count()) throw new Error(`a member is offered "${name}"`);
      }
      await member.getByRole('button', { name: LABELS.showHidden }).click();
      await member.locator('section', { hasText: LABELS.hiddenTitle }).waitFor({ timeout: 10000 });
      if (await member.getByRole('button', { name: LABELS.unhide }).count()) throw new Error('a member is offered to put back what they may not');
      const fax = await member.evaluate(async (id) => (await (await fetch(`/api/workspaces/${id}/products`)).json())
        .find((row) => row.name === 'Faxanbindung')?.id, workspace);
      const refused = await member.evaluate(async (id) => (await fetch(`/api/products/${id}`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ roadmap_hidden: null }),
      })).status, fax);
      if (refused !== 403) throw new Error(`a member putting a product back got ${refused}, not 403`);
    } finally {
      await second.close();
    }
  } finally {
    await rule(null);
    // Back on the roadmap, so a walk after this one starts where this one did.
    await page.evaluate(async (id) => fetch(`/api/products/${id}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ roadmap_hidden: null }),
    }), seminar);
  }
});

/**
 * Ways of looking at the roadmap: the table, the overview, a filter, and a
 * view saved by name. The arithmetic behind each is in the API suite; this is
 * the half that only a browser can say — that the controls are there, named,
 * and change what is drawn.
 */
await step('the roadmap: a table, an overview, a filter and a saved view', async () => {
  const workspace = await switchOnProducts(page);
  await page.goto(`${base}/roadmap`, { waitUntil: 'networkidle' });
  await closeTour(page);
  const layouts = page.getByRole('group', { name: /./ }).filter({ has: page.getByRole('button', { name: LABELS.layoutTable, exact: true }) });
  await layouts.getByRole('button', { name: LABELS.layoutTable, exact: true }).click();
  const rows = await page.locator('main table tbody tr').count();
  if (rows < 2) throw new Error(`the table shows ${rows} products`);
  await layouts.getByRole('button', { name: LABELS.layoutOverview, exact: true }).click();
  await page.locator('main section h3').first().waitFor({ timeout: 10000 });
  const tiles = await page.locator('main section h3').count();
  if (tiles < 5) throw new Error(`the overview draws ${tiles} tiles`);
  await layouts.getByRole('button', { name: LABELS.layoutCards, exact: true }).click();

  await page.getByRole('button', { name: LABELS.filters }).click();
  await page.locator('.sheet').getByRole('checkbox', { name: LABELS.topic, exact: true }).check();
  await page.locator('.sheet').getByRole('button', { name: LABELS.done, exact: true }).click();
  // Some of the roadmap and not all of it, and every card left a topic. It
  // asked for exactly one once, and broke the day the fixture gained a second
  // topic — the count is the fixture's business, the filter is this step's.
  const shownLine = page.getByText(LABELS.shownOf);
  await shownLine.waitFor({ timeout: 10000 });
  const [, shown, total] = (await shownLine.innerText()).trim().match(LABELS.shownOf).map(Number);
  if (!(shown >= 1 && shown < total)) throw new Error(`the topic filter shows ${shown} of ${total}`);
  const cards = page.locator('main article');
  if ((await cards.count()) !== shown) throw new Error(`the line says ${shown} shown, the screen draws ${await cards.count()} cards`);
  for (const card of await cards.all()) {
    if (!(await card.getByText(LABELS.topic, { exact: true }).count())) throw new Error('a card that is not a topic got through the topic filter');
  }

  await page.getByRole('button', { name: LABELS.views }).click();
  await page.getByRole('menuitem', { name: LABELS.viewSaveNew }).click();
  await page.fill('#rm-view-name', 'Smoke: topics');
  await page.locator('.sheet').getByRole('button', { name: LABELS.save, exact: true }).click();
  await page.getByRole('button', { name: /Smoke: topics/ }).waitFor({ timeout: 10000 });
  // Asked until it is there: the row is written on the device first and goes
  // up with the next push, so the server may not have it the moment the
  // button says the view is open.
  let saved;
  for (let tries = 0; tries < 20 && !saved; tries += 1) {
    saved = await page.evaluate(async (id) => (await (await fetch(`/api/workspaces/${id}/roadmap-views`)).json())
      .find((row) => row.name === 'Smoke: topics' && !row.deleted_at), workspace);
    if (!saved) await page.waitForTimeout(500);
  }
  if (!saved) throw new Error('the saved view never reached the server');
  const config = typeof saved?.config === 'string' ? JSON.parse(saved.config) : saved?.config;
  if (!config || JSON.stringify(config.filters?.kinds) !== '["topic"]') throw new Error(`the saved view kept ${JSON.stringify(config?.filters)}`);
  if (!new URL(page.url()).searchParams.get('view')) throw new Error('the address does not name the open view, so it cannot be handed on');

  // Left, and removed, so the next walk starts from the standard view.
  await page.getByRole('button', { name: /Smoke: topics/ }).click();
  await page.getByRole('menuitem', { name: LABELS.viewLeave }).click();
  await page.evaluate(async (id) => fetch(`/api/roadmap-views/${id}`, { method: 'DELETE' }), saved.id);
});

/**
 * The dashboard: a tile from each area, chosen and ordered by the person, and
 * kept with them rather than with the device. The question only a browser can
 * answer is whether choosing changes what is drawn and survives a reload; what
 * each tile counts is the area's own and tested there.
 */
await step('the dashboard: standard tiles, one taken away, one set up, the choice kept, and the standard drafted and published', async () => {
  const workspace = await page.evaluate(async () => (await (await fetch('/api/session')).json()).workspaces[0].id);
  await page.goto(`${base}/dashboard`, { waitUntil: 'networkidle' });
  await closeTour(page);
  const tile = (name) => page.locator('main section', { has: page.getByRole('heading', { name, exact: true }) });
  await tile(LABELS.tileMine).waitFor({ timeout: 10000 });
  if (!(await tile(LABELS.tileOverdue).count())) throw new Error('the standard dashboard has no overdue tile');

  await page.getByRole('button', { name: LABELS.chooseTiles }).first().click();
  await page.locator('.sheet').getByRole('checkbox', { name: new RegExp(`^${LABELS.tileOverdue}`) }).uncheck();
  await page.locator('.sheet').getByRole('button', { name: LABELS.done, exact: true }).click();
  await page.waitForTimeout(400);
  if (await tile(LABELS.tileOverdue).count()) throw new Error('the tile taken away is still drawn');

  // Kept with the person: on the server, and back after a reload.
  let stored;
  for (let tries = 0; tries < 20; tries += 1) {
    stored = await page.evaluate(async (id) => (await (await fetch(`/api/workspaces/${id}/dashboards`)).json())[0]?.tiles, workspace);
    if (Array.isArray(stored) && !stored.includes('tasks.overdue')) break;
    await page.waitForTimeout(500);
  }
  if (!Array.isArray(stored) || stored.includes('tasks.overdue') || !stored.includes('tasks.mine')) {
    throw new Error(`the server kept ${JSON.stringify(stored)}`);
  }
  await page.reload({ waitUntil: 'networkidle' });
  await tile(LABELS.tileMine).waitFor({ timeout: 10000 });
  if (await tile(LABELS.tileOverdue).count()) throw new Error('the choice did not survive a reload');

  // One tile set up on its own — across the full width — kept with the rest.
  await page.getByRole('button', { name: `${LABELS.tileSetUp}${LABELS.tileMine}`, exact: true }).click();
  await page.locator('.sheet').getByRole('checkbox', { name: LABELS.tileWide }).check();
  await page.locator('.sheet').getByRole('button', { name: LABELS.done, exact: true }).click();
  let options;
  for (let tries = 0; tries < 20; tries += 1) {
    options = await page.evaluate(async (id) => (await (await fetch(`/api/workspaces/${id}/dashboards`)).json())[0]?.options, workspace);
    if (options?.['tasks.mine']?.wide === true) break;
    await page.waitForTimeout(500);
  }
  if (options?.['tasks.mine']?.wide !== true) throw new Error(`the tile's setting was kept as ${JSON.stringify(options)}`);

  // Back to the standard tiles, so a walk after this one starts where this did.
  // That gives the person's own row up rather than copying the standard into
  // it: a copy would stop following the next standard an admin saves.
  await page.getByRole('button', { name: LABELS.chooseTiles }).first().click();
  await page.locator('.sheet').getByRole('button', { name: LABELS.tilesReset }).click();
  await page.locator('.sheet').getByRole('button', { name: LABELS.done, exact: true }).click();
  await tile(LABELS.tileOverdue).waitFor({ timeout: 10000 });
  let left;
  for (let tries = 0; tries < 20; tries += 1) {
    left = await page.evaluate(async (id) => (await (await fetch(`/api/workspaces/${id}/dashboards`)).json()).length, workspace);
    if (left === 0) break;
    await page.waitForTimeout(500);
  }
  if (left !== 0) throw new Error(`going back to the standard left ${left} dashboard row(s) standing`);

  // Whoever runs the workspace edits the standard itself: what is chosen there
  // is a draft nobody sees, until it is published — then it reaches the
  // workspace and not their own dashboard, and can be taken away.
  const standing = () => page.evaluate(async (id) => (await (await fetch(`/api/workspaces/${id}/dashboard-default`)).json()).tiles, workspace);
  await page.getByRole('button', { name: LABELS.chooseTiles }).first().click();
  await page.locator('.sheet').getByRole('button', { name: LABELS.editStandard }).click();
  await page.getByRole('button', { name: LABELS.chooseTiles }).first().click();
  await page.locator('.sheet').getByRole('checkbox', { name: new RegExp(`^${LABELS.tileOverdue}`) }).uncheck();
  await page.locator('.sheet').getByRole('button', { name: LABELS.done, exact: true }).click();
  await page.waitForTimeout(1500);
  if ((await standing()) !== null) throw new Error('a draft of the standard reached the workspace before it was published');
  await page.getByRole('status').getByRole('button', { name: LABELS.publishStandard }).click();
  let decided;
  for (let tries = 0; tries < 20; tries += 1) {
    decided = await standing();
    if (Array.isArray(decided) && !decided.includes('tasks.overdue')) break;
    await page.waitForTimeout(500);
  }
  if (!Array.isArray(decided) || decided.includes('tasks.overdue') || !decided.includes('tasks.mine')) {
    throw new Error(`the standard was kept as ${JSON.stringify(decided)}`);
  }
  const own = await page.evaluate(async (id) => (await (await fetch(`/api/workspaces/${id}/dashboards`)).json()).length, workspace);
  if (own !== 0) throw new Error('editing the standard made the editor a dashboard of their own');
  await page.getByRole('button', { name: LABELS.chooseTiles }).first().click();
  await page.locator('.sheet').getByRole('button', { name: LABELS.removeForAll }).click();
  await page.locator('.sheet').getByRole('button', { name: LABELS.done, exact: true }).click();
  for (let tries = 0; tries < 20 && (decided = await standing()) !== null; tries += 1) await page.waitForTimeout(500);
  if (decided !== null) throw new Error(`taking the standard away left ${JSON.stringify(decided)}`);
  await tile(LABELS.tileOverdue).waitFor({ timeout: 10000 });
});

/**
 * Each tile against its MCP call, line for line.
 *
 * `get_dashboard` says, for each tile, the call that reads it here: a tool,
 * arguments and how many lines of the answer the tile shows. That is a claim
 * about two programs agreeing — the tile drawn on the device from its mirror,
 * the tool answered on the server from the database — and only a browser
 * holds both. So the tile's lines are read off the screen and the call is made
 * with a token, and every line has to name the same thing in the same place.
 */
await step('every dashboard tile shows the lines its MCP call answers, in its order', async () => {
  const workspace = await page.evaluate(async () => (await (await fetch('/api/session')).json()).workspaces[0].id);
  // Every area on and something in each, so no tile is compared while empty:
  // an overspent budget beside a healthy one, a KPI with a reading, an
  // incident, two decisions closing at different times, and a meeting this
  // person called without putting themselves on the list.
  const token = await page.evaluate(async (id) => {
    await fetch(`/api/workspaces/${id}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ features: { budget: true, kpi: true, incidents: true, decisions: true, meetings: true } }),
    });
    const made = await (await fetch('/api/tokens', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'smoke-dashboard', workspaceId: id }),
    })).json();
    return made.token;
  }, workspace);
  const tool = (name, args) => page.evaluate(async ([bearer, toolName, toolArgs]) => {
    const response = await (await fetch('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'tools/call', params: { name: toolName, arguments: toolArgs } }),
    })).json();
    if (response.error || response.result?.isError) throw new Error(`${toolName}: ${response.error?.message ?? response.result.content?.[0]?.text}`);
    return response.result.structuredContent;
  }, [token, name, args]);
  const year = new Date().getUTCFullYear();
  await tool('create_budget', { name: 'Smoke budget, healthy', approved: '100000', period_start: `${year}-01-01`, period_end: `${year}-12-31` });
  await tool('create_budget', { name: 'Smoke budget, over', approved: '100', period_start: `${year}-01-01`, period_end: `${year}-12-31` });
  await tool('record_spend', { budget: 'Smoke budget, over', description: 'All of it at once', amount: '5000' });
  await tool('create_kpi', { name: 'Smoke uptime', unit: 'percent', decimals: 1 });
  await tool('record_measurement', { kpi: 'Smoke uptime', value: '99.5' });
  await tool('create_incident', { summary: 'Smoke: sign-in is slow' });
  await tool('create_decision', { question: 'Smoke: which day for the offsite?', options: ['Monday', 'Friday'], closes_at: Date.now() + 2 * 86_400_000 });
  await tool('create_decision', { question: 'Smoke: open-ended question?', options: ['Yes', 'No'] });
  await tool('create_meeting', { title: 'Smoke: called, not attending', starts_at: new Date(Date.now() + 3 * 3_600_000).toISOString() });

  // What names each row, per tool: the line a tile links.
  const names = {
    my_work: (answer) => (answer.tasks ?? answer.overdue ?? []).map((row) => row.title),
    product_roadmap: (answer) => answer.products.map((row) => row.name),
    list_budgets: (answer) => answer.budgets.map((row) => row.name),
    list_kpis: (answer) => answer.kpis.map((row) => row.name),
    list_incidents: (answer) => answer.incidents.map((row) => row.summary),
    list_decisions: (answer) => answer.decisions.map((row) => row.question),
    list_meetings: (answer) => answer.meetings.map((row) => row.title),
  };
  const compare = async () => {
    const { tiles } = await tool('get_dashboard', {});
    const drawn = await page.evaluate(() => [...document.querySelectorAll('main section')]
      .map((section) => [...section.querySelectorAll('ul > li')].map((li) => li.textContent ?? '')));
    const problems = [];
    let lines = 0;
    if (drawn.length !== tiles.length) problems.push(`the screen draws ${drawn.length} tiles, get_dashboard names ${tiles.length}`);
    for (const [index, tile] of tiles.entries()) {
      const read = names[tile.call.tool];
      if (!read) { problems.push(`${tile.id}: no reading for ${tile.call.tool}`); continue; }
      const expected = read(await tool(tile.call.tool, tile.call.arguments)).slice(0, tile.call.first);
      const shown = drawn[index] ?? [];
      lines += expected.length;
      if (shown.length !== expected.length) problems.push(`${tile.id}: the tile shows ${shown.length} lines, the call answers ${expected.length}`);
      expected.forEach((name, at) => {
        if (!(shown[at] ?? '').includes(name)) problems.push(`${tile.id}, line ${at + 1}: the call says "${name}", the tile "${(shown[at] ?? '').slice(0, 60)}"`);
      });
    }
    return { tiles: tiles.map((tile) => tile.id), lines, problems };
  };
  // The device learns of the new rows on its next pull: give it a few.
  let result;
  for (let tries = 0; tries < 8; tries += 1) {
    await page.goto(`${base}/dashboard`, { waitUntil: 'networkidle' });
    await closeTour(page);
    await page.waitForTimeout(1500);
    result = await compare();
    if (!result.problems.length) break;
  }
  await page.evaluate(async () => {
    const list = await (await fetch('/api/tokens')).json();
    const made = (Array.isArray(list) ? list : list.tokens ?? []).find((row) => row.name === 'smoke-dashboard');
    if (made) await fetch(`/api/tokens/${made.id}`, { method: 'DELETE' });
  }).catch(() => undefined);
  if (result.problems.length) throw new Error(`tile and call disagree:\n  ${result.problems.join('\n  ')}`);
  if (result.tiles.length < 9) throw new Error(`only ${result.tiles.length} tiles were compared: ${result.tiles.join(', ')}`);
  console.log(`     ${result.tiles.length} tiles, ${result.lines} lines, each the same as its MCP call`);
});

await step('interface is in the chosen language', async () => {
  await page.goto(`${base}/`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.sidebar');
  const lang = await page.evaluate(() => document.documentElement.lang);
  if (lang !== locale) throw new Error(`<html lang> is "${lang}", expected "${locale}"`);
  await page.locator('.rail nav a', { hasText: LABELS.libraryArea }).click();
  await page.locator('.panel a[href="/guide"]').waitFor({ timeout: 5000 });
  const nav = await page.locator('.sidebar').innerText();
  for (const label of [LABELS.projectsArea, LABELS.pages, LABELS.guide]) {
    if (!nav.includes(label)) throw new Error(`the navigation does not mention "${label}"`);
  }
});

console.log(`\nlocale: ${locale}  ·  screenshots: ${shots}`);
// Reported, not fatal: an unauthenticated probe on load answers 401, and the
// offline step disconnects the network on purpose. Both are console errors and
// neither is a fault.
console.log('console errors:', errors.length);
errors.slice(0, 8).forEach((e) => console.log('  -', e));
await browser.close();

if (failures.length) {
  console.log(`\n${failures.length} step(s) failed in ${locale}:`);
  failures.forEach((f) => console.log('  -', f));
  process.exit(1);
}
