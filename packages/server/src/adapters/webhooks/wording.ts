/**
 * What an event says in a chat window.
 *
 * Slack and Discord render one line of text and ignore everything else, so
 * whatever is not in that line did not happen. It used to be a label, a title
 * and a name, which left out the half that mattered: a move without where to, a
 * comment without its words, spending without the amount.
 *
 * In the language of whoever set the hook up, because a channel has none of its
 * own and that is the one person known to have wanted to read it.
 */
import { formatMoney, markdownAsText, type WebhookEvent } from '@kolibri/shared';
import type { Row } from '../../kernel/platform/db/index.ts';
import { localeOf, translatorFor, type ServerKey } from '../../kernel/i18n/i18n.ts';
import { displayName, parseIds } from '../../kernel/write-path/repo.ts';

export type Payload = Record<string, unknown>;

type Say = ReturnType<typeof translatorFor>;

/** Events that carry somebody's words. */
const QUOTED: ReadonlySet<WebhookEvent> = new Set<WebhookEvent>(['comment.created', 'support.opened', 'mail.arrived', 'incident.opened', 'incident.resolved']);

/** What an event is about, in the words somebody would look for. Empty when it has none. */
export const subjectOf = (payload: Payload): string =>
  [payload.identifier, payload.title ?? payload.name ?? payload.budget ?? payload.project]
    .filter(Boolean).join(' ');

/** The message, in the one field each of the two reads. Mattermost reads Slack's. */
export function chatMessage(hook: Row, format: string, event: WebhookEvent, payload: Payload): Row {
  const discord = format === 'discord';
  const t = translatorFor(hook.created_by);
  const safe = discord ? (text: string) => text : forSlack;
  const bold = discord ? '**' : '*';

  const subject = safe(subjectOf(payload));
  const by = safe(byline(t, payload));
  const text = [
    `${bold}${t(`hook.${event}`)}${bold}${subject ? `: ${subject}` : ''}${by ? ` — ${by}` : ''}`,
    QUOTED.has(event)
      ? quoted(safe(shortened(markdownAsText(String(payload.body ?? payload.details ?? '')))))
      : safe(detail(t, localeOf(hook.created_by), event, payload)),
    payload.url,
  ].filter(Boolean).join('\n');

  return inChat(discord, text);
}

/** Nobody's words may ring a whole server: a comment is quoted here now, and a public form's title always was. */
const inChat = (discord: boolean, text: string): Row => (discord ? { content: text, allowed_mentions: { parse: [] } } : { text });

/**
 * What a rule sends to a chat: the text its author wrote, as it stands.
 *
 * Without one it is the task by its key and title, with the link; and for a
 * rule that is about no task, the rule's own name rather than an empty line.
 */
export function ruleMessage(format: string, said: string, vars: Record<string, string>): Row {
  const discord = format === 'discord';
  const safe = discord ? (text: string) => text : forSlack;
  if (said) return inChat(discord, safe(said));
  const subject = [vars.identifier, vars.title].filter(Boolean).join(' ') || vars.rule;
  // No public address, no link: a path on its own leads nowhere from there.
  return inChat(discord, [safe(subject), /^https?:\/\//.test(vars.url ?? '') ? vars.url : ''].filter(Boolean).join('\n'));
}

/**
 * Text as Slack takes it: three characters escaped, and no way to ring a room.
 *
 * `<!channel>` is how Slack spells "tell everybody" and `@channel` is how
 * Mattermost does; the first is gone with its brackets, the second is parted by
 * a space of no width.
 */
const forSlack = (text: string): string => text
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/@(?=(?:channel|here|all|everyone)\b)/gi, '@\u200b');

const shortened = (text: string, max = 280): string => (text.length > max ? `${text.slice(0, max)}…` : text);

const quoted = (text: string): string =>
  text.split('\n').filter((line) => line.trim()).map((line) => `> ${line}`).join('\n');

/** Who, or what: a rule and a hook by their own name, since nobody pressed anything. */
function byline(t: Say, payload: Payload): string {
  const cause = payload.cause as { door?: string; name?: string | null } | undefined;
  const actor = String(payload.actor ?? payload.reporter ?? '');
  if (cause?.door === 'rule') return cause.name ? t('hook.by.rule', { name: cause.name }) : t('hook.by.someRule');
  if (cause?.door === 'hook' && cause.name) return cause.name;
  if (cause?.door === 'assistant' && actor) return t('hook.by.assistant', { name: actor });
  return actor;
}

/** The second line: what exactly happened, where the label does not already say it all. */
function detail(t: Say, locale: string, event: WebhookEvent, payload: Payload): string {
  const money = (minor: unknown) => formatMoney(Number(minor ?? 0), String(payload.currency ?? ''), locale);
  switch (event) {
    case 'task.moved': {
      const name = (state: unknown) => String((state as { name?: string } | null)?.name ?? '–');
      return `${name(payload.from)} → ${name(payload.to)}`;
    }
    case 'task.updated':
    case 'cycle.updated':
    case 'module.updated':
    case 'budget.updated':
      return changes(t, locale, payload, money);
    case 'cycle.created':
    case 'module.created':
      return [payload.start_date, payload.end_date].filter(Boolean).map((date) => day(date, locale)).join(' – ');
    case 'budget.created':
      return Number(payload.approved) ? `${t('hook.field.approved')}: ${money(payload.approved)}` : '';
    case 'budget.spent':
      return [
        money(payload.amount), t(STAGE[String(payload.stage)] ?? 'hook.stage.paid'), payload.description, payload.vendor,
      ].filter(Boolean).join(' · ');
    case 'time.logged': {
      const minutes = Number(payload.minutes ?? 0);
      const spent = [minutes >= 60 ? `${Math.floor(minutes / 60)} h` : '', minutes % 60 || !minutes ? `${minutes % 60} min` : ''];
      return [spent.filter(Boolean).join(' '), payload.note].filter(Boolean).join(' · ');
    }
    case 'project.deleted': {
      const took = payload.deleted as { tasks: number; pages: number };
      return t('hook.took', { tasks: took.tasks, pages: took.pages });
    }
    // The figures, the new status, what came first: one line, and the only thing to say.
    default:
      return shortened(String(payload.details ?? ''));
  }
}

const STAGE: Record<string, ServerKey> = {
  committed: 'hook.stage.committed', invoiced: 'hook.stage.invoiced', paid: 'hook.stage.paid',
};

/**
 * The fields worth naming in a message, in the order they are said.
 *
 * Not every field: a card dragged two places up changed its `sort_order`, and
 * nobody in a chat window wants to know that it did.
 */
const FIELDS: [field: string, label: ServerKey][] = [
  ['title', 'hook.field.title'], ['name', 'hook.field.title'], ['description', 'hook.field.description'],
  ['state_id', 'hook.field.state'], ['status', 'hook.field.state'], ['priority', 'hook.field.priority'],
  ['assignees', 'hook.field.assignees'], ['labels', 'hook.field.labels'],
  ['start_date', 'hook.field.start'], ['due_date', 'hook.field.due'],
  ['end_date', 'hook.field.end'], ['target_date', 'hook.field.end'],
  ['estimate', 'hook.field.estimate'], ['cycle_id', 'hook.field.cycle'], ['module_id', 'hook.field.module'],
  ['project_id', 'hook.field.project'], ['approved', 'hook.field.approved'],
  ['period_start', 'hook.field.start'], ['period_end', 'hook.field.end'],
];

const PRIORITY: Record<string, ServerKey> = {
  urgent: 'hook.priority.urgent', high: 'hook.priority.high', medium: 'hook.priority.medium',
  low: 'hook.priority.low', none: 'hook.priority.none',
};

/** "Priority: Urgent, Due: 31 Jan 2030" — with the value wherever the payload carries one a person can read. */
function changes(t: Say, locale: string, payload: Payload, money: (minor: unknown) => string): string {
  const changed = new Set(Array.isArray(payload.changed) ? payload.changed.map(String) : []);
  const names = (list: unknown) => parseIds(list).join(', ');
  const value = (field: string): string | null | undefined => {
    switch (field) {
      case 'title': case 'name': return null; // already the subject of the message
      case 'state_id': return payload.state_name as string | null;
      case 'priority': return t(PRIORITY[String(payload.priority)] ?? 'hook.priority.none');
      case 'assignees': return parseIds(payload.assignee_ids).map(displayName).join(', ') || '–';
      case 'labels': return names(payload.labels) || '–';
      case 'project_id': return payload.project as string | null;
      case 'approved': return money(payload.approved);
      case 'estimate': return payload.estimate == null ? '–' : String(payload.estimate);
      case 'start_date': case 'due_date': case 'end_date': case 'period_start': case 'period_end':
        return day(payload[field], locale);
      case 'target_date': return day(payload.end_date, locale);
      default: return null;
    }
  };
  return FIELDS.filter(([field]) => changed.has(field)).map(([field, label]) => {
    const now = value(field);
    return now ? `${t(label)}: ${now}` : t(label);
  }).join(', ');
}

/** A plain day as this language writes one. It is not an instant, so no zone may move it. */
function day(iso: unknown, locale: string): string {
  const at = new Date(`${String(iso ?? '')}T00:00:00Z`);
  return Number.isNaN(at.getTime()) ? '–' : new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(at);
}
