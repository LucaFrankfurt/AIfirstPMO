/** What the rules did, and what each one said before: the log and the history. */
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Automation } from '@kolibri/shared';
import { useMinute } from '../../kernel/design-system/minute';
import { exactTime, relativeTime } from '../../kernel/design-system/format';
import { usePeople } from '../../kernel/identity/session';
import { useI18n, useT, type TranslationKey } from '../../kernel/i18n/i18n';
import { Avatar } from '../../kernel/design-system/ui/avatar';
import { Button } from '../../kernel/design-system/ui/button';
import { Sheet } from '../../kernel/design-system/ui/sheet';
import { failure, useAction, useToast } from '../../kernel/design-system/ui/toast';
import { namesOf, readRule } from './mirror';
import { deeds, reasons, tone } from './outcome';
import { backText, pausedText } from './paused';
import { restoreRule, ruleVersions, type Run, type Version } from './requests';
import { Sentence } from './sentence';

/** A list that came from the server, or why it did not. Null while it is on its way. */
export function useAnswer<T>(ask: () => Promise<T>, deps: unknown[]): { value: T | null; error: string | null; again: () => void } {
  const t = useT();
  const [state, setState] = useState<{ value: T | null; error: string | null }>({ value: null, error: null });
  const [round, setRound] = useState(0);
  useEffect(() => {
    let mine = true;
    ask().then((value) => { if (mine) setState({ value, error: null }); })
      .catch((error) => { if (mine) setState({ value: null, error: failure(error, t) }); });
    return () => { mine = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, round]);
  return { ...state, again: useCallback(() => setRound((now) => now + 1), []) };
}

/** Runs as lines. `named` says which rule each came from: a task's own log, or everybody's. */
export function Runs({ runs, named }: { runs: Run[]; named?: boolean }) {
  useMinute();
  const { t, locale } = useI18n();
  const people = usePeople();
  const names = namesOf();
  return (
    <ul className="m-0 list-none p-0">
      {runs.map((run) => {
        const actor = run.actor_id ? people.get(run.actor_id) : undefined;
        const did = deeds(run.detail, names, t);
        const why = run.hidden ? [] : reasons(run.skipped, run.detail, names, locale, t);
        const about = run.hidden ? t('rule.log.hidden') : [run.task_identifier, run.task_title ?? run.page_title].filter(Boolean).join(' ') || run.detail?.about || t('rule.log.nothing');
        return (
          <li className="rule-run" key={run.id}>
            <i className={`rule-dot ${tone(run.skipped, run.detail)}`} role="img" aria-label={t(`rule.tone.${tone(run.skipped, run.detail)}`)} />
            <span className="min-w-0 flex-1">
              {/* Wrapped, not cut: on a phone the rule's name alone used to fill the line. */}
              <span className="block break-words text-body">
                {named && <span className="font-medium">{run.rule_name ?? t('rule.log.goneRule')} · </span>}
                {run.task_id && !run.hidden ? <Link className="underline underline-offset-2" to={`/t/${run.task_id}`}>{about}</Link> : about}
              </span>
              <span className="block text-label text-soft">
                {[...did, ...why].join(' · ') || (run.created_identifier ? t('rule.did.filedAs', { identifier: run.created_identifier }) : t('rule.did.ran'))}
              </span>
            </span>
            <span className="flex flex-none items-center gap-1.5 text-caption text-muted">
              {actor && <Avatar user={actor} size={18} />}
              <time dateTime={new Date(run.created_at).toISOString()} title={exactTime(run.created_at)}>{relativeTime(run.created_at)}</time>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export function LogSheet({ title, ask, named, empty, onClose }: { title: string; ask: () => Promise<Run[]>; named?: boolean; empty: string; onClose: () => void }) {
  const t = useT();
  const { value: runs, error } = useAnswer(ask, []);
  return (
    <Sheet wide title={title} onClose={onClose}>
      <p className="mt-0 text-label text-muted">{t('rule.log.lead')}</p>
      {error && <p role="alert">{error}</p>}
      {runs && !runs.length && <p className="text-muted">{empty}</p>}
      {runs && <Runs runs={runs} named={named} />}
    </Sheet>
  );
}

export function HistorySheet({ rule, onClose }: { rule: Pick<Automation, 'id' | 'name'>; onClose: () => void }) {
  const t = useT();
  const toast = useToast();
  const { run, busy } = useAction();
  const people = usePeople();
  const { value: versions, error } = useAnswer(() => ruleVersions(rule.id), [rule.id]);
  const restore = (version: Version) => run(async () => {
    toast(backText(await restoreRule(rule.id, version.id), t));
    onClose();
  });
  return (
    <Sheet wide title={t('rule.history.title', { name: rule.name })} onClose={onClose}>
      {error && <p role="alert">{error}</p>}
      {versions && !versions.length && <p className="text-muted">{t('rule.history.empty')}</p>}
      {versions?.map((version, index) => {
        const definition = readRule(version.snapshot as Automation);
        const who = version.actor_id === 'system' ? 'Kolibri' : people.get(version.actor_id)?.name ?? t('rule.history.somebody');
        // Nobody pressed the switch: the reason comes first, and whoever's change it followed from after it.
        const why = version.what === 'off' && version.snapshot.paused_reason;
        return (
          <div className="rule-run" key={version.id}>
            <span className="min-w-0 flex-1">
              <span className="block text-body">
                {why ? pausedText(why, t).text : t(version.what === 'restored' ? 'rule.history.back' : `rule.history.${version.what}` as TranslationKey, { name: who })}
                {version.via === 'assistant' && <span className="text-soft"> {t('rule.history.viaAssistant')}</span>}
              </span>
              {why && version.actor_id !== 'system' && <span className="block text-label text-soft">{t('rule.history.after', { name: who })}</span>}
              {definition && <Sentence className="block text-label text-soft" definition={definition} name={String(version.snapshot.name ?? '')} />}
            </span>
            <span className="flex-none text-caption text-muted" title={exactTime(version.created_at)}>{relativeTime(version.created_at)}</span>
            {index > 0 && definition && version.what !== 'deleted' && (
              <Button size="sm" disabled={busy} onClick={() => void restore(version)}>{t('rule.history.restore')}</Button>
            )}
          </div>
        );
      })}
    </Sheet>
  );
}
