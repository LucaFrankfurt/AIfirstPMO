/**
 * The module map, and the rules that keep it one.
 *
 * `docs/modules.md` says Kolibri is a kernel, a ring of capabilities around it
 * and a ring of adapters around those. That is a claim about every file in the
 * repository, and a claim that size is exactly the kind of thing that is true
 * on the day it is written and quietly false a month later — the same failure
 * mode `figures.mjs` exists for, one floor up: there the number was wrong, here
 * it would be the shape.
 *
 * So the map is data rather than prose, and seven rules are checked against it:
 *
 *   1. **Every source file belongs to exactly one module.** Since step 10 the
 *      path is the claim, so belonging to two is impossible and belonging to
 *      none fails the build — which forces the question "which capability is
 *      this?" while somebody still knows the answer, rather than two years
 *      later from the outside.
 *   2. **Packages point one way.** `shared` imports neither of the others;
 *      `web` never imports `server`; `server` never imports `web`.
 *   3. **Layers point one way.** A module's `routes/` is its top: only the
 *      shell, which composes everything, may import one.
 *   4. **No import knots.** No file may be reachable from a file it imports.
 *   5. **The rings point one way.** A capability may lean on the kernel, an
 *      adapter on both, and nothing leans outward.
 *   6. **Module dependencies are acyclic.** Rule 4 one floor up, in every ring,
 *      and not implied by it.
 *   7. **Every port is filled, from further out.** What a module asks the ring
 *      outside it for has to arrive, and from outside.
 *
 * Rules 3, 4 and 5 carry an allowlist rather than a threshold, because a count
 * is a budget somebody will spend. A named exception has to be deleted from a
 * file by the person who fixes it, and cannot be paid for by fixing a different
 * one. All three are empty as of this writing, which is worth more than short:
 * a new violation has no precedent to point at.
 *
 *   node scripts/modules.mjs             # check (exit 1 on a violation)
 *   node scripts/modules.mjs --report    # the inventory, as tables on the terminal
 *   node scripts/modules.mjs --fix       # rewrite the tables in docs/modules.md
 *   node scripts/modules.mjs --json      # the same rows, for anything that draws them
 *   node scripts/modules.mjs --graph     # the graph as numbers, for figures.mjs
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const PACKAGES = join(ROOT, 'packages');

/* --------------------------------------------------------------- the map */

/**
 * Which module owns which files — read off the directory, not written down.
 *
 * It used to be a list here, and a list is a second source of truth: a file
 * could be moved without moving what claimed it, and the only thing keeping
 * the two together was somebody remembering. Since step 10 the path *is* the
 * claim — `packages/<pkg>/src/<ring>/<module>/…` — so a file cannot belong to
 * two modules, cannot belong to none without failing the build, and cannot
 * drift from what this says about it.
 *
 * - `kernel`     — always present. Nothing works without it, nothing switches
 *                  it off, and every capability is allowed to depend on it.
 * - `capability` — a thing the product does, and whatever leans on it. Some
 *                  carry a workspace switch already (`flag`); the rest could.
 *                  They are a sparse partial order rather than a set of peers —
 *                  the generated table in the document says which way round.
 * - `adapter`    — an edge facing something outside the process: a protocol, a
 *                  provider, a file format. Replaceable by definition.
 * - `shell`      — composition: the entry points that wire the other three
 *                  together and own no domain of their own.
 */
const RING_OF_DIR = { kernel: 'kernel', modules: 'capability', adapters: 'adapter' };

/**
 * What a module is for, and the workspace switch it answers to.
 *
 * The two things a directory cannot say. Everything else about a module — which
 * files, how many lines, which package it spans — comes from the tree.
 *
 * Keyed by name, or by `ring/name` where one noun sits on both sides of a ring
 * boundary and the two halves are not the same thing. `mail` and `share` both
 * do: the kernel knows what an address and a relay URL look like, the adapter
 * knows how to talk to one; the adapter serves a shared board to a stranger,
 * the capability is the screen that makes the link. A single sentence for each
 * pair would have to be vague enough to cover both, which is the description
 * going quietly wrong rather than loudly.
 */
const ABOUT = {
  'i18n': ['Catalogues, plurals, and the locale a person reads in.'],
  'design-system': ['The shell, the palette, and the parts every screen is built from.'],
  'dashboard': ['A screen of tiles each person chooses and orders; the areas offer the tiles through its port.'],
  'registry': ['The 74 entities: fields, merge rules, visibility, and what the client mirrors.'],
  'write-path': ['One way in for every write: defaults, invariants, guards, effects, tombstones.'],
  'identity': ['Accounts, sessions, two-factor, workspaces, members and invites.'],
  'platform': ['Configuration, the database handle, the router, ids, the bus.'],
  'sync': ['The cursor, the outbox, the mirror, and what happens with no network.'],
  'search': ['One index over everything, and the query language in front of it.'],
  'files': ['Uploads, thumbnails, and where the bytes actually live.'],
  'work': ['Projects, tasks, states, labels, relations, custom fields, saved views.'],
  'planning': ['Cycles, modules, baselines, the timeline, the portfolio, the planner, templates.'],
  'pages': ['Documents with a CRDT under them, their tree, what a comment anchors to, and what is untidy about the lot.'],
  'secrets': ['Credentials the team keeps: sealed on the way in, one route out, every reading logged.', 'secrets'],
  'budgets': ['Plan, spend, variance and who is allowed to see money.', 'budget'],
  'products': ['What is sold: prices, packages, campaigns, break-even, simulations and what a customer is worth.', 'products'],
  'operations': ['Backups, restore, maintenance, provisioning and the instance screens.'],
  'chat': ['Channels, messages, presence, reactions and unread.'],
  'kpis': ['Measures, targets, cadence and the direction that counts as good.', 'kpi'],
  'decisions': ['A question with options on it: who may vote, until when, and whether it is secret.', 'decisions'],
  'meetings': ['An agenda everybody adds to, notes written together, and the tasks and minutes that come out of it.', 'meetings'],
  'incidents': ['What stopped working: a number, a priority, the applications hit, who runs it, the timeline, what it cost and the review after.', 'incidents'],
  'testing': ['Plain-language test briefs, structured QA/UAT rounds, and linked PR/CI/preview badges.', 'testing'],
  'infrastructure': ['Components, vendors, environments, lifecycles and moves.', 'infrastructure'],
  'guide': ['The tour, the diagrams and the help screens.'],
  'time': ['Timesheets, rates, utilisation and what an hour costs.', 'time'],
  'automation': ['Rules that fire on a write, and the schedule behind them.'],
  'ai-review': ['Asking a model to read a task back, or to draw a board on a canvas. Manual, off by default.', 'ai'],
  'trash': ['Tombstones, restore and the purge.'],
  'intake': ['A form that becomes a task, and the queue in front of it.'],
  'support': ['Chat widgets on other sites, the conversations they open, and the inbox the team answers them from.', 'support'],
  'widget': ['The widget\'s side of the wall: the loader, the iframe, the signed token, the session, the stream and the email a reply waits behind.'],
  'notifications': ['What is worth telling somebody about, once.'],
  'mcp': ['The tool surface an assistant talks to: 81 tools and 5 prompts.'],
  'transfer': ['Import and export, per project and per workspace.'],
  'webhooks': ['Signed outgoing calls with a delivery log, and incoming ones that name a task.'],
  'kernel/mail': ['What an address is, and how a URL spells a relay or a mailbox. No sockets.'],
  'adapter/mail': ['Batching, the queue, SMTP by hand, and knowing an address from a bounce.'],
  'capability/mail': ['Connected inboxes: who may read one, one search across all of them, the numbers, and the credential.', 'mail'],
  'imap': ['Reading a mailbox by hand: the grammar, the conversation, and MIME.'],
  'oauth': ['Single sign-on in, an authorisation server out, and a token for somebody else\'s mailbox.'],
  'telegram': ['The bot: long-polled updates, single-use link codes, delivery.'],
  'adapter/share': ['A read-only link to one page or board, rendered for whoever holds it.'],
  'capability/share': ['Making, listing and revoking those links, from the screen the thing is on.'],
  'push': ['Web push, sent with no payload.'],
  'relay': ['The publisher\'s push relay, run on its own: a phone\'s token in, a fixed sentence to Apple or Google out.'],
  'native': ['The packaged app\'s own edges: an uploaded file handed to the phone\'s share sheet.'],
  'ai': ['Three providers behind one call.'],
  'calendar': ['An iCal feed of what is due.'],
  's3': ['Object storage, signed by hand.'],
  // packages/feedback — the in-app feedback package, published to npm on its own.
  'feedback': ['A report as a tracker sees it: the shape, the target contract, the ticket body and the delivery rules.'],
  'kolibri': ['Kolibri as a feedback target: two calls, the settings that name it, and the preflight.'],
  'capture': ['The browser side of a report: the screenshot, what the browser says about itself, and the post.'],
  'react': ['The reporter for React: who is open, what was captured, with no markup of its own.'],
  'shell': ['Composition only: the entry points that wire the rest together.'],
};

/** `packages/server/src/kernel/identity/auth.ts` -> `{ ring, name }`. */
function placeOf(file) {
  const m = file.match(/^([a-z]+)\/src\/(kernel|modules|adapters)\/([^/]+)\//);
  return m ? { ring: RING_OF_DIR[m[2]], name: m[3] } : { ring: 'shell', name: 'shell' };
}

/* ---------------------------------------------------------------- the rules */

/**
 * Layering violations, each one named.
 *
 * A `routes/` file is the top of its module: it composes what the module does,
 * and only the shell — which composes everything — may reach into one. Anything
 * else importing a route has made that route impossible to replace.
 *
 * The rule used to read `server/src/lib` may not import `server/src/routes`,
 * which was the same idea expressed in the only two directories that then
 * existed. Since step 10 every module keeps its own `routes/`, so the rule is
 * about the directory rather than the path, and it covers the client for the
 * first time — where it immediately found one.
 *
 * There were four when the rule started covering the client, and none of them
 * were new — only the rule was. All four came apart the way the ones before
 * them did, by moving the shared thing down rather than rearranging its
 * callers: `useUnreadMessages` out of the chat screen into `chat/unread.ts`,
 * where the sidebar and *My work* are equal callers; `resourceUrl` out of the
 * OAuth route into `oauth/resource.ts`, where the OAuth metadata and the MCP
 * route are; and `automation.tsx`, which turned out not to be a route at all —
 * nothing navigates to it, it exports a settings panel, and it now sits at
 * `automation/settings.tsx` where that is what it says.
 *
 * An empty list is worth more than a short one: with nothing grandfathered, the
 * next import into a `routes/` file fails the build with no precedent to cite.
 */
const KNOWN_LAYERING = [];

/**
 * Knots of files that import each other, each one named. There are none.
 *
 * Reported as the whole knot rather than as one lap around it, because a cycle
 * printed as a path depends on which file the search happened to enter from,
 * and an exception list that reshuffles when an unrelated file is renamed is an
 * exception list nobody can trust.
 *
 * All three that used to be here came apart the same way, and none of them by
 * rearranging the callers: the shared thing moved to where everyone could reach
 * it. A money widget and a table into `components/ui/`, `useSeesMoney` into
 * `session.tsx`, a view's shape into `task-parts.tsx` — and the last one, the
 * write path calling the rules engine, by `repo` offering `onWrite` and
 * `automation` registering for it. That one is worth remembering as the shape
 * it is *not*: publishing on `lib/bus.ts` would have made the call
 * asynchronous and moved a rule's writes outside the transaction. Inverting an
 * import is not the same as deferring a call.
 *
 * Empty, like `KNOWN_LAYERING`, and for the same reason: there is nothing left
 * to cite as precedent.
 */
const KNOWN_KNOTS = [];

/**
 * A ring reaching outward, each one named. Five, and two arguments.
 *
 * **Configuration.** `env.ts` and `settings.ts` are where configuration is
 * parsed and checked — one place, which is what makes `check:compose` able to
 * prove every documented variable is reachable. Checking `KOLIBRI_SMTP_URL`
 * means knowing what an SMTP URL looks like, and checking `KOLIBRI_MAIL_FROM`
 * means knowing what an email address looks like; both live with mail, because
 * that is where every other reader would look for them. Inverting it would mean
 * a second copy of the parser in the kernel, or configuration parsed lazily by
 * whoever needs it — and the second gives up the property that makes the config
 * check possible.
 *
 * **The share dialog.** `share` is an adapter on the server, where it renders a
 * read-only document for somebody with a link, and a small piece of product UI
 * on the client, where it makes the link and turns it off. Two screens embed
 * the second. Splitting the module in two so the rings agree would put the same
 * name in two rings and make the map harder to read than the edge it removed.
 */
const KNOWN_OUTWARD = [];

/* -------------------------------------------------------------- the reading */

const sources = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== 'node_modules' && name !== 'dist' && name !== 'test') walk(full);
    } else if (/\.tsx?$/.test(name) && !name.endsWith('.d.ts')) {
      sources.push(relative(PACKAGES, full));
    }
  }
})(PACKAGES);
sources.sort();

const lines = (file) => readFileSync(join(PACKAGES, file), 'utf8').split('\n').length;

/** Every module the tree actually contains, with what `ABOUT` says of it. */
const about = (ring, name) => ABOUT[`${ring}/${name}`] ?? ABOUT[name];
const MODULES = [...new Map(sources.map((file) => {
  const { ring, name } = placeOf(file);
  const said = about(ring, name);
  return [`${ring}/${name}`, { ring, name, what: said?.[0], flag: said?.[1] ?? '' }];
})).values()];

const owner = (file) => {
  const { ring, name } = placeOf(file);
  return MODULES.find((m) => m.ring === ring && m.name === name);
};

/** Relative imports, resolved to a path under `packages/`. Bare specifiers are edges out. */
function importsOf(file) {
  const text = readFileSync(join(PACKAGES, file), 'utf8');
  const here = file.split('/').slice(0, -1);
  const out = [];
  for (const match of text.matchAll(/(?:^|\n)(?:import|export)(\s+type)?\s([\s\S]*?)from '([^']+)'/g)) {
    const [, typeKeyword, clause, spec] = match;
    /*
     * `import type` is erased when the file is compiled, so it couples the
     * build and not the run: a ring it crosses is a weaker thing than a call.
     * Rule 5 below cares only about the ones that survive.
     */
    const specifiers = [...clause.matchAll(/(?:^|,|\{)\s*(type\s+)?([A-Za-z_$][\w$]*)/g)];
    const typeOnly = !!typeKeyword || (specifiers.length > 0 && specifiers.every((m) => !!m[1]));
    // The names as *exported*, not as bound: `foo as bar` is still a caller of `foo`.
    const names = specifiers.map((m) => m[2]);
    if (!spec.startsWith('.')) {
      out.push({ external: spec, typeOnly, names });
      continue;
    }
    const parts = [...here];
    for (const segment of spec.split('/')) {
      if (segment === '.') continue;
      else if (segment === '..') parts.pop();
      else parts.push(segment);
    }
    const target = parts.join('/').replace(/\.tsx?$/, '');
    const resolved = sources.find((s) => s.replace(/\.tsx?$/, '') === target)
      ?? sources.find((s) => s.replace(/\.tsx?$/, '') === `${target}/index`);
    if (resolved) out.push({ file: resolved, typeOnly, names });
  }
  return out;
}

const graph = new Map(sources.map((file) => [file, importsOf(file)]));
const pkg = (file) => file.split('/')[0];

/* ------------------------------------------------------------- the checks */

const problems = [];

/*
 * 1. Every file belongs to exactly one module.
 *
 * The path is the claim, so belonging to two is now impossible and belonging to
 * none means sitting outside `<ring>/<module>/`. That leaves only the shell,
 * which is composition and is named here rather than inferred — an entry point
 * that quietly grows a domain should have to argue for itself.
 */
const SHELL = new Set([
  'shared/src/index.ts',
  'server/src/index.ts', 'server/src/seed.ts', 'server/src/cli.ts', 'server/src/wiring.ts',
  'server/src/backends.ts',
  // The push relay's own process: run by the app's publisher, never by a server.
  'server/src/relay.ts',
  'web/src/main.tsx', 'web/src/App.tsx', 'web/src/AppShell.tsx', 'web/src/Areas.tsx',
  'web/src/CommandPalette.tsx', 'web/src/wiring.ts',
  'web/vite.config.ts', 'web/capacitor.config.ts',
  'mcp/src/index.ts',
  // One entry point per published sub-path, the target resolver, and the preflight
  // command — the package's composition, as server/src/wiring.ts is the server's.
  'feedback/src/index.ts', 'feedback/src/server.ts', 'feedback/src/browser.ts',
  'feedback/src/react.ts', 'feedback/src/kolibri.ts', 'feedback/src/wiring.ts',
  'feedback/src/preflight-cli.ts',
]);
for (const file of sources) {
  if (placeOf(file).ring !== 'shell') continue;
  if (SHELL.has(file)) continue;
  problems.push(`unplaced: ${file} is not under <ring>/<module>/ and is not named as shell.`);
}
for (const file of SHELL) {
  if (!sources.includes(file)) problems.push(`stale shell entry: ${file} no longer exists.`);
}

/*
 * Two files a Mac cannot tell apart.
 *
 * `PageTree.tsx` beside `pagetree.ts` is two files on Linux, where CI runs and
 * this check was written, and one name on macOS and Windows, whose disks ignore
 * case by default. The bundler tries `.ts` before `.tsx`, so on a Mac
 * `import … from './PageTree'` found the helper instead of the component and
 * the build stopped there — on the first Mac that ran `npm run mobile`, with CI
 * green behind it. It is the `.ts`-beside-`.tsx` trap in CLAUDE.md one step
 * further: same basename once case stops counting.
 *
 * Over `packages/` and `sites/` alike, tests included, because the sites are
 * built on the same laptops. What counts is anything an import can resolve.
 */
const RESOLVABLE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const NOT_SOURCE = new Set(['node_modules', 'dist', 'out', '.git', 'build', '.gradle', 'Pods']);
/* What `cap sync` copies into the native projects: a build, not a source. */
const NATIVE_COPY = /(android\/app\/src\/main\/assets|ios\/App\/App\/public)$/;
const byFoldedName = new Map();
for (const top of ['packages', 'sites']) {
  const base = join(ROOT, top);
  if (!existsSync(base)) continue;
  (function walk(dir) {
    for (const name of readdirSync(dir)) {
      if (NOT_SOURCE.has(name)) continue;
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        if (!NATIVE_COPY.test(full)) walk(full);
      } else if (RESOLVABLE.test(name)) {
        const folded = join(dir, name.replace(RESOLVABLE, '')).toLowerCase();
        byFoldedName.set(folded, [...(byFoldedName.get(folded) ?? []), relative(ROOT, full)]);
      }
    }
  })(base);
}
for (const files of byFoldedName.values()) {
  if (files.length < 2) continue;
  problems.push(
    `shadowed: ${files.sort().join(' and ')} are one module to a disk that ignores case (macOS, Windows), `
    + 'so an import of one can get the other. Rename one.',
  );
}
for (const module of MODULES) {
  if (module.ring !== 'shell' && !module.what) {
    problems.push(`undescribed: the ${module.name} directory exists but ABOUT says nothing about it.`);
  }
}
for (const key of Object.keys(ABOUT)) {
  const has = key.includes('/')
    ? MODULES.some((m) => `${m.ring}/${m.name}` === key)
    : MODULES.some((m) => m.name === key);
  if (!has) problems.push(`stale description: ABOUT still describes ${key}.`);
}

/* 2. Packages point one way. */
// `feedback` is published to npm by itself, so an import of any sibling would ship as
// a path that does not exist on the installing machine.
const FORBIDDEN_PACKAGE = {
  shared: ['server', 'web', 'mcp'],
  web: ['server'],
  server: ['web'],
  feedback: ['shared', 'server', 'web', 'mcp'],
};
for (const [file, deps] of graph) {
  for (const dep of deps) {
    if (!dep.file) continue;
    if (FORBIDDEN_PACKAGE[pkg(file)]?.includes(pkg(dep.file))) {
      problems.push(`package boundary: ${file} -> ${dep.file}`);
    }
  }
}
/* `@kolibri/shared` is the one bare specifier that crosses packages on purpose. */
for (const [file, deps] of graph) {
  for (const dep of deps) {
    if (dep.external?.startsWith('@kolibri/') && dep.external !== '@kolibri/shared') {
      problems.push(`package boundary: ${file} imports ${dep.external}`);
    }
  }
}

/* 3. Layers point one way: a module's `routes/` is its top. */
const inRoutes = (file) => file.split('/').includes('routes');
const sameModule = (a, b) => placeOf(a).name === placeOf(b).name && placeOf(a).ring === placeOf(b).ring;
const layering = [];
for (const [file, deps] of graph) {
  if (placeOf(file).ring === 'shell') continue;      // composition is the exception
  for (const dep of deps) {
    if (dep.file && inRoutes(dep.file) && !sameModule(file, dep.file)) layering.push(`${file} -> ${dep.file}`);
  }
}
for (const edge of layering) {
  if (!KNOWN_LAYERING.includes(edge)) problems.push(`layering: ${edge} (only the shell may import a routes/ file)`);
}
for (const edge of KNOWN_LAYERING) {
  if (!layering.includes(edge)) problems.push(`fixed: "${edge}" no longer happens — delete it from KNOWN_LAYERING.`);
}

/*
 * 5. The rings point one way.
 *
 * They are only worth drawing if the arrows agree: a capability may lean on the
 * kernel, and an adapter on both, and nothing leans outward. A kernel that
 * leans back on a capability means neither can be understood, tested or
 * replaced without the other; a capability that reaches for an adapter has
 * chosen a provider on everybody's behalf.
 *
 * The way out of both is the same and this repository now does it five times
 * over: the inner ring says what it needs and the outer one registers. `repo`
 * offers `onWrite` and `onCommitted`, `storage` a `Backend`, `notify` a
 * delivery, `ai-review` a model, `sync` a stream and the scheduler a chore.
 *
 * Two things do not count, for reasons rule 3 has already made:
 *
 * - **A `routes/` file composes.** That is what a route is, wherever it sits: a
 *   kernel module's endpoints may reach for a capability the same way the shell
 *   does, and rule 3 is what stops anything reaching back into them.
 * - **An `import type` is erased.** A kernel file naming a capability's *type*
 *   couples the build and not the run. Deleting the capability would break the
 *   typecheck and nothing else — a real cost, and a different one.
 */
const RING_DEPTH = { kernel: 0, capability: 1, adapter: 2, shell: 3 };
const outward = [];
for (const [file, deps] of graph) {
  const from = placeOf(file);
  if (from.ring === 'shell' || inRoutes(file)) continue;
  for (const dep of deps) {
    if (!dep.file || dep.typeOnly) continue;
    const to = placeOf(dep.file);
    if (to.ring === 'shell') continue;
    if (RING_DEPTH[to.ring] > RING_DEPTH[from.ring]) outward.push(`${file} -> ${dep.file}`);
  }
}
for (const edge of outward) {
  if (!KNOWN_OUTWARD.includes(edge)) problems.push(`ring points outward: ${edge}`);
}
for (const edge of KNOWN_OUTWARD) {
  if (!outward.includes(edge)) problems.push(`fixed: "${edge}" no longer happens — delete it from KNOWN_OUTWARD.`);
}

/**
 * Every set of nodes that can all reach each other — Tarjan's algorithm.
 *
 * Reported as the whole set rather than one lap around it, so the output does
 * not reshuffle when an unrelated node is renamed. Used twice: once over files
 * and once over modules, which are different questions with the same shape.
 */
function tarjan(nodes, edgesOf) {
  const index = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const found = [];
  let next = 0;
  const visit = (node) => {
    index.set(node, next);
    low.set(node, next);
    next += 1;
    stack.push(node);
    onStack.add(node);
    for (const to of edgesOf(node)) {
      if (!index.has(to)) {
        visit(to);
        low.set(node, Math.min(low.get(node), low.get(to)));
      } else if (onStack.has(to)) {
        low.set(node, Math.min(low.get(node), index.get(to)));
      }
    }
    if (low.get(node) !== index.get(node)) return;
    const group = [];
    let member;
    do {
      member = stack.pop();
      onStack.delete(member);
      group.push(member);
    } while (member !== node);
    if (group.length > 1) found.push(group.sort());
  };
  for (const node of nodes) if (!index.has(node)) visit(node);
  return found.sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

/**
 * Which module leans on which — the one walk four things below share.
 *
 * A module leans on another when one of its files imports one of theirs for a
 * *value*. The two exclusions are the ring rules' own: a `routes/` file
 * composes rather than depends, and an `import type` is gone by the time
 * anything runs. Rule 6 checks this graph for cycles, the report prints the
 * capability half of it as a table, and `--capabilities` hands that half's
 * shape to `figures.mjs` — all from here, so they cannot come to disagree.
 *
 * With `ring`, only that ring's modules and only the edges inside it, keyed by
 * bare name because a name is unique within a ring. Without it, every module,
 * keyed `ring/name` because two are not unique across rings — `mail` and
 * `share` each name a kernel or capability module and an adapter.
 */
function moduleUses(ring) {
  const id = (place) => (ring ? place.name : `${place.ring}/${place.name}`);
  const nodes = MODULES.filter((m) => !ring || m.ring === ring);
  const uses = new Map(nodes.map((m) => [id(m), new Map()]).sort((a, b) => (a[0] < b[0] ? -1 : 1)));
  for (const [file, deps] of graph) {
    const from = placeOf(file);
    if (inRoutes(file) || (ring && from.ring !== ring)) continue;
    for (const dep of deps) {
      if (!dep.file || dep.typeOnly) continue;
      const to = placeOf(dep.file);
      if (ring && to.ring !== ring) continue;
      if (to.name === from.name && to.ring === from.ring) continue;
      const seen = uses.get(id(from));
      seen?.set(id(to), (seen.get(id(to)) ?? 0) + 1);   // the pair is the edge; the count is how many files draw it
    }
  }
  return uses;
}

/**
 * The ports: what an inner ring asks an outer one to supply.
 *
 * Rule 5 says nothing may lean outward; a port is how a module gets what it
 * needs anyway. The inner ring declares the shape and a function to fill it,
 * the outer ring calls that function, and the import points inward like every
 * other one.
 *
 * Found by the `@port` tag on the declaring function rather than listed here,
 * because a list here is a second place to update and the document's sentence
 * about them had already drifted: it said the repository does this six times
 * and named six, while `ui` had been offering a guide hint since the same
 * commit as `sync`'s stream. The tag sits on the thing it describes, so it
 * moves and dies with it.
 *
 * Who fills each one is read from the import graph — a module other than the
 * declaring one that imports the function by name. `foo as bar` still counts,
 * because the specifier list keeps the exported name rather than the bound one.
 */
function ports() {
  const found = [];
  for (const file of sources) {
    const text = readFileSync(join(PACKAGES, file), 'utf8');
    for (const match of text.matchAll(/\/\*\*([\s\S]*?)\*\/\s*export function (\w+)/g)) {
      const tag = match[1].match(/@port\s+([^\n*]+)/);
      if (!tag) continue;
      const at = placeOf(file);
      found.push({ file, fn: match[2], what: tag[1].trim(), ring: at.ring, module: at.name, fills: [] });
    }
  }
  for (const port of found) {
    const fills = new Set();
    for (const [file, deps] of graph) {
      const at = placeOf(file);
      if (at.ring === port.ring && at.name === port.module) continue;   // the module's own use is not a filling
      for (const dep of deps) {
        if (dep.file === port.file && dep.names?.includes(port.fn)) fills.add(`${at.ring}/${at.name}`);
      }
    }
    port.fills = [...fills].sort();
  }
  return found.sort((a, b) => `${a.module}/${a.fn}` < `${b.module}/${b.fn}` ? -1 : 1);
}

const PORTS = ports();

/*
 * 7. Every port is filled, from further out.
 *
 * A port is how a module gets something rule 5 forbids it to reach for: it
 * declares the shape and a function to fill it, the outer ring calls that
 * function, and the import points inward like every other one. Three ways that
 * goes quiet:
 *
 * - **Nobody fills it.** Whatever supplied it was removed and the declaration
 *   stayed, or it was written for a caller that never arrived. Either way the
 *   module asks for something it will never get, and the branch below it that
 *   handles "nothing registered" is the only branch left.
 * - **It is filled from the same ring, or from inside.** Then a direct import
 *   would have been legal and the port bought nothing; the indirection is
 *   ceremony. A same-ring port to break a rule-6 cycle would be a real
 *   exception — there are none, so there is no list for them, and whoever
 *   needs the first one adds it here with the reason, the way the other three
 *   lists were filled and then emptied.
 * - **The tag is on something that is not an exported function.** Then the
 *   generated table silently loses a row and three figures silently drop,
 *   which is the exact failure the tag was added to stop. So the tags are
 *   counted twice — loosely, and by the parse that builds the table — and a
 *   disagreement is named. Write `@port` in prose with backticks around it and
 *   the loose count will not see it.
 */
for (const file of sources) {
  const loose = (readFileSync(join(PACKAGES, file), 'utf8').match(/@port\s/g) ?? []).length;
  const parsed = PORTS.filter((port) => port.file === file).length;
  if (loose !== parsed) {
    problems.push(
      `${file}: ${loose} \`@port\` tag${loose === 1 ? '' : 's'}, ${parsed} of them on an exported function — `
      + 'a tag has to sit in the docblock directly above one.',
    );
  }
}
for (const port of PORTS) {
  const where = `${port.ring}/${port.module}`;
  if (!port.fills.length) {
    problems.push(`port nobody fills: ${where} offers \`${port.fn}\` and nothing calls it — fill it or delete it.`);
    continue;
  }
  const notOutward = port.fills.filter((f) => RING_DEPTH[f.split('/')[0]] <= RING_DEPTH[port.ring]);
  if (notOutward.length) {
    problems.push(
      `port filled from the wrong side: ${where}'s \`${port.fn}\` is filled by ${notOutward.join(', ')} — `
      + 'a direct import would have been legal there, so the port buys nothing.',
    );
  }
}

const capabilityUses = () => moduleUses('capability');
const CAP_USES = capabilityUses();

/** Every import that crosses a ring, by direction — the table the document leads with. */
const ringCrossings = () => {
  const counts = { 'kernel->capability': 0, 'kernel->adapter': 0, 'capability->adapter': 0, 'adapter->capability': 0 };
  for (const [file, deps] of graph) {
    const from = placeOf(file);
    if (from.ring === 'shell' || inRoutes(file)) continue;
    for (const dep of deps) {
      if (!dep.file || dep.typeOnly) continue;
      const to = placeOf(dep.file);
      if (to.ring === 'shell' || to.ring === from.ring) continue;
      const key = `${from.ring}->${to.ring}`;
      counts[key] = (counts[key] ?? 0) + 1;
    }
  }
  return counts;
};
const RINGS = ringCrossings();
const capImports = [...CAP_USES.values()].reduce((n, on) => n + [...on.values()].reduce((a, b) => a + b, 0), 0);

/** How many modules lean on `name`, given the map `moduleUses` returns. */
const dependentsOf = (uses, name) => [...uses.values()].filter((on) => on.has(name)).length;

/*
 * 6. Module dependencies are acyclic.
 *
 * Modules are not independent and pretending otherwise would be a lie about the
 * domain: `work` imports `planning` because the timeline view of a task list is
 * a Gantt chart, and no amount of inverting changes that. What they can be is
 * *ordered* — a directed graph with no way back — so any one of them can be
 * read knowing only what it leans on, and one that nothing leans on can be
 * deleted without touching the rest.
 *
 * This is rule 4 one floor up, and it is not implied by it: two modules can
 * each import the other without any single *file* doing so, which is a knot the
 * file-level check walks straight past. Tarjan again, and reported as the whole
 * set for the same reason.
 *
 * It covers every ring rather than only the capabilities, because emptying
 * `KNOWN_OUTWARD` showed what the narrower rule was missing. The three named
 * kernel-to-adapter edges were not only arrows pointing the wrong way: with
 * them, `kernel/platform`, `kernel/i18n` and `adapter/mail` formed a cycle no
 * rule here could see — rule 5 excused it by name and rule 6 was not looking at
 * the kernel. Both halves of that are fixed, and this half is the one that
 * stays fixed: after rule 5, a cycle cannot cross a ring boundary, so any that
 * appears from here is inside one ring and this is what finds it.
 */
const moduleEdges = moduleUses();
const moduleKnots = tarjan([...moduleEdges.keys()], (name) => [...(moduleEdges.get(name)?.keys() ?? [])]);
for (const knot of moduleKnots) {
  problems.push(`module cycle: ${knot.join(' <-> ')} — one of them has to come first.`);
}

/* 4. No import knots, between files. */
const knots = tarjan(sources, (file) => (graph.get(file) ?? []).filter((d) => d.file).map((d) => d.file))
  .map((group) => group.join(' + '));
knots.sort();
for (const knot of knots) {
  if (!KNOWN_KNOTS.includes(knot)) problems.push(`import knot: ${knot}`);
}
for (const knot of KNOWN_KNOTS) {
  if (!knots.includes(knot)) problems.push(`untangled — delete it from KNOWN_KNOTS:\n    ${knot}`);
}

/* -------------------------------------------------------------- the report */

/** Every module with its size, biggest file and ring, largest first within a ring. */
const RING_ORDER = { kernel: 0, capability: 1, adapter: 2, shell: 3 };
const rows = MODULES.map((module) => {
  const own = sources.filter((file) => {
    const at = placeOf(file);
    return at.ring === module.ring && at.name === module.name;
  });
  return {
    ring: module.ring,
    name: module.name,
    flag: module.flag ?? '',
    what: module.what,
    files: own.length,
    lines: own.reduce((sum, file) => sum + lines(file), 0),
    biggest: [...own].sort((a, b) => lines(b) - lines(a))[0],
  };
}).sort((a, b) => RING_ORDER[a.ring] - RING_ORDER[b.ring] || b.lines - a.lines);

const total = rows.reduce((sum, row) => sum + row.lines, 0);
const ringLines = (kind) => rows.filter((row) => row.ring === kind).reduce((n, row) => n + row.lines, 0);
/** Thin spaces would be prettier and copy badly; a normal space groups fine. */
const thousands = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const short = (file) => file?.replace(/^(server|web|shared|mcp)\/src\//, '') ?? '';

/**
 * The same rows as JSON, for anything that draws them rather than reads them.
 *
 * One number, one source: a diagram that embeds its own copy of this table goes
 * stale the first time a file moves, and nothing says so.
 */
/**
 * The strongest fifth ring this graph could offer, found by looking at all of them.
 *
 * A ring is a set that depends on nothing outside itself — downward closed —
 * and it earns its keep from how much of the rest leans on it. So every way of
 * splitting the capabilities into a lower part and an upper one is enumerated
 * and scored by how many capabilities above it lean in, smallest winning a tie.
 * The winner is the best case that could be made for a fifth ring, which is why
 * the document quotes it: the best case is weak.
 *
 * Exhaustively, because an exact answer is the whole point — a heuristic that
 * settled for a poor cut would read as evidence for the conclusion it is used
 * to support.
 *
 * **It visits the splits, not every subset.** The first version tried all
 * `2 ** capabilities` subsets and kept the closed ones, and refused outright at
 * twenty-one, which is where the twenty-first capability found it. A subset is
 * only a split if each member's dependencies are in it too, so the walk below
 * decides the capabilities in dependency order and only ever offers "in" to
 * one whose dependencies already are. Every leaf it reaches is a split and no
 * leaf is reached twice, so the work is the number of splits times the number
 * of capabilities — the figure the document quotes, rather than a power of two
 * nobody reads.
 *
 * The answer is the old one exactly, tie-breaks included: two splits with the
 * same score are decided as the old loop decided them, by which subset was the
 * smaller number with capability `i` as bit `i` — see `before`.
 */
const bestFifthRing = (uses) => {
  const names = [...uses.keys()];
  const index = new Map(names.map((n, i) => [n, i]));
  const needs = names.map((n) => [...uses.get(n).keys()].map((d) => index.get(d)));

  // Dependencies first. The graph is acyclic — rule 6 — so this always finishes.
  const order = [];
  const placed = new Set();
  const place = (i) => {
    if (placed.has(i)) return;
    placed.add(i);
    for (const d of needs[i]) place(d);
    order.push(i);
  };
  names.forEach((_, i) => place(i));

  /** Whether `a` was the smaller mask: the highest capability they disagree on is out of `a`. */
  const before = (a, b) => {
    for (let i = names.length - 1; i >= 0; i--) if (a[i] !== b[i]) return !a[i];
    return false;
  };

  const chosen = new Array(names.length).fill(false);
  let splits = 0;
  let best = { leaners: -1, size: Infinity, members: null };

  const score = (size) => {
    // Neither end is a split: a ring with nothing in it is not a ring, and one
    // holding every capability has nothing above it to be a ring *of*.
    if (size === 0 || size === names.length) return;
    splits += 1;
    let leaners = 0;
    for (let i = 0; i < names.length; i++) if (!chosen[i] && needs[i].some((d) => chosen[d])) leaners += 1;
    if (leaners > best.leaners || (leaners === best.leaners
      && (size < best.size || (size === best.size && before(chosen, best.members))))) {
      best = { leaners, size, members: [...chosen] };
    }
  };

  const walk = (at, size) => {
    if (at === order.length) return score(size);
    const i = order[at];
    chosen[i] = false;
    walk(at + 1, size);
    if (needs[i].every((d) => chosen[d])) {
      chosen[i] = true;
      walk(at + 1, size + 1);
      chosen[i] = false;
    }
  };
  walk(0, 0);

  return { splits, leaners: best.leaners, size: best.size, members: names.filter((_, i) => best.members?.[i]) };
};

/*
 * The graph as numbers, for `figures.mjs` to check the document's prose
 * against. `bestRingMembers` is printed for the person reading the failure:
 * the prose names the winning set, and no figure can check a name.
 *
 * `rings` counts every import that crosses a ring, by direction, which is the
 * table the document leads with. It is here because that table went stale
 * without anything noticing: it still read `capability → an adapter: 12` after
 * ten of the twelve had been inverted, and `adapter → a capability: 1` when the
 * answer was eight. A table of measurements nobody measures is prose.
 */
if (process.argv.includes('--graph')) {
  const names = [...CAP_USES.keys()];
  const fifth = bestFifthRing(CAP_USES);
  console.log(JSON.stringify({
    capabilities: {
      count: names.length,
      edges: [...CAP_USES.values()].reduce((n, on) => n + on.size, 0),
      imports: capImports,
      mostDependents: Math.max(...names.map((n) => dependentsOf(CAP_USES, n))),
      independent: names.filter((n) => dependentsOf(CAP_USES, n) === 0).length,
      isolated: names.filter((n) => dependentsOf(CAP_USES, n) === 0 && CAP_USES.get(n).size === 0).length,
      splits: fifth.splits,
      bestRingSize: fifth.size,
      bestRingLeaners: fifth.leaners,
      bestRingMembers: fifth.members,
    },
    modules: Object.fromEntries(rows.map((row) => [`${row.ring}/${row.name}`, {
      files: row.files, lines: row.lines, biggest: short(row.biggest), biggestLines: lines(row.biggest),
    }])),
    files: sources.length,
    lines: total,
    exceptions: {
      layering: KNOWN_LAYERING.length,
      knots: KNOWN_KNOTS.length,
      outward: KNOWN_OUTWARD.length,
      moduleCycles: moduleKnots.length,
    },
    /*
     * Registrations, not mentions.
     *
     * This counted `router.get('` anywhere in a server file, and a docblock in
     * `http.ts` that *quotes* the call while explaining what the router does
     * took the figure from 133 to 134 — a number nothing else could contradict,
     * in a document whose whole point is that its numbers are counted rather
     * than remembered. A comment line is dropped instead: every comment in this
     * repository is either `//` or a `*`-prefixed line of a block, and no route
     * is registered on such a line.
     */
    endpoints: sources.filter((f) => f.startsWith('server/'))
      .reduce((n, f) => n + (readFileSync(join(PACKAGES, f), 'utf8')
        .split('\n')
        .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
        .join('\n')
        .match(/router\.(?:get|post|put|patch|delete)\('/g) ?? []).length, 0),
    ports: {
      count: PORTS.length,
      modules: new Set(PORTS.map((port) => `${port.ring}/${port.module}`)).size,
      filled: PORTS.filter((port) => port.fills.length > 0).length,
    },
    rings: RINGS,
  }));
}

if (process.argv.includes('--json')) {
  const rowsOut = rows.map((row) => ({
    ring: row.ring, name: row.name, flag: row.flag, files: row.files, lines: row.lines,
    biggest: short(row.biggest), biggestLines: row.biggest ? lines(row.biggest) : 0,
  }));
  console.log(`[\n${rowsOut.map((row) => JSON.stringify(row)).join(',\n')}\n]`);
}

if (process.argv.includes('--report')) {
  const pad = (text, width) => String(text).padEnd(width);
  const num = (text, width) => String(text).padStart(width);
  console.log(`\n${pad('ring', 11)}${pad('module', 20)}${pad('switch', 16)}${num('files', 6)}${num('lines', 8)}   largest file`);
  console.log('-'.repeat(100));
  let ring = null;
  for (const row of rows) {
    if (row.ring !== ring) {
      if (ring) console.log('');
      ring = row.ring;
    }
    console.log(
      `${pad(row.ring, 11)}${pad(row.name, 20)}${pad(row.flag, 16)}${num(row.files, 6)}${num(row.lines, 8)}` +
      `   ${short(row.biggest)} (${row.biggest ? lines(row.biggest) : 0})`,
    );
  }
  console.log('-'.repeat(100));
  for (const kind of ['kernel', 'capability', 'adapter', 'shell']) {
    console.log(`${pad(kind, 11)}${num(ringLines(kind), 50)}   ${Math.round((ringLines(kind) / total) * 100)}%`);
  }
  console.log(`${pad('total', 11)}${num(total, 50)}   ${sources.length} files\n`);
}

/* ------------------------------------------------------- the same, in the doc */

/**
 * `docs/modules.md` prints these tables too, and a table pasted into prose is
 * the thing `figures.mjs` exists to catch one size up. So the block between the
 * markers is generated rather than written, and checked rather than trusted.
 *
 *   node scripts/modules.mjs --fix   # rewrite it
 */
const DOC = 'docs/modules.md';
const OPEN = '<!-- generated by scripts/modules.mjs — run `npm run modules -- --fix` -->';
const CLOSE = '<!-- end generated -->';

const RING_WHAT = {
  kernel: 'Always present. Nothing works without it and nothing switches it off.',
  capability: 'The things the product does. Ordered rather than independent — see the table below.',
  adapter: 'Edges facing something outside the process: a protocol, a provider, a file format.',
  shell: 'Composition only — what starts, in what order, wired to what.',
};

/**
 * Which capabilities lean on which, as a table.
 *
 * Generated rather than written down because it is the answer to a question
 * somebody asked once and would otherwise be re-answered from memory: are
 * capabilities peers? They are not, and they are not stratified either. That
 * second half is what the document leans on to say there is no fifth ring, and
 * it is a claim about *this* table — so the table has to be counted, not
 * remembered, and it moves the moment an import does.
 */
/**
 * The ports as a table: who asks, for what, and who supplies it.
 *
 * Generated for the reason the inventory is: a hand-written version of this is
 * a second place to update, and the sentence it replaces had already been
 * wrong. Every row's third column is an import pointing *inward* — that is the
 * whole trick, and a row with nothing in it would be a port nobody fills.
 */
const portRows = () => [...PORTS]
  .sort((a, b) => (RING_ORDER[a.ring] - RING_ORDER[b.ring])
    || (a.module < b.module ? -1 : a.module > b.module ? 1 : 0)
    || (a.fn < b.fn ? -1 : 1))
  .map((port) => ({
    asked: `${port.ring}/${port.module}`,
    what: port.what,
    fn: port.fn,
    fills: port.fills.map((f) => `\`${f}\``).join(', ') || '**nobody**',
  }));

const portTable = () => [
  '| Asked by | For | Filled by |',
  '|---|---|---|',
  ...portRows().map((row) => `| \`${row.asked}\` | ${row.what} <sub>\`${row.fn}\`</sub> | ${row.fills} |`),
].join('\n');

const capabilityRows = () => {
  const names = [...CAP_USES.keys()];
  const usedBy = new Map(names.map((n) => [n, [...CAP_USES].filter(([, on]) => on.has(n)).map(([m]) => m).sort()]));
  return names
    .sort((a, b) => usedBy.get(b).length - usedBy.get(a).length || a.localeCompare(b))
    .map((name) => ({
      name,
      on: [...CAP_USES.get(name).keys()].sort().map((x) => `\`${x}\``).join(', ') || '—',
      by: usedBy.get(name).length
        ? `${usedBy.get(name).length} (${usedBy.get(name).map((x) => `\`${x}\``).join(', ')})`
        : '—',
    }));
};

const capabilityOrder = () => [
  '| Capability | Leans on | Leaned on by |',
  '|---|---|---:|',
  ...capabilityRows().map((row) => `| \`${row.name}\` | ${row.on} | ${row.by} |`),
].join('\n');

const table = (kind, withFlag) => [
  withFlag ? '| Module | Files | Lines | Switch | Largest file |' : '| Module | Files | Lines | Largest file |',
  withFlag ? '|---|---:|---:|---|---|' : '|---|---:|---:|---|',
  ...rows.filter((row) => row.ring === kind).map((row) => {
    const size = row.biggest ? ` (${thousands(lines(row.biggest))})` : '';
    const cells = [`\`${row.name}\``, row.files, thousands(row.lines)];
    if (withFlag) cells.push(row.flag ? `\`${row.flag}\`` : '—');
    cells.push(`\`${short(row.biggest)}\`${size}`);
    return `| ${cells.join(' | ')} |`;
  }),
].join('\n');

const generated = [
  OPEN,
  '',
  `${MODULES.length} modules, ${sources.length} source files, ${thousands(total)} lines, in four rings.`,
  '',
  '| Ring | Lines | Share | What it is |',
  '|---|---:|---:|---|',
  ...['kernel', 'capability', 'adapter', 'shell'].map(
    (kind) => `| **${kind}** | ${thousands(ringLines(kind))} | ${Math.round((ringLines(kind) / total) * 100)}% | ${RING_WHAT[kind]} |`,
  ),
  '',
  '### Kernel',
  '',
  table('kernel', false),
  '',
  '### Capabilities',
  '',
  table('capability', true),
  '',
  '### Adapters',
  '',
  table('adapter', false),
  '',
  '### How the capabilities lean on each other',
  '',
  capabilityOrder(),
  '',
  '### What each ring asks the next one for',
  '',
  portTable(),
  '',
  CLOSE,
].join('\n');

/**
 * The same figures, into the page beside the document.
 *
 * `docs/module-map.html` is the illustrated version of all this, and it says
 * the same numbers in its own markup — the tally, the ring legend, the
 * inventory bars, and three of the tables. Hand-copying them is what it was,
 * and hand-copying is why it sat at `227 files` and `5 exceptions` after both
 * had moved. So the volatile parts are written here, between markers, and a
 * stale page fails this check the way a stale table does.
 *
 * Its prose is left alone: `figures.mjs` claims the numbers *in* sentences,
 * which is the division of labour those two scripts already have.
 */
const PAGE = 'docs/module-map.html';

/** A cell the markdown tables write, as the page writes it. */
const html = (text) => text
  .replace(/`([^`]+)`/g, '<code>$1</code>')
  .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
  .replace(/—/g, '<span class="dim">—</span>');

const pageBlocks = () => ({
  tally: [
    `    <div><span class="v num">${thousands(sources.length)}</span><span class="k">source files</span></div>`,
    `    <div><span class="v num">${MODULES.length}</span><span class="k">modules</span></div>`,
    `    <div><span class="v num">${thousands(total)}</span><span class="k">lines</span></div>`,
  ].join('\n'),

  files: `  <span class="eyebrow">02 — All ${sources.length} files, sorted</span>`,

  legend: ['kernel', 'capability', 'adapter', 'shell'].map((kind) =>
    `      <span role="listitem"><i style="background: var(--${kind})"></i> `
    + `${kind[0].toUpperCase()}${kind.slice(1)} — ${thousands(ringLines(kind))} lines, `
    + `${Math.round((ringLines(kind) / total) * 100)}%</span>`).join('\n'),

  inventory: 'const MODULES = [\n' + rows.map((row) => JSON.stringify({
    ring: row.ring, name: row.name, flag: row.flag, files: row.files, lines: row.lines,
    biggest: short(row.biggest), biggestLines: lines(row.biggest),
  })).join(',\n') + '\n];',

  directions: [
    ['kernel → a capability', 5, RINGS['kernel->capability'], true],
    ['kernel → an adapter', 3, RINGS['kernel->adapter'], true],
    ['capability → an adapter', 12, RINGS['capability->adapter'], true],
    ['capability → another capability', 14, capImports, false],
    ['adapter → a capability <span class="dim">(inward — allowed)</span>', 1, RINGS['adapter->capability'], false],
  ].map(([what, before, now, bold]) =>
    `          <tr><td>${what}</td><td class="n">${before}</td>`
    + `<td class="n">${bold ? `<b>${now}</b>` : now}</td></tr>`).join('\n'),

  leans: capabilityRows().map(({ name, on, by }) =>
    `          <tr><td><code>${name}</code></td><td>${html(on)}</td><td class="n">${html(by)}</td></tr>`).join('\n'),

  ports: portRows().map(({ asked, what, fn, fills }) =>
    `          <tr><td><code>${asked}</code></td><td>${html(what)} `
    + `<span class="dim"><code>${fn}</code></span></td><td>${html(fills)}</td></tr>`).join('\n'),
});

/**
 * Replace what sits between `<!-- generated: name -->` and its `<!-- end -->`.
 *
 * Markers rather than a template because the page is written by hand around
 * these holes: the argument, the diagrams and the prose are not generated and
 * should not be.
 */
const fillBlocks = (text, blocks) => {
  let out = text;
  for (const [name, body] of Object.entries(blocks)) {
    // The inventory block sits inside a `<script>`, where an HTML comment is
    // not one. Both syntaxes are accepted so the marker is a comment wherever
    // it lands rather than something a browser has to be lenient about.
    const html = [`<!-- generated: ${name} -->`, '<!-- end -->'];
    const js = [`/* generated: ${name} */`, '/* end */'];
    const [open, close] = out.includes(js[0]) ? js : html;
    const from = out.indexOf(open);
    if (from < 0) {
      problems.push(`${PAGE}: no \`${open}\` marker — the page cannot be kept in step with the tree.`);
      continue;
    }
    const to = out.indexOf(close, from);
    if (to < 0) {
      problems.push(`${PAGE}: \`${open}\` is never closed by \`${close}\`.`);
      continue;
    }
    out = `${out.slice(0, from + open.length)}\n${body}\n${out.slice(to)}`;
  }
  return out;
};

const pagePath = join(ROOT, PAGE);
if (existsSync(pagePath)) {
  const page = readFileSync(pagePath, 'utf8');
  const filled = fillBlocks(page, pageBlocks());
  if (filled !== page) {
    if (process.argv.includes('--fix')) {
      writeFileSync(pagePath, filled);
      console.log(`${PAGE}: the generated blocks were rewritten.`);
    } else {
      problems.push(`${PAGE}: the generated blocks are out of date. Run \`npm run modules -- --fix\`.`);
    }
  }
} else {
  problems.push(`${PAGE} is missing — the page the document points at has to exist for its figures to be checked.`);
}

const docPath = join(ROOT, DOC);
const doc = readFileSync(docPath, 'utf8');
const from = doc.indexOf(OPEN);
const to = doc.indexOf(CLOSE);
if (from < 0 || to < 0) {
  problems.push(`${DOC}: the generated block is missing its markers.`);
} else {
  const current = doc.slice(from, to + CLOSE.length);
  if (current !== generated) {
    if (process.argv.includes('--fix')) {
      writeFileSync(docPath, doc.slice(0, from) + generated + doc.slice(to + CLOSE.length));
      console.log(`${DOC}: the module tables were rewritten.`);
    } else {
      problems.push(`${DOC}: the module tables are out of date. Run \`npm run modules -- --fix\`.`);
    }
  }
}


/* --------------------------------------------------------------- the verdict */

if (problems.length) {
  console.error(`\nmodules.mjs: ${problems.length} problem${problems.length === 1 ? '' : 's'}\n`);
  for (const problem of problems) console.error(`  ${problem}`);
  console.error('\nSee docs/modules.md for what the rules are and why.\n');
  process.exit(1);
}

console.log(
  `modules.mjs: ${sources.length} files, ${MODULES.length} modules, rules hold ` +
  `(${KNOWN_LAYERING.length} layering, ${KNOWN_KNOTS.length} knot and ${KNOWN_OUTWARD.length} ring exceptions, all named).`,
);

