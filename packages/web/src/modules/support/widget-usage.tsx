/**
 * What a widget's model used, where whoever pays the key looks: under the
 * assistant's settings, today and over thirty days.
 *
 * It was MCP's alone (`list_widgets`), so a question the screen raises —
 * "what does this cost me?" — had to be asked somewhere else. The server keeps
 * the count (`assistant_usage`); this only reads it, and says nothing while
 * the device is offline rather than a zero that is not true. The table is the
 * one the workspace's own usage is shown in (`ai-review/usage.tsx`).
 */
import { useEffect, useState } from 'react';
import { useT, type TranslationKey } from '../../kernel/i18n/i18n';
import { api } from '../../kernel/sync/api';
import { UsageTable, type UsageByKind } from '../ai-review/usage';

type Kind = 'answer' | 'draft' | 'try';

interface Usage {
  today: UsageByKind<Kind>;
  last_30_days: UsageByKind<Kind>;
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

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-body font-medium">{t('widgets.usage')}</span>
      <span className="text-label text-muted">{t('ai.usageHint')}</span>
      {failed && <p className="m-0 text-label text-muted">{t('ai.usageOffline')}</p>}
      {usage && (
        <>
          <p className="m-0 text-label text-muted">
            {t('widgets.usageAnswersToday', { count: usage.answers_today, budget: usage.answers_a_day })}
          </p>
          <UsageTable kinds={KINDS} labels={KIND_LABEL} today={usage.today} month={usage.last_30_days} />
        </>
      )}
    </div>
  );
}
