/**
 * The parts of a webhook's card that are asked for rather than synced: the
 * receiver's key, a new address, and what arrived.
 *
 * All three are an administrator's, and none of them is on a device: a key is
 * written and never read back, an address is handed over once, and a call may
 * hold whatever another system knows.
 */
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import type { HookResult, Webhook } from '@kolibri/shared';
import { api } from '../../kernel/sync/api';
import { addressOf } from '../../kernel/sync/server';
import { pull } from '../../kernel/sync/sync';
import { exactTime, relativeTime } from '../../kernel/design-system/format';
import { useMinute } from '../../kernel/design-system/minute';
import { useI18n, useT } from '../../kernel/i18n/i18n';
import { Button } from '../../kernel/design-system/ui/button';
import { Input, formField } from '../../kernel/design-system/ui/field';
import { cn } from '../../kernel/design-system/cn';
import { Icon } from '../../kernel/design-system/ui/icon';
import { useConfirm } from '../../kernel/design-system/ui/sheet';
import { useAction, useToast } from '../../kernel/design-system/ui/toast';
import { namesOf } from '../../modules/automation/mirror';
import { answered, tone } from '../../modules/automation/outcome';
import type { CallAnswer } from '../../modules/automation/requests';
import { arrivalWords } from './arrival';

export interface HookSecret { secret: string; url: string | null }

/**
 * With its host. A server nobody has told its own address answers with a path
 * alone, and what is copied here is entered somewhere that cannot complete it.
 */
export const whole = (found: HookSecret): HookSecret => ({ ...found, url: found.url && addressOf(found.url) });

/* --------------------------------------------------------------------- key */

export function HookKey({ hook }: { hook: Webhook }) {
  const t = useT();
  const toast = useToast();
  const { run, busy } = useAction();
  const { confirm, dialog } = useConfirm();
  const [form, setForm] = useState<{ header: string; value: string } | null>(null);
  // Missing on a row this device had before hooks could carry one.
  const header = hook.auth_header ?? null;

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!form?.header.trim() || !form.value.trim()) return;
    void run(async () => {
      await api.put(`/api/webhooks/${hook.id}/key`, form);
      setForm(null);
      toast(t('hooks.keySaved'));
      await pull();
    });
  };
  const clear = async () => {
    if (!await confirm(t('hooks.keyRemoveAsk'), t('hooks.remove'))) return;
    void run(async () => {
      await api.delete(`/api/webhooks/${hook.id}/key`);
      toast(t('hooks.keyRemoved'));
      await pull();
    });
  };

  return (
    <div className="mb-1.5">
      <span className="block text-label text-muted">{t('hooks.key')}</span>
      <div className="flex min-h-9 flex-wrap items-center gap-2 text-label">
        {header && <span className="inline-flex min-w-0 items-center gap-1.5"><Icon name="secret" size={13} /> <span className="min-w-0 break-words">{t('hooks.keySet', { header })}</span></span>}
        {!form && <Button size="sm" onClick={() => setForm({ header: header ?? 'Authorization', value: '' })}>{t(header ? 'hooks.keyReplace' : 'hooks.keyAdd')}</Button>}
        {header && !form && <Button variant="ghost" size="sm" disabled={busy} onClick={() => void clear()}>{t('hooks.remove')}</Button>}
      </div>
      {form && (
        <form className="mt-1.5 grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] items-end gap-2" onSubmit={save}>
          <label className={cn(formField, 'mb-0')}>
            <span className="text-label text-soft">{t('hooks.keyHeader')}</span>
            <Input value={form.header} autoComplete="off" onChange={(event) => setForm({ ...form, header: event.target.value })} />
          </label>
          <label className={cn(formField, 'mb-0')}>
            <span className="text-label text-soft">{t('hooks.keyValue')}</span>
            {/* `new-password`, or the browser offers the one for this very site. */}
            <Input
              type="password" autoFocus autoComplete="new-password" placeholder={/^authorization$/i.test(form.header.trim()) ? 'Bearer …' : undefined}
              value={form.value} onChange={(event) => setForm({ ...form, value: event.target.value })}
            />
          </label>
          <span className="flex h-9 items-center gap-2">
            <Button type="submit" variant="primary" size="sm" disabled={busy || !form.header.trim() || !form.value.trim()}>{t('action.save')}</Button>
            <Button size="sm" onClick={() => setForm(null)}>{t('action.cancel')}</Button>
          </span>
          <p className="col-span-full m-0 text-label text-muted">{t('hooks.keyHint')}</p>
        </form>
      )}
      {dialog}
    </div>
  );
}

/* ----------------------------------------------------------------- renewing */

/**
 * A new address, or a new signing secret.
 *
 * Said before it is done and again after: the old one is dead the moment this
 * is pressed, and whatever used it is cut off until somebody goes there and
 * enters the new one. The new one is on the clipboard for exactly that.
 */
export function RenewAddress({ hook, onRenewed }: { hook: Webhook; onRenewed: (secret: HookSecret) => void }) {
  const t = useT();
  const toast = useToast();
  const { run, busy } = useAction();
  const { confirm, dialog } = useConfirm();
  const inbound = hook.direction === 'in';
  const renew = async () => {
    const ask = inbound ? t('hooks.renewAsk', { name: hook.name || t('hooks.inUrl') }) : t('hooks.renewSecretAsk');
    if (!await confirm(ask, t(inbound ? 'hooks.renew' : 'hooks.renewSecret'))) return;
    void run(async () => {
      const fresh = whole(await api.post<HookSecret>(`/api/webhooks/${hook.id}/renew`, {}));
      onRenewed(fresh);
      void navigator.clipboard?.writeText(fresh.url ?? fresh.secret);
      toast(t(inbound ? 'hooks.renewed' : 'hooks.renewedSecret'));
    });
  };
  return (
    <>
      <Button size="sm" disabled={busy} onClick={() => void renew()}><Icon name="refresh" size={13} /> {t(inbound ? 'hooks.renew' : 'hooks.renewSecret')}</Button>
      {dialog}
    </>
  );
}

/* ------------------------------------------------------------- what arrived */

interface NamedTask { id: string; identifier: string; title: string }

interface Arrival {
  id: string;
  received_at: number;
  event: string | null;
  result: HookResult;
  /** Answers the line has no room for. */
  more: number;
  answers: (CallAnswer & { rule: string | null; name: string | null; hidden: boolean; task?: NamedTask | null; created?: NamedTask | null })[];
}

/** Drawn at a time. A busy hook has a fortnight of calls, and whoever looks wants the ones on top. */
const AT_ONCE = 50;

/** Every call this address received in the last fortnight, each with the rules that wait on it and what they made of it. */
export function Calls({ hookId }: { hookId: string }) {
  useMinute(); // re-reads the ages below once a minute — `design-system/minute.ts`
  const t = useT();
  const [open, setOpen] = useState(false);
  const [calls, setCalls] = useState<Arrival[] | null>(null);
  const [shown, setShown] = useState(AT_ONCE);
  const { run, busy } = useAction();
  const load = () => run(async () => setCalls((await api.get<{ calls: Arrival[] }>(`/api/webhooks/${hookId}/calls`)).calls));
  return (
    <div className="mt-1.5">
      <div className="flex items-center gap-1">
        <Button
          variant="ghost" size="sm" aria-expanded={open}
          onClick={() => { setOpen(!open); if (!open) void load(); }}
        >
          <Icon name={open ? 'chevronDown' : 'chevronRight'} size={13} /> {t('hooks.calls')}
        </Button>
        {open && <Button variant="ghost" size="sm" disabled={busy} onClick={() => void load()}><Icon name="refresh" size={13} /> {t('rule.call.again')}</Button>}
      </div>
      {open && calls && (
        <ul className="m-0 mt-1 max-h-96 list-none overflow-auto p-0">
          {!calls.length && <li className="text-caption text-muted">{t('hooks.callsEmpty')}</li>}
          {calls.slice(0, shown).map((call) => <CallLine key={call.id} call={call} />)}
          {calls.length > shown && (
            <li className="pt-1.5"><Button variant="ghost" size="sm" onClick={() => setShown(shown + AT_ONCE)}>{t('common.more')}</Button></li>
          )}
        </ul>
      )}
    </div>
  );
}

function CallLine({ call }: { call: Arrival }) {
  const { t, locale } = useI18n();
  const names = namesOf();
  const { result, answers } = call;
  // The rules speak for themselves below; this is the half that reads commits.
  const commits = result.linked || result.closed || result.held || result.outcome === 'repeat' || result.outcome === 'no-task'
    ? arrivalWords({ ...result, rules: 0, asked: 0 }, t).join(', ') : '';
  return (
    <li className="border-0 border-t border-solid border-line py-1.5 text-caption first:border-t-0">
      <span className="flex items-baseline gap-2">
        <strong className="min-w-0 flex-1 truncate font-medium">{call.event ?? t('hooks.callPlain')}</strong>
        <time className="flex-none text-muted" dateTime={new Date(call.received_at).toISOString()} title={exactTime(call.received_at)}>{relativeTime(call.received_at)}</time>
      </span>
      {commits && <span className="block text-soft">{commits}</span>}
      {!commits && !answers.length && <span className="block text-muted">{t('hooks.callNobody')}</span>}
      {answers.map((answer, index) => {
        const about = answer.task ?? answer.created;
        return (
          <span className="rule-check compact" key={index}>
            <i className={`rule-dot ${tone(answer.skipped, answer.detail)}`} role="img" aria-label={t(`rule.tone.${tone(answer.skipped, answer.detail)}`)} />
            <span className="min-w-0 break-words">
              <span className="font-medium">{answer.hidden ? t('rule.log.hidden') : answer.name}</span>
              {!answer.hidden && about && <> · <Link className="underline underline-offset-2" to={`/t/${about.id}`}>{about.identifier} {about.title}</Link></>}
              {!answer.hidden && <span className="text-soft"> · {answered(answer, names, locale, t)}</span>}
            </span>
          </span>
        );
      })}
      {call.more > 0 && <span className="block text-muted">{t('hooks.callMore', { count: call.more })}</span>}
    </li>
  );
}
