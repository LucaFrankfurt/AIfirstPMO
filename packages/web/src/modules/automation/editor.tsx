/**
 * Building a rule: when, only if, then.
 *
 * One column, read from top to bottom, with the whole rule said as a sentence
 * under it — the sentence is what somebody checks before they press *Save*,
 * and it is the same one the list shows afterwards. Nothing asks for a field
 * the rule does not use; what is missing is said beside the part it is
 * missing from, once somebody has tried to save.
 */
import { useEffect, useMemo, useState } from 'react';
import {
  actionsFor, isMissing, problemsOf, pushesBack, RULE_VERSION, subjectOf, triggerSpec,
  type RuleDefinition, type RuleProblem, type RuleWhen,
} from '@kolibri/shared';
import { byId, list, useQuery } from '../../kernel/sync/store';
import { useRunsWorkspace, useSession } from '../../kernel/identity/session';
import { ApiError } from '../../kernel/sync/api';
import { useT } from '../../kernel/i18n/i18n';
import { Button } from '../../kernel/design-system/ui/button';
import { Input, Select, checkRow, formField } from '../../kernel/design-system/ui/field';
import { Sheet, useDirty } from '../../kernel/design-system/ui/sheet';
import { failure, useToast } from '../../kernel/design-system/ui/toast';
import { cn } from '../../kernel/design-system/cn';
import { Conditions } from './conditions';
import { inScope, look, readRule, rulesIn } from './mirror';
import { Problems } from './parts';
import { LastCallContext, useSample } from './samples';
import { saveRule, tryRule, type RuleDraft } from './requests';
import { Sentence } from './sentence';
import { Steps } from './steps';
import { tidy } from './tidy';
import { TryCall, TryIt } from './try-it';
import { When } from './when';

export interface RuleSeed {
  name?: string;
  project_id?: string | null;
  definition?: RuleDefinition;
}

const BLANK: RuleDefinition = { v: RULE_VERSION, when: { on: 'entered' }, if: [], then: [], options: { skip_actor: false } };

export function RuleEditor({ ruleId, seed, onClose, onDelete }: {
  ruleId?: string;
  /** What a new one starts from: a starter, a column's menu, a copy. */
  seed?: RuleSeed;
  onClose: () => void;
  onDelete?: (id: string, name: string) => void;
}) {
  const t = useT();
  const toast = useToast();
  const { workspaceId } = useSession();
  const admin = useRunsWorkspace();
  const [existing] = useState(() => (ruleId ? byId('automation', ruleId) : undefined));
  const [base, setBase] = useState<number | null>(existing?.saved_at ?? null);
  const [draft, setDraft] = useState(() => {
    const project_id = (existing ? existing.project_id : seed?.project_id ?? null) ?? null;
    return {
      name: existing?.name ?? seed?.name ?? '', project_id,
      // In a rule for every project a column stands for its name, so the one it was picked from may be gone.
      definition: inScope((existing ? readRule(existing) : seed?.definition) ?? BLANK, project_id),
    };
  });
  const [asked, setAsked] = useState(false);
  const [refused, setRefused] = useState<RuleProblem[]>([]);
  const [busy, setBusy] = useState(false);
  const [include, setInclude] = useState(false);
  const dirty = useDirty(draft);
  const projects = useQuery(() => list('project', (row) => !row.archived && !row.is_container).sort((a, b) => a.name.localeCompare(b.name)), []);

  const definition = useMemo<RuleDefinition>(() => ({ ...draft.definition, v: RULE_VERSION, if: tidy(draft.definition.if) }), [draft.definition]);
  const { when } = draft.definition;
  const change = (patch: Partial<RuleDefinition>) => {
    setRefused([]);
    setDraft((now) => ({ ...now, definition: { ...now.definition, ...patch } }));
  };
  // Asked of the draft as it stands: a line with nothing chosen is a question
  // still open, and the sentence below reads the rule without it.
  const found = useMemo(() => problemsOf(draft.definition, { project: draft.project_id, admin, look }), [draft.definition, draft.project_id, admin]);
  // What is not filled in waits for somebody to press Save. What is not there does not: nothing about it is still to be done.
  const problems = asked ? (found.length ? found : refused) : found.filter(isMissing);
  const task = subjectOf(when) === 'task';
  const button = when.on === 'button';
  const lastCall = useSample(when.on === 'call' ? when.hook : '');

  const toSave: RuleDraft = { name: draft.name.trim(), project_id: draft.project_id, definition, base };
  const present = usePresent(workspaceId, toSave, found.length > 0);
  const opposite = useQuery(() => rulesIn({ workspace: workspaceId }).find((row) => {
    const other = row.id !== ruleId && row.enabled ? readRule(row) : null;
    return other && pushesBack(definition, other);
  }), [workspaceId, ruleId, definition]);

  /** Another trigger may lead to fewer steps; the ones it cannot lead to would only be refused. */
  const setWhen = (next: RuleWhen) => {
    const possible = new Set(actionsFor(next).map((spec) => spec.do));
    change({ when: next, if: subjectOf(next) === 'task' ? draft.definition.if : [], then: next.on === when.on ? draft.definition.then : draft.definition.then.filter((step) => step.do === 'set' || possible.has(step.do)) });
  };

  /** Its columns and labels go along by name. One with no namesake there stays and is said, so that choosing the old project again finds it. */
  const setProject = (project_id: string | null) => {
    setRefused([]);
    setDraft((now) => ({ ...now, project_id, definition: inScope(now.definition, project_id) }));
  };

  const save = async () => {
    setAsked(true);
    if (found.length || !toSave.name || busy) return;
    setBusy(true);
    try {
      await saveRule(workspaceId, ruleId ?? null, { ...toSave, include_present: include || undefined });
      toast(t(button ? 'rule.savedButton' : 'rule.saved'));
      onClose();
    } catch (error) {
      if (error instanceof ApiError && error.code === 'rule_changed') {
        const theirs = (error.body as { rule?: { saved_at?: number } } | null)?.rule;
        setBase(theirs?.saved_at ?? null);
        toast(t('rule.changedMeanwhile'));
      } else {
        setRefused((error instanceof ApiError && (error.body as { problems?: RuleProblem[] } | null)?.problems) || []);
        toast(failure(error, t));
      }
    } finally {
      setBusy(false);
    }
  };

  const sheet = (
    <Sheet
      wide dirty={dirty}
      title={t(ruleId ? (button ? 'rule.editButton' : 'rule.edit') : (button ? 'rule.newButton' : 'rule.new'))}
      onClose={onClose}
      footer={
        <>
          {ruleId && onDelete && <Button variant="danger" onClick={() => onDelete(ruleId, draft.name)}>{t('action.delete')}</Button>}
          <span className="min-w-0 flex-1" />
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button variant="primary" disabled={busy} onClick={() => void save()}>{t('action.save')}</Button>
        </>
      }
    >
      <div className="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] items-start gap-x-2.5">
        <div className={formField}>
          <label htmlFor="rule-title">{t(button ? 'rule.buttonName' : 'common.name')}</label>
          <Input
            id="rule-title" autoFocus={!ruleId} value={draft.name} placeholder={t(button ? 'rule.buttonNamePlaceholder' : 'rule.namePlaceholder')}
            aria-invalid={asked && !toSave.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })}
          />
          {asked && !toSave.name && <p role="alert" className="m-0 text-label text-danger">{t('rule.nameNeeded')}</p>}
        </div>
        <div className={formField}>
          <label htmlFor="rule-project">{t('rule.scope')}</label>
          <Select id="rule-project" value={draft.project_id ?? ''} onChange={(event) => setProject(event.target.value || null)}>
            <option value="">{t('rule.everyProject')}</option>
            {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
          </Select>
          {!draft.project_id && <span className="text-label text-muted">{t('rule.everyProjectHint')}</span>}
        </div>
      </div>

      <section aria-label={t('rule.when')}>
        <h4 className="rule-head">{t('rule.when')}</h4>
        <div className="rule-box">
          <When when={when} projectId={draft.project_id} onChange={setWhen} />
          <Problems problems={problems.filter((problem) => problem.at === 'when' && problem.code !== 'no_steps')} />
        </div>
        {present && present.count > 0 && (
          <fieldset className="rule-present">
            <legend className="p-0">{t('rule.present', { count: present.count })}</legend>
            <label className={checkRow}><input type="radio" name="rule-present" checked={!include} onChange={() => setInclude(false)} /><span>{t('rule.presentLater')}</span></label>
            <label className={checkRow}><input type="radio" name="rule-present" checked={include} onChange={() => setInclude(true)} /><span>{t('rule.presentToo', { count: present.count })}</span></label>
          </fieldset>
        )}
      </section>

      {task && (
        <section aria-label={t('rule.onlyIf')}>
          <h4 className="rule-head">{t('rule.onlyIf')} <span className="font-normal">{t('rule.optional')}</span></h4>
          <Conditions value={draft.definition.if} projectId={draft.project_id} onChange={(next) => change({ if: next })} />
          <Problems problems={problems.filter((problem) => problem.at === 'if')} />
        </section>
      )}

      <section aria-label={t('rule.then')}>
        <h4 className="rule-head">{t('rule.then')}</h4>
        <Steps steps={draft.definition.then} when={when} projectId={draft.project_id} problems={problems} onChange={(then) => change({ then })} />
        <Problems problems={problems.filter((problem) => problem.code === 'no_steps')} />
        {opposite && <p role="status" className="mb-0 mt-2 text-label text-soft">{t('rule.pushesBack', { name: opposite.name })}</p>}
      </section>

      {!button && task && (
        <section aria-label={t('rule.options')}>
          <h4 className="rule-head">{t('rule.options')}</h4>
          <Option field="once" definition={draft.definition} onChange={change} />
          <Option field="skip_actor" definition={draft.definition} onChange={change} />
          <Option field="filed" definition={draft.definition} onChange={change} />
        </section>
      )}

      <div className="rule-said" aria-live="polite">
        <Sentence definition={definition} name={draft.name || t(button ? 'rule.newButton' : 'rule.new')} />
      </div>
      {when.on === 'call' ? <TryCall draft={toSave} disabled={found.length > 0} /> : task && <TryIt draft={toSave} disabled={found.length > 0} />}
    </Sheet>
  );
  return <LastCallContext.Provider value={lastCall}>{sheet}</LastCallContext.Provider>;
}

function Option({ field, definition, onChange }: { field: 'once' | 'skip_actor' | 'filed'; definition: RuleDefinition; onChange: (patch: Partial<RuleDefinition>) => void }) {
  const t = useT();
  return (
    <label className={cn(checkRow, 'py-1')}>
      <input
        type="checkbox" checked={!!definition.options?.[field]}
        onChange={(event) => onChange({ options: { ...definition.options, [field]: event.target.checked || undefined } })}
      />
      <span>{t(`rule.option.${field}`)}</span>
    </label>
  );
}

/** For a clock's trigger: how many tasks match already, asked while the rule is being written. */
function usePresent(workspaceId: string, draft: RuleDraft, broken: boolean): { count: number } | null {
  const spec = triggerSpec(draft.definition.when.on);
  const clock = !!spec?.clock && spec.subject === 'task';
  const key = clock && !broken ? JSON.stringify([draft.project_id, draft.definition.when, draft.definition.if]) : '';
  const [present, setPresent] = useState<{ key: string; count: number } | null>(null);
  useEffect(() => {
    if (!key) return undefined;
    // After somebody has stopped typing the number of days, not for each digit.
    const timer = setTimeout(() => {
      tryRule(workspaceId, draft).then((answer) => setPresent({ key, count: answer.present?.count ?? 0 })).catch(() => setPresent(null));
    }, 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, workspaceId]);
  return present && present.key === key ? present : null;
}
