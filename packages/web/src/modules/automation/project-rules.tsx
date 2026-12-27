/**
 * What happens by itself in one project, in that project's settings: its own
 * rules and buttons, the workspace's that run here too, where their messages
 * go, and — where the project is private — which of them were let in.
 */
import { DEFAULT_RULE_CHANNELS, RULE_CHANNELS, type RuleChannel } from '@kolibri/shared';
import { update } from '../../kernel/sync/mutations';
import { useRow } from '../../kernel/sync/store';
import { useCanWrite } from '../../kernel/identity/session';
import { useT, type TranslationKey } from '../../kernel/i18n/i18n';
import { checkRow } from '../../kernel/design-system/ui/field';
import { SectionHeading } from '../../kernel/design-system/ui/section';
import { useAction } from '../../kernel/design-system/ui/toast';
import { useAnswer } from './log';
import { readRule } from './mirror';
import { letIns, setLetIn } from './requests';
import { RuleRows, useRules } from './rule-list';
import { Sentence } from './sentence';
import { NewRule, Starters } from './settings';

export function ProjectRules({ projectId }: { projectId: string }) {
  const t = useT();
  const canWrite = useCanWrite();
  const project = useRow('project', projectId);
  const { rules, buttons } = useRules(projectId);
  const wide = useRules(null);
  if (!project) return null;
  const names = [...rules, ...buttons].map((rule) => rule.name);
  return (
    <section id="project-rules">
      <div className="mb-2 mt-6 flex items-center gap-2">
        <SectionHeading tight className="mb-0">{t('rule.title')}</SectionHeading>
        <span className="min-w-0 flex-1" />
        {canWrite && <NewRule projectId={projectId} names={names} />}
      </div>
      {rules.length > 0 ? <RuleRows rules={rules} /> : canWrite && <Starters projectId={projectId} />}

      <div className="mb-2 mt-5 flex items-center gap-2">
        <SectionHeading tight className="mb-0">{t('rule.buttons')}</SectionHeading>
        <span className="min-w-0 flex-1" />
        {canWrite && <NewRule projectId={projectId} names={names} button />}
      </div>
      <p className="mt-0 text-label text-muted">{t('rule.buttonsHint')}</p>
      {buttons.length > 0 && <RuleRows rules={buttons} />}

      {wide.rules.length + wide.buttons.length > 0 && (project.visibility === 'private'
        ? <LetIn projectId={projectId} />
        : (
          <>
            <h3 className="rule-head">{t('rule.alsoHere')}</h3>
            <RuleRows rules={[...wide.rules, ...wide.buttons]} here={projectId} />
          </>
        ))}
      <Channels projectId={projectId} chosen={project.rule_channels ?? null} disabled={!canWrite} />
    </section>
  );
}

function Channels({ projectId, chosen, disabled }: { projectId: string; chosen: RuleChannel[] | null; disabled: boolean }) {
  const t = useT();
  const on = chosen ?? DEFAULT_RULE_CHANNELS;
  return (
    <fieldset className="mx-0 mb-0 mt-5 border-0 p-0" disabled={disabled}>
      <legend className="mb-1 p-0 text-label font-bold text-soft">{t('rule.channels')}</legend>
      <p className="mt-0 text-label text-muted">{t('rule.channelsHint')}</p>
      {RULE_CHANNELS.map((channel) => (
        <label className={checkRow} key={channel}>
          <span className="select-box">
            <input
              // The inbox is where every message is kept; the others carry it further.
              type="checkbox" checked={channel === 'inbox' || on.includes(channel)} disabled={channel === 'inbox'}
              onChange={(event) => update('project', projectId, {
                rule_channels: RULE_CHANNELS.filter((one) => one === 'inbox' || (one === channel ? event.target.checked : on.includes(one))),
              })}
            />
          </span>
          <span>{t(`rule.channel.${channel}` as TranslationKey)}</span>
        </label>
      ))}
    </fieldset>
  );
}

function LetIn({ projectId }: { projectId: string }) {
  const t = useT();
  const canWrite = useCanWrite();
  const { run, busy } = useAction();
  const { value: rows, error, again } = useAnswer(() => letIns(projectId), [projectId]);
  return (
    <>
      <h3 className="rule-head">{t('rule.letIn')}</h3>
      <p className="mt-0 text-label text-muted">{t('rule.letInHint')}</p>
      {error && <p role="alert">{error}</p>}
      {rows?.map(({ rule, let_in: allowed }) => {
        const definition = readRule(rule);
        return (
          <label className={checkRow} key={rule.id}>
            <span className="select-box">
              <input
                type="checkbox" checked={allowed} disabled={busy || !canWrite}
                onChange={(event) => { const allow = event.target.checked; void run(async () => { await setLetIn(projectId, rule, allow).finally(again); }); }}
              />
            </span>
            <span className="min-w-0">
              <span className="block">{rule.name}</span>
              {definition && <Sentence className="block text-label text-soft" definition={definition} name={rule.name} />}
            </span>
          </label>
        );
      })}
    </>
  );
}
