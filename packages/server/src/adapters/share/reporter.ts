/**
 * Writing back to somebody who reported something from outside.
 *
 * The form asked for an address for as long as there has been a form, and
 * nothing ever used it: a reporter was told somebody would look and never
 * heard what came of it. A person can answer now, from the task it became,
 * with a text that is already written — in the language the form was in, which
 * is usually not a question whoever presses the button can answer.
 *
 * Always a person, each time. Nothing here is called by a rule, by the clock or
 * by an assistant, and the address is the one stored with the report and never
 * one out of a message: a form anybody can fill in with anybody's address must
 * not be a way to have this server write to strangers.
 */
import { reportOutcome, type Intake, type IntakeAnswer, type Project, type StateGroup, type Task } from '@kolibri/shared';
import { get, tx, type Row } from '../../kernel/platform/db/index.ts';
import { env } from '../../kernel/platform/env.ts';
import { badRequest, HttpError } from '../../kernel/platform/http.ts';
import { defaultLocale, isLocale, translate, type Locale } from '../../kernel/i18n/i18n.ts';
import { isEmailAddress } from '../../kernel/mail/address.ts';
import { serverClock } from '../../kernel/write-path/bootstrap.ts';
import { displayName, recordLine, serialize, writeEntity } from '../../kernel/write-path/repo.ts';
import { queueMail } from '../mail/mail.ts';

export interface Prepared {
  to: string;
  /** What it tells them; null while nothing has been decided yet. */
  about: IntakeAnswer['about'] | null;
  subject: string;
  text: string;
  /** Where an answer to this mail goes, so whoever sends it knows whether they will see one. */
  reply_to: string;
  answers: IntakeAnswer[];
}

/** Why nothing can be sent, as a refusal with a code; undefined when it can. */
function refusal(intake: Row): HttpError | undefined {
  if (!env.mailEnabled) return new HttpError(400, 'This server does not send mail', 'mail_off');
  if (!isEmailAddress(String(intake.email ?? ''))) return new HttpError(400, 'No usable address was left with this report', 'no_address');
  return undefined;
}

const answersOf = (intake: Row): IntakeAnswer[] => (serialize('intake', intake) as unknown as Intake).answers ?? [];

/** The mail as it would be sent, for whoever is about to read it over. */
export function prepareAnswer(intake: Row, userId: string): Prepared {
  const refused = refusal(intake);
  if (refused) throw refused;
  const task = get<Row>(`SELECT * FROM tasks WHERE id = ?`, intake.task_id);
  const about = reportOutcome(
    intake as unknown as Intake, task as unknown as Task | undefined,
    get<Row>(`SELECT group_key FROM states WHERE id = ?`, task?.state_id)?.group_key as StateGroup | undefined,
    get<Row>(`SELECT arrival_state_id FROM projects WHERE id = ?`, intake.project_id) as unknown as Project | undefined,
  );
  const locale: Locale = isLocale(intake.locale) ? intake.locale : defaultLocale();
  const vars = { title: String(intake.title), name: String(intake.reporter ?? '') };
  const project = get<Row>(`SELECT name FROM projects WHERE id = ?`, intake.project_id)?.name;
  return {
    to: String(intake.email), about, reply_to: env.mail.replyTo || env.mail.from, answers: answersOf(intake),
    // Theirs, not the task's: the team has usually renamed it, and this is the line they typed.
    subject: translate(locale, 'reporter.subject', vars),
    text: about ? [
      translate(locale, vars.name ? 'reporter.hello' : 'reporter.helloNobody', vars), '',
      translate(locale, `reporter.${about}`, vars), '',
      translate(locale, 'reporter.bye'),
      [displayName(userId), project].filter(Boolean).join(', '),
    ].join('\n') : '',
  };
}

/** Longer than anybody writes by hand, shorter than a mail somebody pasted a log into. */
const TEXT_MAX = 8000;

/**
 * Send it, and write down that it was sent: with the report, and on the task.
 *
 * `seen` is how many answers there were when whoever sends this looked. Two
 * colleagues who both have the sheet open would otherwise write to the same
 * person, and say two different things.
 */
export function sendAnswer(intake: Row, userId: string, given: unknown, seen?: unknown): Intake {
  const { to, subject, about, answers } = prepareAnswer(intake, userId);
  if (typeof seen === 'number' && seen < answers.length) {
    throw new HttpError(409, 'Somebody has written to this person in the meantime. Look at what was sent first', 'answered_meanwhile');
  }
  if (!about) throw badRequest('Nothing has been decided about this report yet');
  const text = String(given ?? '').trim();
  if (!text) throw badRequest('An answer needs some words in it');
  if (text.length > TEXT_MAX) throw badRequest(`An answer may be ${TEXT_MAX} characters long`);
  return tx(() => {
    if (!queueMail({ to, workspaceId: String(intake.workspace_id), kind: 'intake', subject, text })) {
      throw new HttpError(400, 'Mail to that address has bounced before, so it is not written to again', 'address_refused');
    }
    const opts = { workspaceId: String(intake.workspace_id), actorId: userId, hlc: serverClock.now(), system: true };
    const { row } = writeEntity('intake', String(intake.id), {
      answers: [...answers, { at: Date.now(), by: userId, about, text } satisfies IntakeAnswer],
    }, opts);
    const task = get<Row>(`SELECT * FROM tasks WHERE id = ?`, intake.task_id);
    // That it was done, and not to whom: the task may be read where the report may not.
    if (task) recordLine('task', task, 'updated', 'reporter', null, about, opts);
    return serialize('intake', row) as unknown as Intake;
  });
}
