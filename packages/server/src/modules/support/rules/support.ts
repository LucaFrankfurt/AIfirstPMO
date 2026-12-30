/**
 * The rules a widget, a conversation and a support message live by.
 *
 * A widget is an admin's, because it decides who outside the workspace may
 * write into it. A conversation is opened only by a visitor, through the
 * widget's routes; members can assign it, resolve it and mark it read, and
 * that is all. A message from a member is written through sync like any other
 * row, and who wrote it is the server's to say.
 */
import {
  ASSISTANT_STYLE_MAX, SUPPORT_MESSAGE_MAX, WAIT_FORGOTTEN_MS, WIDGET_HOURS_CHARS, awaitsReply, cleanAppActions, cleanAppScreens, cleanContextFields, cleanTerms, cleanOrigins, cleanQuestions, cleanTestQuestions, isWidgetAssistant, isWidgetColor, isWidgetIdentity,
  timestampOf, visitorLabel, waitingSince, type Conversation, type ConversationFile, type RuleMoment,
} from '@kolibri/shared';
import { all, get, type Row } from '../../../kernel/platform/db/index.ts';
import { hasFeature } from '../../../kernel/platform/features.ts';
import { badRequest, forbidden } from '../../../kernel/platform/http.ts';
import { token } from '../../../kernel/platform/ids.ts';
import { happened, onRecall, raise, type Moment } from '../../../kernel/write-path/moments.ts';
import {
  canSeeProject, isWorkspaceAdmin, parseIds, writeEntity, type EntityRule, type WriteOpts,
} from '../../../kernel/write-path/repo.ts';
import { parseFiles, sealWidgetSecret } from '../support.ts';

function requireSupport(workspaceId: string): void {
  if (!hasFeature(workspaceId, 'support')) throw badRequest('Support is switched off for this workspace');
}

function guardWidget(values: Record<string, unknown>, existing: Row | undefined, opts: WriteOpts): void {
  if (!isWorkspaceAdmin(opts.workspaceId, opts.actorId)) {
    throw forbidden('Widgets are set up by an administrator of the workspace');
  }
  requireSupport(opts.workspaceId);
  if (!existing && !values.project_id) throw badRequest('A widget belongs to a project');
}

function guardConversation(values: Record<string, unknown>, existing: Row | undefined, opts: WriteOpts): void {
  if (!existing) throw forbidden('A conversation is opened by a visitor, not by a member');
  requireSupport(opts.workspaceId);
  /*
   * Given to somebody who can see it, or to nobody. `teamOf` tells only people
   * who can see the project, so an assignee who cannot was a conversation that
   * told nobody at all: measured, a visitor's next line woke nobody. The MCP
   * tool already refused this; the screen and a sync push did not.
   */
  if (values.assignee_id != null && values.assignee_id !== '' && values.assignee_id !== existing.assignee_id
    && !canSeeProject(String(values.assignee_id), String(existing.project_id))) {
    throw badRequest('That person cannot see this conversation\'s project');
  }
}

function guardMessage(values: Record<string, unknown>, existing: Row | undefined, opts: WriteOpts): void {
  requireSupport(opts.workspaceId);
  if (existing) {
    // Editing and deleting are the writer's, as in chat. A visitor's words are
    // nobody's to rewrite.
    if (existing.author !== 'agent' || existing.author_id !== opts.actorId) {
      throw forbidden('Only the person who wrote a message may change it');
    }
    return;
  }
  const conversation = get<Row>(
    `SELECT project_id FROM conversations WHERE id = ? AND deleted_at IS NULL`,
    values.conversation_id,
  );
  if (!conversation) throw badRequest('No such conversation');
  if (!canSeeProject(opts.actorId, String(conversation.project_id))) throw forbidden('That project is private');
}

function applyWidgetInvariants(values: Record<string, unknown>, forced: Record<string, unknown>): void {
  const settle = (field: string, value: unknown) => { values[field] = value; forced[field] = value; };
  if (values.origins !== undefined) {
    const encoded = JSON.stringify(cleanOrigins(parseList(values.origins)));
    if (encoded !== values.origins) settle('origins', encoded);
  }
  if (values.agents !== undefined) {
    const encoded = JSON.stringify(parseIds(values.agents));
    if (encoded !== values.agents) settle('agents', encoded);
  }
  if (values.identity !== undefined && !isWidgetIdentity(values.identity)) settle('identity', 'signed');
  if (values.assistant !== undefined && !isWidgetAssistant(values.assistant)) settle('assistant', 'off');
  if (values.knowledge !== undefined) {
    const encoded = JSON.stringify(parseIds(parseList(values.knowledge)).slice(0, 20));
    if (encoded !== values.knowledge) settle('knowledge', encoded);
  }
  if (values.app_screens !== undefined) {
    const encoded = JSON.stringify(cleanAppScreens(parseList(values.app_screens)));
    if (encoded !== values.app_screens) settle('app_screens', encoded);
  }
  if (values.app_actions !== undefined) {
    const encoded = JSON.stringify(cleanAppActions(parseList(values.app_actions)));
    if (encoded !== values.app_actions) settle('app_actions', encoded);
  }
  if (values.terms !== undefined) {
    const encoded = JSON.stringify(cleanTerms(parseList(values.terms)));
    if (encoded !== values.terms) settle('terms', encoded);
  }
  if (values.context_fields !== undefined) {
    const encoded = JSON.stringify(cleanContextFields(parseList(values.context_fields)));
    if (encoded !== values.context_fields) settle('context_fields', encoded);
  }
  for (const flag of ['knowledge_subpages', 'show_team']) {
    if (values[flag] === undefined) continue;
    const on = values[flag] === true || Number(values[flag]) === 1 ? 1 : 0;
    if (on !== values[flag]) settle(flag, on);
  }
  if (values.questions !== undefined) {
    const encoded = JSON.stringify(cleanQuestions(parseList(values.questions)));
    if (encoded !== values.questions) settle('questions', encoded);
  }
  if (values.test_questions !== undefined) {
    const encoded = JSON.stringify(cleanTestQuestions(parseList(values.test_questions)));
    if (encoded !== values.test_questions) settle('test_questions', encoded);
  }
  if (values.hours !== undefined) {
    const hours = typeof values.hours === 'string' ? values.hours.replace(/\s+/g, ' ').trim().slice(0, WIDGET_HOURS_CHARS) : '';
    if ((hours || null) !== values.hours) settle('hours', hours || null);
  }
  if (values.assistant_budget !== undefined) {
    const budget = Math.round(Number(values.assistant_budget));
    const clamped = Number.isFinite(budget) ? Math.min(10_000, Math.max(0, budget)) : 50;
    if (clamped !== values.assistant_budget) settle('assistant_budget', clamped);
  }
  if (values.color !== undefined && values.color !== null && !isWidgetColor(values.color)) settle('color', null);
  if (typeof values.name === 'string' && values.name.trim() !== values.name) settle('name', values.name.trim());
  if (typeof values.greeting === 'string' && values.greeting.length > 500) settle('greeting', values.greeting.slice(0, 500));
  if (values.assistant_style !== undefined) {
    // Empty is none, so the prompt says nothing rather than an empty heading.
    const style = typeof values.assistant_style === 'string' ? values.assistant_style.trim().slice(0, ASSISTANT_STYLE_MAX) : '';
    if ((style || null) !== values.assistant_style) settle('assistant_style', style || null);
  }
  if (values.reply_to !== undefined) {
    const address = typeof values.reply_to === 'string' ? values.reply_to.trim().toLowerCase() : '';
    const valid = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(address);
    if ((valid ? address : null) !== values.reply_to) settle('reply_to', valid ? address : null);
  }
}

/** A stored JSON list, or a list, or a string of them: the three ways a list of sites arrives. */
function parseList(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/**
 * Files a member attaches must already be stored in this workspace.
 *
 * The bytes go up through the ordinary upload route first; what arrives here
 * is a reference. One to a hash this workspace has never stored would let a
 * member hand a visitor any file on the instance by guessing its hash.
 */
function ownFiles(workspaceId: string, value: unknown): ConversationFile[] {
  return parseFiles(value)
    .filter((file) => file && typeof file.hash === 'string')
    .filter((file) => !!get(`SELECT 1 FROM files WHERE hash = ? AND workspace_id = ?`, file.hash, workspaceId))
    .slice(0, 10)
    .map((file) => ({
      hash: file.hash,
      name: String(file.name ?? 'file').slice(0, 180),
      type: String(file.type ?? 'application/octet-stream'),
      size: Number(file.size) || 0,
      width: file.width ?? null,
      height: file.height ?? null,
    }));
}

/**
 * A chat opened, given to somebody, or over — for the rules that wait for it.
 *
 * Opened is its first line and not its row: every visitor who opens a widget
 * makes a row before saying a word, and the team is not shown those either.
 */
function raiseMoment(moment: RuleMoment, conversation: Row, details: string | null, opts: WriteOpts): void {
  if (happened(opts)) raise(moment, momentOf(conversation, details, opts));
}

function momentOf(conversation: Row, details: string | null, { cause, actorId }: Pick<WriteOpts, 'cause' | 'actorId'>): Moment {
  const byVisitor = cause?.door === 'visitor';
  const name = visitorLabel(conversation as Conversation);
  return {
    workspaceId: String(conversation.workspace_id), projectId: String(conversation.project_id),
    // The widget writes under its maker's name, who has done nothing.
    actorId: byVisitor ? '' : actorId, actorName: byVisitor ? name : undefined, cause,
    title: name, url: `/support/${conversation.id}`, details, subject: conversation,
  };
}

/** How soon after resolving a conversation opening it again is taking that back. Chosen, not measured. */
const UNDONE_MS = 3_600_000;

/**
 * Since when the team is waited for, once this line is written.
 *
 * It begins with a visitor's first line nobody has answered and ends with a
 * person's, or with an answer of the assistant's where no person had been asked
 * for. A line in between moves nothing: a visitor who writes "Hello?" every few
 * hours has waited since the first of them. One that nobody ended in a week was
 * forgotten, and what the visitor writes after it is a new question.
 *
 * A conversation from before the column waits since the times it has, as the
 * inbox reads it (`waitingSince`): "Hello?" does not start that one again either.
 */
function waitAfter(line: Row, conversation: Row): number | null {
  const at = Number(line.created_at);
  const before = conversation as unknown as Conversation;
  const since = awaitsReply(before) ? waitingSince(before) : null;
  if (line.author === 'agent') return null;
  if (line.author === 'visitor') return since !== null && at - since < WAIT_FORGOTTEN_MS ? since : at;
  const asked = conversation.handover_by === 'model' || conversation.handover_by === 'visitor';
  return line.handover || asked ? since ?? at : null;
}

/** For a rule that could not take them all at once. One that is over by then was not opened as far as anybody waiting is concerned. */
export const installSupportRecall = (): void => onRecall('support_opened', (id) => {
  const conversation = get<Row>(`SELECT * FROM conversations WHERE id = ? AND status <> 'resolved' AND deleted_at IS NULL`, id);
  return conversation ? momentOf(conversation, firstLine(id), { actorId: '', cause: { door: 'visitor' } }) : null;
});

/** What the visitor first wrote: the most a chat has by way of a summary. */
const firstLine = (conversationId: unknown): string | null => (get<Row>(
  `SELECT body FROM conversation_messages WHERE conversation_id = ? AND author = 'visitor' AND deleted_at IS NULL AND body <> ''
    ORDER BY created_at, rowid LIMIT 1`, conversationId,
)?.body as string | undefined) ?? null;

export const supportRules = {
  entities: ['widget', 'conversation', 'conversationMessage'] as const,

  defaults(entity, id, values, opts, setForced) {
    if (entity === 'widget') {
      // Minted here, never taken from a client: a secret somebody chose is a
      // secret somebody else can guess. Sealed, so a copied backup is not a
      // pen that signs any visitor in as any customer.
      setForced('secret', sealWidgetSecret(token(32)));
      if (!values.created_by) setForced('created_by', opts.actorId);
      if (!values.identity) setForced('identity', 'signed');
    }
    if (entity === 'conversationMessage' && !opts.system) {
      setForced('author', 'agent');
      setForced('author_id', opts.actorId);
    }
  },

  guards(entity, id, values, existing, opts) {
    if (entity === 'widget') guardWidget(values, existing, opts);
    if (entity === 'conversation') guardConversation(values, existing, opts);
    if (entity === 'conversationMessage') guardMessage(values, existing, opts);
  },

  invariants(entity, id, values, existing, forced, opts) {
    if (entity === 'widget') applyWidgetInvariants(values, forced);
    if (entity === 'conversation') {
      if (values.status !== undefined && values.status !== 'open' && values.status !== 'resolved') {
        values.status = 'open';
        forced.status = 'open';
      }
      if (existing && values.status !== undefined && values.status !== existing.status) {
        const by = values.status === 'open' ? null : opts.system ? values.resolved_by ?? 'member' : 'member';
        values.resolved_by = by;
        forced.resolved_by = by;
      }
      // Opened again by a member, whoever still waits does so from now: the days
      // it lay resolved were no wait, and the old one would be told of as if they
      // had been. Undone within the hour it was a slip, and the wait goes on.
      if (existing?.status === 'resolved' && values.status === 'open' && values.waiting_since === undefined) {
        const waits = awaitsReply({ ...existing, ...values } as unknown as Conversation);
        const resolvedAt = timestampOf(String((JSON.parse(String(existing.clocks ?? '{}')) as Record<string, string>).status ?? ''));
        if (!waits || Date.now() - resolvedAt > UNDONE_MS) {
          values.waiting_since = waits ? Date.now() : null;
          forced.waiting_since = values.waiting_since;
        }
      }
    }
    if (entity === 'conversationMessage') {
      if (typeof values.body === 'string' && values.body.length > SUPPORT_MESSAGE_MAX) {
        values.body = values.body.slice(0, SUPPORT_MESSAGE_MAX);
        forced.body = values.body;
      }
      if (values.files !== undefined && !opts.system) {
        const files = JSON.stringify(ownFiles(opts.workspaceId, values.files));
        values.files = files;
        forced.files = files;
      }
    }
  },

  effects(entity, row, before, changed, opts) {
    if (entity === 'conversation' && row.deleted_at && !before?.deleted_at) {
      /*
       * A deleted conversation takes its lines with it, as tombstones of their
       * own. (Its visitor does not find it again: the session lookup skips
       * deleted rows, and they start a new one.)
       *
       * Hidden is not gone: the pull already stopped sending a deleted
       * conversation's lines, but they stayed live rows — on every device that
       * had them, and in the database after the trash was emptied, because
       * emptying takes tombstones and these were never made into any. A
       * customer's name and words outliving "delete" is the failure this is.
       * Written through the write path so devices hear it and the trash finds
       * them; `restore` below takes back exactly these and no others.
       */
      for (const line of all<Row>(
        `SELECT id FROM conversation_messages WHERE conversation_id = ? AND deleted_at IS NULL`, row.id,
      )) {
        writeEntity('conversationMessage', String(line.id), {}, { ...opts, system: true, op: 'delete' });
      }
      return;
    }
    if (entity === 'conversation' && !row.deleted_at && before?.deleted_at) {
      // Put back from the trash: the lines deleted with it come back with it.
      // A line somebody deleted on its own before that stays deleted — its
      // tombstone is older than the conversation's.
      for (const line of all<Row>(
        `SELECT id FROM conversation_messages WHERE conversation_id = ? AND deleted_at >= ?`, row.id, before.deleted_at,
      )) {
        writeEntity('conversationMessage', String(line.id), {}, { ...opts, system: true });
      }
      return;
    }
    if (entity === 'conversation' && before && !row.deleted_at) {
      if (row.assignee_id && row.assignee_id !== before.assignee_id) raiseMoment('support_assigned', row, firstLine(row.id), opts);
      // An empty one that is closed was never a chat; see `raiseMoment`.
      if (row.status === 'resolved' && before.status !== 'resolved' && row.last_message_at) raiseMoment('support_resolved', row, firstLine(row.id), opts);
    }
    if (entity !== 'conversationMessage' || before || row.deleted_at) return;
    // The conversation carries its latest message so the inbox can sort and
    // badge without reading every thread. Anybody writing into a resolved
    // conversation reopens it — the visitor with a new question, or a member
    // with an answer that is not finished business until somebody says so; a
    // member answering has, by answering, read it.
    const conversation = get<Row>(`SELECT * FROM conversations WHERE id = ?`, row.conversation_id);
    if (!conversation) return;
    const at = Number(row.created_at);
    const patch: Record<string, unknown> = { last_message_at: at, last_author: row.author };
    if ((row.author === 'visitor' || row.author === 'agent') && conversation.status === 'resolved') patch.status = 'open';
    patch.waiting_since = waitAfter(row, conversation);
    // A person answering takes the conversation over: the model goes quiet —
    // including where a person had been asked for and it had gone on answering.
    if (row.author === 'agent') {
      patch.agent_read_at = at;
      if (!conversation.handover_at) patch.handover_at = at;
      if (conversation.handover_by !== 'member') patch.handover_by = 'member';
    }
    const { row: now } = writeEntity('conversation', String(conversation.id), patch, { ...opts, system: true });
    if (row.author === 'visitor' && !conversation.last_message_at) raiseMoment('support_opened', now, String(row.body ?? ''), opts);
  },
} satisfies EntityRule;
