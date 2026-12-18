/**
 * What the instance's model used, as a table: by what it was asked for, today
 * and over thirty days. Read, never kept — the server holds the count.
 *
 * One table for both places the count is shown: a chat widget's settings
 * (answers, drafts, test questions) and the workspace's own asking under the
 * AI switch (task reviews, boards). Until 2 December 2026 only the widget's was
 * shown, and a workspace that drew boards — the most expensive single thing the
 * model is asked for — had no screen that said what they cost.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { DataTable, Td, Th, Tr } from '../../kernel/design-system/ui/data-table';
import { currentLocale, useT, type TranslationKey } from '../../kernel/i18n/i18n';
import { api } from '../../kernel/sync/api';

export interface UsageTotal {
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

export type UsageByKind<K extends string> = Partial<Record<K, UsageTotal>>;

/** Today and thirty days, one row per kind that was asked for. */
export function UsageTable<K extends string>({ kinds, labels, today, month }: {
  kinds: K[];
  labels: Record<K, TranslationKey>;
  today: UsageByKind<K>;
  month: UsageByKind<K>;
}) {
  const t = useT();
  const locale = currentLocale();
  const number = (value: number) => value.toLocaleString(locale);
  const money = (total: UsageTotal) => (total.cost_usd === null
    ? '—'
    : total.cost_usd.toLocaleString(locale, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 3 }));
  const share = (total: UsageTotal) => (total.cache_read_share === null ? '—' : `${Math.round(total.cache_read_share * 100)} %`);

  const rows = (period: UsageByKind<K>) => kinds.filter((kind) => period[kind]).map((kind) => {
    const total = period[kind]!;
    const input = total.input_tokens + total.cache_read_tokens + total.cache_write_tokens;
    return (
      <Tr key={kind}>
        <Td>{t(labels[kind])}</Td>
        <Td numeric>{number(total.calls)}</Td>
        <Td numeric>{number(input)}</Td>
        <Td numeric>{share(total)}</Td>
        <Td numeric>{number(total.output_tokens)}</Td>
        <Td numeric>{money(total)}</Td>
      </Tr>
    );
  });

  const period = (title: string, byKind: UsageByKind<K>): ReactNode => (
    <>
      <Tr>
        <Td colSpan={6} className="text-label font-medium">{title}</Td>
      </Tr>
      {kinds.some((kind) => byKind[kind])
        ? rows(byKind)
        : <Tr><Td colSpan={6} className="text-label text-muted">{t('ai.usageNone')}</Td></Tr>}
    </>
  );

  return (
    <div className="overflow-x-auto">
      <DataTable className="text-label">
        <thead>
          <Tr>
            <Th>{t('ai.usageFor')}</Th>
            <Th numeric>{t('ai.usageCalls')}</Th>
            <Th numeric>{t('ai.usageInput')}</Th>
            <Th numeric>{t('ai.usageCached')}</Th>
            <Th numeric>{t('ai.usageOutput')}</Th>
            <Th numeric>{t('ai.usageCost')}</Th>
          </Tr>
        </thead>
        <tbody>
          {period(t('ai.usageToday'), today)}
          {period(t('ai.usage30Days'), month)}
        </tbody>
      </DataTable>
    </div>
  );
}

type WorkspaceKind = 'review' | 'board' | 'testing';
const WORKSPACE_KINDS: WorkspaceKind[] = ['review', 'board', 'testing'];
const WORKSPACE_LABELS: Record<WorkspaceKind, TranslationKey> = {
  review: 'ai.usageReview',
  board: 'ai.usageBoard',
  testing: 'ai.usageTesting',
};

/** The workspace's own asking — tasks reviewed, boards drawn — for its admins, under the AI switch. */
export function WorkspaceAiUsage({ workspaceId }: { workspaceId: string }) {
  const t = useT();
  const [usage, setUsage] = useState<{ today: UsageByKind<WorkspaceKind>; last_30_days: UsageByKind<WorkspaceKind> } | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    api.get<{ today: UsageByKind<WorkspaceKind>; last_30_days: UsageByKind<WorkspaceKind> }>(`/api/workspaces/${workspaceId}/ai-usage`)
      .then((read) => live && setUsage(read))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [workspaceId]);

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-body font-medium">{t('ai.usageTitle')}</span>
      <span className="text-label text-muted">{t('ai.usageWorkspaceHint')}</span>
      {failed && <p className="m-0 text-label text-muted">{t('ai.usageOffline')}</p>}
      {usage && <UsageTable kinds={WORKSPACE_KINDS} labels={WORKSPACE_LABELS} today={usage.today} month={usage.last_30_days} />}
    </div>
  );
}
