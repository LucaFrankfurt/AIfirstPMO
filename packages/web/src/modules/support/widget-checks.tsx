/**
 * A widget's test questions, asked again on a press: which answers still hold
 * after a page, the style or the model was changed, and what came where one
 * does not.
 *
 * Saves the form before it asks. The server answers with the pages and the
 * style it has, so a run beside unsaved changes would judge the widget as it
 * was — a tick for a rule nobody had asked it by yet.
 */
import { useEffect, useRef, useState } from 'react';
import { testOf, type TestResult } from '@kolibri/shared';
import { Button } from '../../kernel/design-system/ui/button';
import { Icon } from '../../kernel/design-system/ui/icon';
import { useAction } from '../../kernel/design-system/ui/toast';
import { RichText } from '../../kernel/design-system/rich-text';
import { currentLocale, useT } from '../../kernel/i18n/i18n';
import { api } from '../../kernel/sync/api';
import { flush } from '../../kernel/sync/sync';

/** Questions on their way at one time: sixty one after another are minutes, and all at once a provider refuses. */
const AT_ONCE = 3;

/** One line of a run: on its way, answered, or not asked at all because the request failed. */
interface Asked { line: string; result?: TestResult; error?: string }

export function WidgetChecks({ widgetId, lines, disabled, save }: {
  widgetId: string;
  /** The form's lines as the server will keep them. */
  lines: string[];
  disabled: boolean;
  save: () => void;
}) {
  const t = useT();
  const { run, busy } = useAction();
  const [asked, setAsked] = useState<Asked[]>([]);
  // The sheet closed ends the run: what is left would be paid for and read by nobody.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);

  const ask = () => run(async () => {
    save();
    await flush();
    setAsked(lines.map((line) => ({ line })));
    let next = 0;
    const one = async () => {
      while (open.current && next < lines.length) {
        const at = next;
        next += 1;
        const came: Partial<Asked> = await api.post<TestResult>(`/api/widgets/${widgetId}/check`, { line: lines[at] })
          .then((result) => ({ result }), (error) => ({ error: error instanceof Error ? error.message : String(error) }));
        setAsked((now) => now.map((row, index) => (index === at ? { ...row, ...came } : row)));
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, one));
  });

  const back = asked.filter((row) => row.result || row.error).length;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={disabled || busy || !lines.length} onClick={() => void ask()}>{t('widgets.testsRun')}</Button>
        <span className="text-label text-muted" role="status">
          {busy && asked.length > 0 && t('widgets.testsAsked', { done: back, all: asked.length })}
          {!busy && asked.length > 0 && t('widgets.testsHeld', { held: asked.filter((row) => row.result?.ok).length, all: asked.length })}
        </span>
      </div>
      {asked.length > 0 && (
        <ul className="m-0 list-none overflow-hidden rounded-sm border border-line p-0">
          {asked.map((row) => <li key={row.line} className="border-t border-line first:border-t-0"><Row row={row} /></li>)}
        </ul>
      )}
    </div>
  );
}

function Row({ row: { line, result, error } }: { row: Asked }) {
  const t = useT();
  const { question, wanted } = testOf(line);
  const failed = !!error || result?.ok === false;
  const head = (
    <>
      {result || error ? (
        <span role="img" aria-label={t(failed ? 'widgets.testsNot' : 'widgets.testsOk')} className={failed ? 'text-danger' : 'text-ok'}>
          <Icon name={failed ? 'close' : 'check'} size={14} />
        </span>
      ) : <span role="img" aria-label={t('widgets.testsWaiting')} className="text-muted"><Icon name="clock" size={14} /></span>}
      <span className="min-w-0 flex-1 break-words">
        {question}
        {failed && <span className="block text-muted">{error ?? t(`widgets.testMiss_${result!.why ?? 'failed'}`, { wanted })}</span>}
      </span>
    </>
  );
  const box = 'flex min-h-8 items-start gap-2 px-2.5 py-1.5 text-label [&>[role=img]]:mt-0.5 [@media(pointer:coarse)]:py-[13px]';
  if (!result) return <div className={box}>{head}</div>;
  return (
    <details className="group">
      <summary className={`${box} cursor-pointer list-none hover:bg-hover [&::-webkit-details-marker]:hidden`}>
        {head}
        <Icon name="chevronRight" size={14} className="mt-0.5 flex-none text-muted group-open:rotate-90" />
      </summary>
      <div className="border-t border-line bg-sunken px-2.5 py-2 text-label">
        {result.answer
          ? <RichText source={result.answer} tableLabel={t('insights.tableView')} copyLabel={t('action.copy')} copiedLabel={t('support.copied')} locale={currentLocale()} />
          : <p className="m-0 text-muted">{t('widgets.testsNoAnswer')}</p>}
        {result.sources.length > 0 && <p className="m-0 mt-1.5 text-caption text-muted">{t('support.sources')}: {result.sources.join(', ')}</p>}
      </div>
    </details>
  );
}
