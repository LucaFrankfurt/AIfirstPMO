/**
 * Model Context Protocol server.
 *
 * Kolibri speaks MCP natively so an assistant can run the board: read the
 * backlog, file issues, move them, write pages. It is a plain JSON-RPC 2.0
 * handler — the HTTP route and the stdio bridge in `packages/mcp` both call
 * `handleRpc`, so tools only exist in one place.
 *
 * What is *here* is the envelope: the protocol version, the request shape, the
 * prompts, and the dispatch. The tools themselves are eleven files under
 * `tools/`, one per group, built out of `kit.ts`. They were one array in one
 * file for a long time, and the file reached 5 464 lines — at which point
 * "where do the budget tools live" and "what would removing them cost" had the
 * same unhappy answer. See `docs/modules.md`.
 */
import { type EntityName } from '@kolibri/shared';
import { all, type Row } from '../../kernel/platform/db/index.ts';
import { canSeeProject, read } from '../../kernel/write-path/repo.ts';
import { canSeePage, holes, type McpCtx, McpError, ToolAnswer, type ToolDef, visiblePagesSql } from './kit.ts';
import { workspaceTools } from './tools/workspace.ts';
import { taskTools } from './tools/tasks.ts';
import { attachmentTools } from './tools/attachments.ts';
import { planningTools } from './tools/planning.ts';
import { ruleTools } from './tools/rules.ts';
import { configTools } from './tools/config.ts';
import { pageTools } from './tools/pages.ts';
import { kpiTools } from './tools/kpis.ts';
import { decisionTools } from './tools/decisions.ts';
import { meetingTools } from './tools/meetings.ts';
import { incidentTools } from './tools/incidents.ts';
import { budgetTools } from './tools/budgets.ts';
import { productTools } from './tools/products.ts';
import { roadmapTools } from './tools/roadmap.ts';
import { dashboardTools } from './tools/dashboard.ts';
import { rateTools } from './tools/rates.ts';
import { infrastructureTools } from './tools/infrastructure.ts';
import { reportTools } from './tools/reports.ts';
import { secretTools } from './tools/secrets.ts';
import { mailTools } from './tools/mail.ts';
import { supportTools } from './tools/support.ts';
import { testingTools } from './tools/testing.ts';

/** The route and the stdio bridge both hand one of these to `handleRpc`. */
export type { McpCtx };

export const PROTOCOL_VERSION = '2025-06-18';
const SERVER_INFO = { name: 'kolibri', title: 'Kolibri', version: '0.1.0' };

interface RpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, any>;
}

/* ---------------------------------------------------------------- tools */

/**
 * Every tool, in the order a reader would look for them.
 *
 * This list is the whole of what `lib/mcp.ts` used to be. Adding a group is a
 * file and a line here; a group that is never imported is a group that does not
 * exist, which is the property the old 5 464-line array could not have.
 *
 * The order is the groups' order rather than the one the array happened to grow
 * in — `search` used to sit between `list_time` and `list_templates`. Nothing
 * depends on it: `tools/list` is a set to every client, and the two tests that
 * read it ask by name.
 */
const TOOLS: ToolDef[] = [
  ...workspaceTools,
  ...taskTools,
  ...attachmentTools,
  ...planningTools,
  ...ruleTools,
  ...configTools,
  ...pageTools,
  ...kpiTools,
  ...decisionTools,
  ...meetingTools,
  ...incidentTools,
  ...budgetTools,
  ...productTools,
  ...roadmapTools,
  ...dashboardTools,
  ...rateTools,
  ...infrastructureTools,
  ...mailTools,
  ...supportTools,
  ...testingTools,
  ...reportTools,
  ...secretTools,
];

/* ---------------------------------------------------------------- prompts */

/**
 * The prompts, which are the "add from Kolibri" menu in a client rather than
 * the tool list — a person picks one, it becomes their message, and the model
 * calls the tools from there.
 *
 * `project` is optional on every one of them. It was required, which meant none
 * of these could answer for a workspace: "what do we talk about on Monday" is
 * not a question about one project, and somebody in four of them had to run the
 * same prompt four times and add it up. That is the same thing the report tools
 * were changed for, and this is the half that was left behind.
 */
const inScope = (project?: string) => (project ? `"${project}"` : 'the whole workspace');

const PROMPTS = [
  {
    name: 'weekly_review',
    title: 'Prepare the weekly meeting',
    description: 'The agenda for a weekly: what shipped, what is at risk, what is stuck, and who is carrying it.',
    arguments: [
      { name: 'project', description: 'Project key or name. Leave it out for the whole workspace.', required: false },
      { name: 'days', description: 'How far back "since last time" reaches. Defaults to 7.', required: false },
    ],
    build: (args: Record<string, string>) =>
      `Call prepare_meeting for ${inScope(args.project)}${args.days ? ` with days=${args.days}` : ''}. Turn the agenda into something a person can read out: lead with the headline numbers in one sentence, then a short section per heading, naming people and task identifiers rather than counts wherever the detail has them. Say plainly if a section is empty — a quiet week is worth hearing. Put anything needing a decision in a closing list, and do not change anything.`,
  },
  {
    name: 'standup',
    title: 'Daily standup',
    description: 'Summarise what moved yesterday, what is in flight and what is blocked.',
    arguments: [{ name: 'project', description: 'Project key or name. Leave it out for the whole workspace.', required: false }],
    build: (args: Record<string, string>) =>
      `Use changes_since with days=1 and blocked_tasks for ${inScope(args.project)}, and list_tasks with state=started. Write a short standup: what completed since yesterday, what is in progress and who owns it, what is overdue or unassigned, and the single most important risk. Keep it under 200 words.`,
  },
  {
    name: 'sprint_planning',
    title: 'Plan the next cycle',
    description: 'Propose a cycle scope from the backlog.',
    arguments: [
      { name: 'project', description: 'Project key or name. Leave it out for the whole workspace.', required: false },
      { name: 'capacity', description: 'Total estimate points available', required: false },
    ],
    build: (args: Record<string, string>) =>
      `Read the backlog of ${inScope(args.project)} with list_tasks (state=backlog) and the last cycle with list_cycles. Propose a scope for the next cycle that fits ${args.capacity ?? 'the team\'s recent throughput'}, ordered by priority and dependencies. A cycle can cover several projects — say so if the scope you are proposing spans more than one. Explain trade-offs, then ask before calling update_task to assign the cycle.`,
  },
  {
    name: 'meeting_notes',
    title: 'Write up meeting notes',
    description: 'Start a page from a notes template and fill it in from what actually happened.',
    arguments: [
      { name: 'template', description: 'Template title, from list_page_templates. Asked for if left out.', required: false },
      { name: 'project', description: 'Project key or name. Leave it out for the whole workspace.', required: false },
    ],
    build: (args: Record<string, string>) =>
      `${args.template
        ? `Make a page from the "${args.template}" template with create_page_from_template.`
        : 'Show me list_page_templates and ask which one to use, then make a page from it with create_page_from_template.'} Title it for today's meeting. Then fill the template's sections in from prepare_meeting for ${inScope(args.project)} — keep the template's own headings and structure, and put the real numbers and task identifiers under them. Leave any section it has no data for as an empty heading rather than deleting it or inventing content, and file decisions as tasks only after I say so.`,
  },
  {
    name: 'tax_documents',
    title: 'Collect the tax documents',
    description: 'Comb every connected mailbox for invoices, receipts and statements in a period, and list what is there and what looks missing.',
    arguments: [
      { name: 'year', description: 'Financial year, e.g. 2024. A period like 2024-01..2024-03 works too.', required: false },
      { name: 'mailbox', description: 'One address, if it should not be all of them.', required: false },
    ],
    build: (args: Record<string, string>) => {
      const [since, until] = (args.year ?? '').includes('..')
        ? args.year.split('..')
        : [args.year || '', args.year || ''];
      const period = since ? ` with since="${since}" and until="${until}"` : '';
      const where = args.mailbox ? ` in mailboxes=["${args.mailbox}"]` : '';
      return `Call list_mailboxes first and say which mailboxes you are covering and how far back each one has actually been polled — an empty period may mean nothing was sent or may mean nothing was fetched, and the answer has to distinguish them. Then call find_documents${period}${where}. Read the highest-scoring candidates with get_mail rather than trusting the score: it ranks, it does not decide. Group what you find by supplier, give each a date and an amount where the message states one, and name the attachment that is the document. Close with two lists: what looks like a gap — a supplier that billed monthly and is missing a month, a subscription with no invoice — and what you were unsure about and why. Do not file anything as a task unless I ask.`;
    },
  },
  {
    name: 'triage',
    title: 'Triage inbox',
    description: 'Clean up untriaged work.',
    arguments: [{ name: 'project', description: 'Project key or name. Leave it out for the whole workspace.', required: false }],
    build: (args: Record<string, string>) =>
      `List tasks in ${inScope(args.project)} that are unassigned or have priority "none". For each, suggest a priority, an owner from list_members, and a label. Present a table first and only apply changes with update_task after I confirm.`,
  },
  {
    name: 'prepare_test_brief',
    title: 'Prepare a plain-language test brief',
    description: 'Turn your current code changes and ticket details into a clear, jargon-free test plan for QA and business testers.',
    arguments: [{ name: 'task', description: 'Task identifier (e.g. WEB-42) or id.', required: true }],
    build: (args: Record<string, string>) =>
      `Read task ${args.task} with get_task and its existing test status with get_test_brief. Combining what you know from the codebase and recent changes with the ticket, call upsert_test_brief with a plain-language summary (no internal file paths or refactor jargon), where_to_test, concrete preconditions, ordered user-facing test steps with expected outcomes, and any open_questions if details are still ambiguous.`,
  },
];

/**
 * An argument the tool does not know is refused rather than dropped.
 *
 * `create_product` calls the billing period `billing` and `set_product_price`
 * calls it `recurrence` — two names for one thing on neighbouring tools, which
 * is a trap somebody walks into eventually. Somebody did: twelve package
 * prices went into a live catalogue as `once` because the call said
 * `billing: 'monthly'` to the tool that does not have that word, and nothing
 * anywhere said so. The create tool then snapped the absent value to its
 * default, which is what a create is supposed to do.
 *
 * Ten call sites in this repository's own tests had been doing the same thing
 * for as long as the tests existed, and stayed green because the amounts came
 * out the same either way. A silent drop does not announce itself even to the
 * people who wrote it.
 *
 * So the boundary says so. Keys beginning with `_` are the protocol's own —
 * `_meta` travels on requests and is not the caller's argument — and they pass
 * through untouched.
 */
/**
 * A value the schema wants as an object, a list, a number or a yes/no, sent as
 * text, read as what the text says — in place, before the arguments are
 * checked — where it says exactly that and nothing else.
 *
 * A client learns the tools once, when it connects (this server says
 * `listChanged: false`), and a client that has not learnt an argument knows no
 * type for it, so it sends what it is given as text. Measured on 12 December
 * 2026: a session whose connector had connected before `update_widget` took
 * `terms` sent `{"de": {...}}` as a string, was refused with "`terms` must be
 * an object, not a string", and was refused again after the connector had been
 * removed and added back — the running session kept the list it started with.
 * Every argument added from then on would meet every such session the same way.
 *
 * Only where the schema does not take text itself, so no string anybody meant
 * is ever read as something else; only text that is that type whole — JSON
 * for an object or a list, a plain number, `true` or `false` — so anything else
 * is still refused, with the message it always had.
 */
function readTextAsTyped(schema: Schema, value: unknown): unknown {
  const types = schema.type === undefined ? [] : [schema.type].flat();
  if (typeof value === 'string' && types.length && !types.includes('string')) {
    const text = value.trim();
    let read: unknown = value;
    if ((types.includes('object') || types.includes('array')) && /^[[{]/.test(text)) {
      try { read = JSON.parse(text); } catch { read = value; }
    } else if ((types.includes('number') || types.includes('integer')) && /^-?\d+(\.\d+)?$/.test(text)) {
      read = Number(text);
    } else if (types.includes('boolean') && (text === 'true' || text === 'false')) {
      read = text === 'true';
    }
    if (read !== value && types.some((type) => isType(read, type))) value = read;
  }
  if (Array.isArray(value) && schema.items) {
    const items = schema.items;
    value.forEach((item, at) => { value[at] = readTextAsTyped(items, item); });
  } else if (isType(value, 'object') && schema.properties) {
    const object = value as Record<string, unknown>;
    for (const [key, inner] of Object.entries(schema.properties)) {
      if (object[key] !== undefined && object[key] !== null) object[key] = readTextAsTyped(inner, object[key]);
    }
  }
  return value;
}

function checkArguments(tool: ToolDef, args: Record<string, unknown>): void {
  const problems = problemsWith(tool.schema as Schema, args, tool.name, '');
  if (problems.length) throw new McpError(problems.join('\n'));
}

interface Schema {
  type?: string | string[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  additionalProperties?: unknown;
}

const TYPE_NAMES: Record<string, string> = {
  string: 'a string', number: 'a number', integer: 'an integer', boolean: 'a boolean',
  array: 'an array', object: 'an object', null: 'null',
};

function isType(value: unknown, type: string): boolean {
  switch (type) {
    case 'string': return typeof value === 'string';
    case 'number': return typeof value === 'number';
    case 'integer': return Number.isInteger(value);
    case 'boolean': return typeof value === 'boolean';
    case 'array': return Array.isArray(value);
    case 'object': return !!value && typeof value === 'object' && !Array.isArray(value);
    case 'null': return value === null;
    default: return true;
  }
}

// Unknown keys, missing required keys and basic types, at every depth — a batch entry is checked like a call.
function problemsWith(schema: Schema, value: unknown, tool: string, at: string): string[] {
  const types = schema.type === undefined ? [] : [schema.type].flat();
  if (types.length && !types.some((type) => isType(value, type))) {
    const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
    return [`\`${at}\` must be ${types.map((type) => TYPE_NAMES[type] ?? type).join(' or ')}, not ${TYPE_NAMES[actual] ?? actual}`];
  }
  if (Array.isArray(value) && schema.items) {
    const items = schema.items;
    return value.flatMap((item, index) => problemsWith(items, item, tool, `${at}[${index}]`));
  }
  if (!isType(value, 'object') || !schema.properties) return [];
  const object = value as Record<string, unknown>;
  const properties = schema.properties;
  const known = Object.keys(properties);
  const who = at ? `${tool} ${at}` : tool;
  const problems: string[] = [];
  const strangers = schema.additionalProperties
    ? []
    : Object.keys(object).filter((key) => !key.startsWith('_') && !known.includes(key));
  if (strangers.length) {
    problems.push(`${who} has no argument ${strangers.map((key) => `\`${key}\``).join(', ')}. It takes: ${[...known].sort().join(', ')}`);
  }
  const required = schema.required ?? [];
  for (const key of required) {
    if (object[key] === undefined || object[key] === null) problems.push(`\`${at ? `${at}.${key}` : key}\` is required and was not given`);
  }
  for (const key of known) {
    // A null on an optional argument is left to the tool, which reads it as "clear" or "not given".
    if (object[key] === undefined || object[key] === null) continue;
    problems.push(...problemsWith(properties[key], object[key], tool, at ? `${at}.${key}` : key));
  }
  return problems;
}

/* ------------------------------------------------------------- JSON-RPC */

const toolList = () =>
  TOOLS.map((tool) => ({
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: tool.schema,
    annotations: { readOnlyHint: !!tool.readOnly, destructiveHint: !!tool.destructive },
  }));

/**
 * The pages a client may attach, across every workspace this token can reach.
 *
 * Not one workspace. This listed `defaultWorkspace ?? the first membership`,
 * which for an unpinned token means whichever workspace happened to come back
 * first — so somebody in two of them saw one's pages in the picker and no way
 * to ask for the other's. Every tool takes `workspace_id` and can be pointed
 * somewhere else; a resource list takes no arguments, so what it omits is
 * simply unreachable from that menu.
 *
 * `readResource` already allowed any workspace in `memberships`, so those pages
 * were readable by URI the whole time and only missing from the list. Listed
 * and readable disagreeing is the part that made this a bug rather than a
 * default.
 *
 * A token pinned to one workspace still sees only that one — that pin is where
 * its owner pointed it, and a resource list is a menu rather than a query, so
 * widening it would be answering a question nobody asked.
 *
 * The pin is intersected with the membership map rather than trusted on its
 * own, which matters for exactly one case and matters completely there: a
 * *confined* token whose membership has since been withdrawn keeps the pin —
 * it is a column on the token — and has an empty map. Taking the pin at its
 * word would list that workspace's pages to a credential that may no longer
 * read a single one of them, and `readResource` beside it already refuses
 * them. Listed and readable disagreeing is what made this function wrong once
 * already, in the other direction.
 */
function resourceList(ctx: McpCtx) {
  const pinned = ctx.defaultWorkspace ? [ctx.defaultWorkspace] : [...ctx.auth.memberships.keys()];
  const workspaces = pinned.filter((workspace) => ctx.auth.memberships.has(workspace));
  if (!workspaces.length) return [];
  const pages = all<Row>(
    `SELECT p.id, p.title, p.icon, w.name AS workspace FROM pages p JOIN workspaces w ON w.id = p.workspace_id
      WHERE p.workspace_id IN (${holes(workspaces.length)}) AND p.deleted_at IS NULL AND p.archived = 0
        ${visiblePagesSql('p')}
      ORDER BY p.updated_at DESC LIMIT 100`,
    ...workspaces, ctx.auth.userId, ctx.auth.userId,
  );
  // The workspace named only when there is more than one to confuse: two pages
  // called "Notes" in a flat list are otherwise the same row twice.
  const many = workspaces.length > 1;
  return pages.map((page) => ({
    uri: `kolibri://page/${page.id}`,
    name: String(page.title),
    title: `${page.icon ?? '📄'} ${page.title}${many ? ` — ${page.workspace}` : ''}`,
    mimeType: 'text/markdown',
  }));
}

/**
 * A resource, read back by its URI.
 *
 * Membership in the workspace used to be the whole check, on both branches, and
 * it is not enough for either: a row id is not a capability. Anybody in the
 * workspace could read a colleague's `private` page, or a page and a task out
 * of a project they had never been added to, by naming its id — and an id is
 * something people see in a URL, a paste, a backlink or an export.
 *
 * So the same two questions the listing above asks, asked again here. The
 * listing is what an assistant is *offered*; this is what it can *take*, and
 * only the second one is load-bearing.
 */
function readResource(uri: string, ctx: McpCtx) {
  const match = /^kolibri:\/\/(page|task)\/(.+)$/.exec(uri);
  if (!match) throw new McpError(`Unsupported resource ${uri}`);
  const [, kind, id] = match;
  if (kind === 'page') {
    const page = read('page', id);
    if (!page || !ctx.auth.memberships.has(page.workspace_id as string)) throw new McpError('Page not found');
    if (!canSeePage(page, ctx)) throw new McpError('Page not found');
    return [{ uri, mimeType: 'text/markdown', text: `# ${page.title}\n\n${page.content}` }];
  }
  const task = read('task', id);
  if (!task || !ctx.auth.memberships.has(task.workspace_id as string)) throw new McpError('Task not found');
  // A task has no `access` of its own; its project is the whole of the answer.
  if (!canSeeProject(ctx.auth.userId, task.project_id as string | null)) throw new McpError('Task not found');
  return [{ uri, mimeType: 'text/markdown', text: `# ${task.identifier} ${task.title}\n\n${task.description ?? ''}` }];
}

export async function handleRpc(request: RpcRequest, ctx: McpCtx): Promise<Record<string, unknown> | null> {
  const { method, id } = request;
  const params = request.params ?? {};
  const ok = (result: unknown) => ({ jsonrpc: '2.0', id, result });

  try {
    switch (method) {
      case 'initialize':
        return ok({
          protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL_VERSION,
          /*
           * `listChanged: false` is honest, and it has a cost worth naming.
           *
           * The flag promises to *send* `notifications/tools/list_changed`, and
           * sending anything unprompted needs a server-to-client channel. This
           * transport has none on purpose — it is a POST and its answer, with no
           * session either side, which is why the GET returns 405 rather than
           * opening a stream. So the promise would be a lie.
           *
           * What it costs: a client fetches `tools/list` once, at `initialize`,
           * and keeps it. Nothing tells it otherwise, so **a tool added by an
           * upgrade does not reach a client that was already connected** — it
           * goes on calling the tools it learned about, and a person watching
           * one wonder where the new tool went will find it missing from a
           * server that has had it for hours. Reconnecting is the whole remedy,
           * and `GET /mcp` lists the names the server really has, so the two can
           * be compared rather than guessed at. See `docs/mcp.md`.
           *
           * This is small here because the list is fixed at build time: it
           * changes when somebody deploys, and never on its own.
           */
          capabilities: { tools: { listChanged: false }, resources: { subscribe: false }, prompts: {} },
          serverInfo: SERVER_INFO,
          instructions:
            'Kolibri is a project and task tracker. Tasks are addressed by identifier (e.g. WEB-12) or id. ' +
            'Prefer list_tasks/project_status to understand state before writing, and confirm destructive changes with the user.',
        });
      case 'notifications/initialized':
      case 'notifications/cancelled':
        return null;
      case 'ping':
        return ok({});
      case 'tools/list':
        return ok({ tools: toolList() });
      case 'tools/call': {
        const tool = TOOLS.find((t) => t.name === params.name);
        if (!tool) throw new McpError(`Unknown tool ${params.name}`);
        const args = params.arguments ?? {};
        if (typeof args !== 'object' || Array.isArray(args)) throw new McpError('`arguments` must be an object');
        let result: unknown;
        // A refused call is the tool's answer, not a protocol fault: `isError` is what a model reads to correct itself.
        try {
          checkArguments(tool, readTextAsTyped(tool.schema as Schema, args) as Record<string, unknown>);
          result = await tool.run(args, ctx);
        } catch (err) {
          return ok({ content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], isError: true });
        }
        /*
         * A tool that has content of its own says so by what it returns.
         *
         * JSON in one text block is the right default and is what every tool
         * but one still answers with. `get_attachment` is the exception the
         * default cannot serve: a screenshot is a picture, and a picture handed
         * over as a base64 string inside a text block is a string — the model
         * reads the characters instead of looking at the image, which is the
         * whole of what asking for it was for.
         */
        if (result instanceof ToolAnswer) return ok({ content: result.content, structuredContent: result.structured });
        return ok({
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          structuredContent: result && typeof result === 'object' && !Array.isArray(result) ? result : { result },
        });
      }
      case 'resources/list':
        return ok({ resources: resourceList(ctx) });
      case 'resources/read':
        return ok({ contents: readResource(String(params.uri ?? ''), ctx) });
      case 'prompts/list':
        return ok({ prompts: PROMPTS.map(({ name, title, description, arguments: a }) => ({ name, title, description, arguments: a })) });
      case 'prompts/get': {
        const prompt = PROMPTS.find((p) => p.name === params.name);
        if (!prompt) throw new McpError(`Unknown prompt ${params.name}`);
        return ok({
          description: prompt.description,
          messages: [{ role: 'user', content: { type: 'text', text: prompt.build((params.arguments ?? {}) as Record<string, string>) } }],
        });
      }
      default:
        if (method?.startsWith('notifications/')) return null;
        return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
    }
  } catch (err) {
    const code = err instanceof McpError ? err.code : -32603;
    const message = err instanceof Error ? err.message : 'Internal error';
    if (id === undefined || id === null) return null;
    return { jsonrpc: '2.0', id, error: { code, message } };
  }
}

export const toolNames = (): string[] => TOOLS.map((t) => t.name);
export type { EntityName };
