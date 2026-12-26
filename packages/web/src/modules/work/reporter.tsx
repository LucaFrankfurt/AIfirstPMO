/**
 * Somebody outside asked for this: who, and what they have been told.
 *
 * On the task, because that is where whoever did the work is standing when it is
 * done, and one press from there is as far as anybody goes to write back. The
 * text is the server's, in the language the form was filled in; it is read over
 * and changed here, and nothing leaves until somebody presses Send.
 *
 * The report itself is synced to the members of the project it was sent to. A
 * task that has gone to another project does not take it along, so whoever
 * cannot see the report sees nothing here — the address is not theirs.
 */
import { useEffect, useState } from 'react';
import { reportOutcome, type Intake, type IntakeAnswer, type Task } from '@kolibri/shared';
import { relativeTime, shortDate } from '../../kernel/design-system/format';
import { useMinute } from '../../kernel/design-system/minute';
import { Button } from '../../kernel/design-system/ui/button';
import { Input, Textarea, formField } from '../../kernel/design-system/ui/field';
import { Icon } from '../../kernel/design-system/ui/icon';
import { Sheet } from '../../kernel/design-system/ui/sheet';
import { useAction, useToast } from '../../kernel/design-system/ui/toast';
import { useCanWrite, useMemberMap } from '../../kernel/identity/session';
import { useT, type TranslationKey } from '../../kernel/i18n/i18n';
import { api } from '../../kernel/sync/api';
import { byId, list, useQuery } from '../../kernel/sync/store';
import { pull } from '../../kernel/sync/sync';

/** Whether this server sends mail at all, asked once per page. The answer is the server's, not the workspace's. */
let mailOn: Promise<boolean> | null = null;
function useMailOn(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    mailOn ??= api.config().then((config) => !!config.mailEnabled).catch(() => { mailOn = null; return false; });
    let alive = true;
    void mailOn.then((value) => { if (alive) setOn(value); });
    return () => { alive = false; };
  }, []);
  return on;
}

export function Reporter({ task }: { task: Task }) {
  const intake = useQuery(() => list('intake', (row) => row.task_id === task.id)[0], [task.id]);
  return intake ? <Report intake={intake} task={task} /> : null;
}

function Report({ intake, task }: { intake: Intake; task: Task }) {
  useMinute();
  const t = useT();
  const canWrite = useCanWrite();
  const mail = useMailOn();
  const members = useMemberMap();
  const [writing, setWriting] = useState(false);
  const about = useQuery(
    () => reportOutcome(intake, task, byId('state', task.state_id)?.group_key, byId('project', intake.project_id)),
    [intake, task],
  );
  // Missing on a row this device had before there were any.
  const answers = intake.answers ?? [];
  const last = answers[answers.length - 1];
  const told = !!about && answers.some((answer) => answer.about === about);
  return (
    <section className="mb-[18px] flex gap-3 rounded border border-line bg-raised px-3 py-2" aria-label={t('reporter.title')}>
      <Icon name="globe" size={15} className="mt-0.5 flex-none text-muted" />
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-52 text-label">
          <div className="break-words">
            {t(intake.reporter ? 'reporter.from' : 'reporter.fromNobody', { name: intake.reporter ?? '', when: relativeTime(intake.created_at) })}
          </div>
          <div className="text-muted">
            {last
              ? t(`reporter.told.${last.about}` as TranslationKey, { by: members.get(last.by)?.name ?? t('common.someone'), when: shortDate(new Date(last.at).toISOString().slice(0, 10)) })
              : t(!intake.email ? 'reporter.noAddress' : mail ? (about ? 'reporter.notTold' : 'reporter.undecided') : 'reporter.mailOff')}
          </div>
        </div>
        {about && canWrite && mail && intake.email && (
          <Button size="sm" variant={told ? 'ghost' : 'secondary'} onClick={() => setWriting(true)}>
            <Icon name="reply" size={13} /> {t(told ? 'reporter.again' : 'reporter.answer')}
          </Button>
        )}
      </div>
      {writing && <AnswerSheet intake={intake} onClose={() => setWriting(false)} />}
    </section>
  );
}

interface Prepared { to: string; about: IntakeAnswer['about'] | null; subject: string; text: string; reply_to: string; answers: IntakeAnswer[] }

function AnswerSheet({ intake, onClose }: { intake: Intake; onClose: () => void }) {
  const t = useT();
  const toast = useToast();
  const action = useAction();
  const [ready, setReady] = useState<Prepared | null>(null);
  const [failed, setFailed] = useState('');
  const [text, setText] = useState('');

  useEffect(() => {
    let alive = true;
    api.get<Prepared>(`/api/intakes/${intake.id}/answer`)
      .then((prepared) => { if (alive) { setReady(prepared); setText(prepared.text); } })
      .catch((error: unknown) => { if (alive) setFailed(error instanceof Error ? error.message : t('common.somethingWentWrong')); });
    return () => { alive = false; };
  }, [intake.id, t]);

  const send = () => action.run(async () => {
    await api.post(`/api/intakes/${intake.id}/answer`, { text, seen: ready!.answers.length });
    await pull();
    toast(t('reporter.sent', { to: ready!.to }));
    onClose();
  });

  return (
    <Sheet
      title={t('reporter.answer')}
      onClose={onClose}
      dirty={!!ready && text !== ready.text}
      footer={
        <>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button variant="primary" disabled={!ready || !text.trim() || action.busy} onClick={() => void send()}>
            {action.busy ? t('action.working') : t('reporter.send')}
          </Button>
        </>
      }
    >
      {failed ? <p role="alert" className="m-0 text-danger">{failed}</p> : !ready ? <div className="skeleton" style={{ height: 180 }} /> : (
        <>
          <div className={formField}>
            <label htmlFor="reporter-to">{t('reporter.to')}</label>
            <Input id="reporter-to" value={ready.to} readOnly />
          </div>
          <div className={formField}>
            <label htmlFor="reporter-subject">{t('reporter.subject')}</label>
            <Input id="reporter-subject" value={ready.subject} readOnly />
          </div>
          <div className={formField}>
            <label htmlFor="reporter-text">{t('reporter.text')}</label>
            <Textarea id="reporter-text" autoFocus rows={10} maxLength={8000} value={text} onChange={(event) => setText(event.target.value)} />
            <span className="text-label text-muted">{t('reporter.hint', { address: ready.reply_to })}</span>
          </div>
        </>
      )}
    </Sheet>
  );
}
