/**
 * What a widget's model used, where whoever pays the key looks: under the
 * assistant's settings, today and over thirty days.
 *
 * It was MCP's alone (`list_widgets`), so a question the screen raises —
 * "what does this cost me?" — had to be asked somewhere else. The server keeps
 * the count (`assistant_usage`); this only reads it, and says nothing while
 * the device is offline rather than a zero that is not true.
 */
import { useEffect, useState } from 'react';
import { DataTable, Td, Th, Tr } from '../../kernel/design-system/ui/data-table';
import { currentLocale, useT, type TranslationKey } from '../../kernel/i18n/i18n';
import { api } from '../../kernel/sync/api';

interface Total {
  calls: number;
  input_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  output_tokens: number;
  cache_read_share: number | null;
  /** Null where the provider said no price (Anthropic and Google do not). */
  cost_usd: number | null;
  priced_calls: number;
}

type Kind = 'answer' | 'draft' | 'try';
type ByKind = Partial<Record<Kind, Total>>;

interface Usage {
  today: ByKind;
  last_30_days: ByKind;
  answers_today: number;
  answers_a_day: number;
}

const KINDS: Kind[] = ['answer', 'draft', 'try'];
const KIND_LABEL: Record<Kind, TranslationKey> = {
  answer: 'widgets.usageAnswer',
  draft: 'widgets.usageDraft',
  try: 'widgets.usageTry',
};

export function WidgetUsage({ widgetId }: { widgetId: string }) {
  const t = useT();
  const [usage, setUsage] = useState<Usage | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    api.get<Usage>(`/api/widgets/${widgetId}/usage`)
      .then((read) => live && setUsage(read))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [widgetId]);

  const locale = currentLocale();
  const number = (value: number) => value.toLocaleString(locale);
  const money = (total: Total) => (total.cost_usd === null
    ? '—'
    : total.cost_usd.toLocaleString(locale, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 3 }));
  const share = (total: Total) => (total.cache_read_share === null ? '—' : `${Math.round(total.cache_read_share * 100)} %`);

  const rows = (period: ByKind) => KINDS.filter((kind) => period[kind]).map((kind) => {
    const total = period[kind]!;
    const input = total.input_tokens + total.cache_read_tokens + total.cache_write_tokens;
    return (
      <Tr key={kind}>
        <Td>{t(KIND_LABEL[kind])}</Td>
        <Td numeric>{number(total.calls)}</Td>
        <Td numeric>{number(input)}</Td>
        <Td numeric>{share(total)}</Td>
        <Td numeric>{number(total.output_tokens)}</Td>
        <Td numeric>{money(total)}</Td>
      </Tr>
    );
  });

  const period = (title: string, byKind: ByKind) => (
    <>
      <Tr>
        <Td colSpan={6} className="text-label font-medium">{title}</Td>
      </Tr>
      {KINDS.some((kind) => byKind[kind])
        ? rows(byKind)
        : <Tr><Td colSpan={6} className="text-label text-muted">{t('widgets.usageNone')}</Td></Tr>}
    </>
  );

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-body font-medium">{t('widgets.usage')}</span>
      <span className="text-label text-muted">{t('widgets.usageHint')}</span>
      {failed && <p className="m-0 text-label text-muted">{t('widgets.usageOffline')}</p>}
      {usage && (
        <>
          <p className="m-0 text-label text-muted">
            {t('widgets.usageAnswersToday', { count: usage.answers_today, budget: usage.answers_a_day })}
          </p>
          <div className="overflow-x-auto">
            <DataTable className="text-label">
              <thead>
                <Tr>
                  <Th>{t('widgets.usageFor')}</Th>
                  <Th numeric>{t('widgets.usageCalls')}</Th>
                  <Th numeric>{t('widgets.usageInput')}</Th>
                  <Th numeric>{t('widgets.usageCached')}</Th>
                  <Th numeric>{t('widgets.usageOutput')}</Th>
                  <Th numeric>{t('widgets.usageCost')}</Th>
                </Tr>
              </thead>
              <tbody>
                {period(t('widgets.usageToday'), usage.today)}
                {period(t('widgets.usage30Days'), usage.last_30_days)}
              </tbody>
            </DataTable>
          </div>
        </>
      )}
    </div>
  );
}
