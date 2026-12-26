/** One person's own say over what rules write to them. It comes before whatever a project decided. */
import { useEffect, useState } from 'react';
import { api } from '../../kernel/sync/api';
import { useT } from '../../kernel/i18n/i18n';
import { SectionHeading } from '../../kernel/design-system/ui/section';
import { Segmented, SegmentedItem } from '../../kernel/design-system/ui/segmented';
import { useAction, useToast } from '../../kernel/design-system/ui/toast';

const CHOICES = ['project', 'inbox', 'off'] as const;
type Choice = (typeof CHOICES)[number];

export function RuleMessages() {
  const t = useT();
  const toast = useToast();
  const { run } = useAction();
  const [choice, setChoice] = useState<Choice | null>(null);
  useEffect(() => {
    let mine = true;
    api.get<{ preference: Choice }>('/api/me/rule-messages').then((answer) => { if (mine) setChoice(answer.preference); }).catch(() => undefined);
    return () => { mine = false; };
  }, []);
  // Not drawn until it is known: a switch that shows a guess gets corrected into the wrong one.
  if (!choice) return null;
  return (
    <>
      <SectionHeading>{t('rule.own.title')}</SectionHeading>
      <p className="mb-2 text-label text-muted">{t('rule.own.hint')}</p>
      {/* Wraps: a language that needs more room than a phone has pushed the last choice off the screen. */}
      <Segmented className="flex-wrap">
        {CHOICES.map((option) => (
          <SegmentedItem
            key={option} pressed={choice === option}
            onClick={() => void run(async () => {
              await api.patch('/api/me', { rule_prefs: option });
              setChoice(option);
              toast(t('notify.saved'));
            })}
          >
            {t(`rule.own.${option}`)}
          </SegmentedItem>
        ))}
      </Segmented>
    </>
  );
}
