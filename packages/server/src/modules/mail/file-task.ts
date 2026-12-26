/**
 * A message becomes work.
 *
 * One function, because two doors ask for the same thing: *Make a task* on the
 * screen and `file_mail_as_task` over MCP. It writes to Kolibri and never to
 * the mail server, which nothing in this module can.
 *
 * The attachments stay where they are — the bytes are on the mail server, not
 * here — and are named, so whoever has the task knows to open the message.
 */
import { get, type Row } from '../../kernel/platform/db/index.ts';
import { badRequest } from '../../kernel/platform/http.ts';
import { uid } from '../../kernel/platform/ids.ts';
import { translatorFor } from '../../kernel/i18n/i18n.ts';
import { canSeeProject, quote, writeEntity, type WriteOpts } from '../../kernel/write-path/repo.ts';
import { attachmentsOf } from './store.ts';

export interface MailTask {
  projectId: string;
  title?: string | null;
  assignees?: string[];
  priority?: string;
  dueDate?: string | null;
}

/** How much of the message the description quotes. */
const QUOTE_MAX = 4000;

export function fileMailAsTask(message: Row, input: MailTask, opts: WriteOpts): Row {
  if (!get(`SELECT 1 FROM states WHERE project_id = ? AND deleted_at IS NULL`, input.projectId)) {
    throw badRequest('That project has no states yet');
  }
  const t = translatorFor(opts.actorId);
  const files = (attachmentsOf([String(message.id)]).get(String(message.id)) ?? []).map((file) => String(file.filename)).filter(Boolean);
  // Quoted, and not only linked to: a link is good for as long as the mailbox
  // is connected, and why somebody filed this is usually in the first paragraph.
  const description = [
    [
      `${t('mailTask.from')}: ${message.from_name ? `${message.from_name} <${message.from_address}>` : message.from_address}`,
      `${t('mailTask.mailbox')}: ${message.mailbox_address}`,
      `${t('mailTask.sent')}: ${new Date(Number(message.sent_at ?? 0)).toISOString().slice(0, 10)}`,
      ...(files.length ? [`${t('mailTask.files')}: ${files.join(', ')}`] : []),
      `[${t('mailTask.open')}](/mail?open=${message.id})`,
    ].join('  \n'),
    // Its lines stay lines. In a description one line break is a space, and a
    // greeting with the name under it would run into one.
    String(message.body || message.snippet || '').slice(0, QUOTE_MAX).replace(/(\S)[ \t]*\r?\n(?=[^\r\n])/g, '$1  \n'),
  ].join('\n\n');
  return writeEntity('task', uid(), {
    project_id: input.projectId,
    title: (String(input.title ?? '').trim() || String(message.subject ?? '').trim() || t('mailTask.untitled')).slice(0, 500),
    // A sender's words: a handle in them is not one of ours.
    description: quote(opts.workspaceId, description),
    priority: input.priority ?? 'none',
    due_date: input.dueDate ?? null,
    // Nobody is given work they cannot open.
    assignees: (input.assignees ?? []).filter((id) => canSeeProject(id, input.projectId)),
  }, opts).row;
}
