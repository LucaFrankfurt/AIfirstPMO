/**
 * *Try it*: what a rule would do to one real task, without doing it.
 *
 * The server runs the rule and takes all of it back, so this is the answer and
 * not a guess at it — and nothing is sent to anybody while it is being tried.
 */
import { useEffect, useRef, useState } from 'react';
import { sayFilters, type RuleDefinition } from '@kolibri/shared';
import { useQuery } from '../../kernel/sync/store';
import { useSession } from '../../kernel/identity/session';
import { useI18n } from '../../kernel/i18n/i18n';
import { Icon } from '../../kernel/design-system/ui/icon';
import { Button } from '../../kernel/design-system/ui/button';
import { MenuButton } from '../../kernel/design-system/ui/menu-button';
import { failure } from '../../kernel/design-system/ui/toast';
import { namesOf, recentTasks } from './mirror';
import { answered, deeds, reasons, tone } from './outcome';
import { tryOnCall, tryRule, type RuleDraft, type RunText, type Tried } from './requests';
import { useLastCall } from './samples';

/** The dot beside what did not happen: never the green one, which is for what did. */
const beside = ({ skipped, detail }: NonNullable<Tried['outcome']>): string => {
  const shade = tone(skipped, detail);
  return shade === 'ok' ? 'off' : shade;
};

export function TryIt({ draft, disabled }: { draft: RuleDraft; disabled: boolean }) {
  const { t, locale } = useI18n();
  const { workspaceId } = useSession();
  const tasks = useQuery(() => recentTasks(draft.project_id), [draft.project_id]);
  const [result, setResult] = useState<{ task: string; tried?: Tried; error?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const definition: RuleDefinition = draft.definition;
  const names = namesOf(definition);

  const run = async (id: string, label: string) => {
    setBusy(true);
    try {
      setResult({ task: label, tried: await tryRule(workspaceId, draft, id) });
    } catch (error) {
      setResult({ task: label, error: failure(error, t) });
    } finally {
      setBusy(false);
    }
  };
  const outcome = result?.tried?.outcome;
  // It is the last thing on a long sheet: an answer below the fold reads as no answer.
  const answer = useRef<HTMLDivElement>(null);
  useEffect(() => { if (result) answer.current?.scrollIntoView({ block: 'nearest' }); }, [result]);
  return (
    <div className="rule-try">
      <MenuButton
        size="sm" variant="secondary" search disabled={disabled || busy || !tasks.length} label={t('rule.tryOn')}
        items={tasks.map((task) => ({ id: task.id, label: `${task.identifier} ${task.title}`, onSelect: () => void run(task.id, `${task.identifier} ${task.title}`) }))}
      >
        <Icon name="check" size={13} /> <span>{t('rule.tryOn')}</span>
      </MenuButton>
      <span className="text-label text-muted">{t('rule.tryHint')}</span>
      {result && (
        <div className="basis-full pb-2" role="status" ref={answer}>
          <p className="m-0 mt-1 truncate font-medium">{result.task}</p>
          {result.error && <p className="m-0 text-danger">{result.error}</p>}
          {/* What stands before the clauses in the sentence, too: on their own they are half of one, in German most of all. */}
          {!!result.tried?.checks.length && <p className="m-0 mt-1 text-label text-soft">{t('rule.onlyIf')}</p>}
          {result.tried?.checks.map((group, index) => (
            <ul className="m-0 list-none p-0" key={index}>
              {index > 0 && <li className="text-label text-soft">{t('rule.or')}</li>}
              {group.map((check, i) => (
                <li className="rule-check" key={i}>
                  <span role="img" aria-label={t(check.ok ? 'rule.holds' : 'rule.holdsNot')} className={check.ok ? 'text-ok' : 'text-danger'}>
                    <Icon name={check.ok ? 'check' : 'close'} size={13} />
                  </span>
                  {sayFilters(check.filter, names, locale).join(', ')}
                </li>
              ))}
            </ul>
          ))}
          {result.tried?.asks && <p className="m-0 mt-1 text-label text-muted">{t('rule.tryAsks')}</p>}
          {outcome && (
            <ul className="m-0 mt-1 list-none p-0">
              {deeds(outcome.detail, names, t).map((line) => <li className="rule-check" key={line}><i className="rule-dot ok" />{line}</li>)}
              {outcome.skipped !== 'conditions' && reasons(outcome.skipped, outcome.detail, names, locale, t).map((line) => (
                <li className="rule-check text-soft" key={line}><i className={`rule-dot ${beside(outcome)}`} />{line}</li>
              ))}
              {outcome.skipped === 'conditions' && <li className="rule-check text-soft"><i className="rule-dot off" />{t('rule.wouldNotRun')}</li>}
            </ul>
          )}
          <Texts texts={outcome?.texts} />
        </div>
      )}
    </div>
  );
}

/** The words it would write, as whoever gets them reads them: `{days}` and `{body.…}` say nothing until they are filled in. */
function Texts({ texts }: { texts: RunText[] | undefined }) {
  const { t } = useI18n();
  return texts?.map((entry, index) => (
    <blockquote className="rule-text" key={index}>
      <span className="block text-label text-muted">{t(`rule.try.${entry.do}`)}</span>
      <span className="block">{entry.text}</span>
      {entry.more && <span className="mt-1 line-clamp-6 block text-soft">{entry.more}</span>}
    </blockquote>
  ));
}

/** The same for a rule another system sets off: on the last call that came, entry by entry. */
export function TryCall({ draft, disabled }: { draft: RuleDraft; disabled: boolean }) {
  const { t, locale } = useI18n();
  const { workspaceId } = useSession();
  const { sample } = useLastCall();
  const [result, setResult] = useState<{ calls?: Tried['calls']; error?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const names = namesOf(draft.definition);
  const run = async () => {
    setBusy(true);
    try {
      setResult({ calls: (await tryOnCall(workspaceId, draft, sample!.body)).calls ?? [] });
    } catch (error) {
      setResult({ error: failure(error, t) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="rule-try">
      <Button size="sm" disabled={disabled || busy || !sample} onClick={() => void run()}><Icon name="check" size={13} /> {t('rule.tryCall')}</Button>
      <span className="text-label text-muted">{t(sample ? 'rule.tryHint' : 'rule.tryCallNone')}</span>
      {result && (
        <div className="basis-full" role="status">
          {result.error && <p className="m-0 text-danger">{result.error}</p>}
          <ul className="m-0 mt-1 list-none p-0">
            {result.calls?.map((answer, index) => (
              <li className="rule-check" key={index}>
                <i className={`rule-dot ${tone(answer.skipped, answer.detail)}`} />
                <span className="min-w-0 flex-1">
                  {answer.title && <span className="block font-medium">{answer.title}</span>}
                  <span className={answer.skipped ? 'text-soft' : undefined}>{answered(answer, names, locale, t)}</span>
                  <Texts texts={answer.texts} />
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
