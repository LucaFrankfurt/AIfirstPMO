/**
 * Building a rule: when, only if, then.
 *
 * One column, read from top to bottom, with the whole rule said as a sentence
 * under it — the sentence is what somebody checks before they press *Save*,
 * and it is the same one the list shows afterwards. Nothing asks for a field
 * the rule does not use; what is missing is said beside the part it is
 * missing from, once somebody has tried to save.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  asksTheSame, isMissing, problemsOf, pushesBack, RULE_VERSION, subjectOf, triggerSpec,
  type RuleDefinition, type RuleProblem, type RuleTrigger, type RuleWhen,
} from '@kolibri/shared';
import { byId, list, useQuery } from '../../kernel/sync/store';
import { useRunsWorkspace, useSession } from '../../kernel/identity/session';
import { ApiError } from '../../kernel/sync/api';
import { useI18n, useT } from '../../kernel/i18n/i18n';
import { Button } from '../../kernel/design-system/ui/button';
import { Input, Select, checkRow, formField } from '../../kernel/design-system/ui/field';
import { Sheet, useDirty } from '../../kernel/design-system/ui/sheet';
import { failure, useToast } from '../../kernel/design-system/ui/toast';
import { cn } from '../../kernel/design-system/cn';
import { Conditions } from './conditions';
import { inScope, look, readRule, rulesIn } from './mirror';
import { nobodyDid, Problems } from './parts';
import { LastCallContext, useSample } from './samples';
import { saveRule, tryRule, type RuleDraft } from './requests';
import { Sentence } from './sentence';
import { Steps } from './steps';
import { suggestName } from './suggest-name';
import { tidy } from './tidy';
import { TryCall, TryIt } from './try-it';
import { When } from './when';

export interface RuleSeed {
  name?: string;
  project_id?: string | null;
  definition?: RuleDefinition;
}

const BLANK: RuleDefinition = { v: RULE_VERSION, when: { on: 'entered' }, if: [], then: [], options: { skip_actor: false } };

export function RuleEditor({ ruleId, seed, switchOn, onClose, onDelete }: {
  ruleId?: string;
  /** What a new one starts from: a starter, a column's menu, a copy. */
  seed?: RuleSeed;
  /** Opened by its switch, which could not turn it on as it was: saving it does. */
  switchOn?: boolean;
  onClose: () => void;
  onDelete?: (id: string, name: string) => void;
}) {
  const { t, locale } = useI18n();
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
  /** The name in the field is Kolibri's and nobody has looked at it yet. */
  const [suggested, setSuggested] = useState(false);
  const [include, setInclude] = useState(false);
  const dirty = useDirty(draft);
  const projects = useQuery(() => list('project', (row) => !row.archived && !row.is_container).sort((a, b) => a.name.localeCompare(b.name)), []);

  const { when } = draft.definition;
  // Conditions ask about a task. Under a trigger that is about something else
  // they wait here, unasked and unsaved, for whoever only looked at the menu.
  const task = subjectOf(when) === 'task';
  const written = useMemo<RuleDefinition>(() => (task ? draft.definition : { ...draft.definition, if: [] }), [draft.definition, task]);
  const definition = useMemo<RuleDefinition>(() => ({ ...written, v: RULE_VERSION, if: tidy(written.if) }), [written]);
  const change = (patch: Partial<RuleDefinition>) => {
    setRefused([]);
    setDraft((now) => ({ ...now, definition: { ...now.definition, ...patch } }));
  };
  // Asked of the draft as it stands: a line with nothing chosen is a question
  // still open, and the sentence below reads the rule without it.
  const found = useMemo(() => problemsOf(written, { project: draft.project_id, admin, look }), [written, draft.project_id, admin]);
  // What is not filled in waits for somebody to press Save. What is not there does not, nor does a step
  // that cannot follow the trigger because it was put there under another one.
  const problems = asked ? (found.length ? found : refused) : found.filter((problem) => isMissing(problem) || problem.code === 'pair');
  const button = when.on === 'button';
  const lastCall = useSample(when.on === 'call' ? when.hook : '');

  const toSave: RuleDraft = { name: draft.name.trim(), project_id: draft.project_id, definition, base };
  const present = usePresent(workspaceId, toSave, found.length > 0);
  // One that is on and still asks what it asked has dealt with them, or is about to. Only a new question starts anywhere.
  const was = existing?.enabled && (existing.project_id ?? null) === draft.project_id ? readRule(existing) : null;
  const goesOn = !!was && asksTheSame(was, definition);
  const opposite = useQuery(() => rulesIn({ workspace: workspaceId }).find((row) => {
    const other = row.id !== ruleId && row.enabled ? readRule(row) : null;
    return other && pushesBack(definition, other);
  }), [workspaceId, ruleId, definition]);

  /**
   * What each trigger was asked while this was open. One wrong pick in the list
   * is taken back by picking the right one again: its column and its days are
   * there, and no step went away meanwhile — the ones that do not go with a
   * trigger say so and wait.
   */
  const were = useRef(new Map<RuleTrigger, RuleWhen>());
  const setWhen = (next: RuleWhen) => {
    if (next.on === when.on) return change({ when: next });
    were.current.set(when.on, when);
    change({ when: were.current.get(next.on) ?? next });
    return undefined;
  };

  /** Its columns and labels go along by name. One with no namesake there stays and is said, so that choosing the old project again finds it. */
  const setProject = (project_id: string | null) => {
    setRefused([]);
    setDraft((now) => ({ ...now, project_id, definition: inScope(now.definition, project_id) }));
  };

  /** To the first thing that is missing, which on a long rule is far above the button that asked for it. */
  const body = useRef<HTMLDivElement>(null);
  const [misses, setMisses] = useState(0);
  useEffect(() => {
    if (!misses) return;
    const said = body.current?.querySelector<HTMLElement>('[role="alert"]');
    const part = said?.closest('[data-part]');
    const field = part?.querySelector<HTMLElement>('select, input, textarea') ?? part?.querySelector<HTMLElement>('button');
    field?.focus({ preventScroll: true });
    if (field instanceof HTMLInputElement) field.select();
    // The sentence itself, not only the part: a step can be longer than a phone is high.
    said?.scrollIntoView({ block: 'center' });
  }, [misses]);

  /** Off, and to be switched on by this save: because its switch opened it, or because somebody presses the button that says so. */
  const off = !!existing && !existing.enabled;
  const save = async (on = !!switchOn) => {
    setAsked(true);
    if (busy) return;
    if (found.length || !toSave.name) {
      // With everything else in place, a name to keep or to type over rather than an empty box to think about.
      if (!found.length) {
        setDraft((now) => ({ ...now, name: suggestName(definition, locale) }));
        setSuggested(true);
      }
      setMisses((now) => now + 1);
      return;
    }
    setBusy(true);
    try {
      await saveRule(workspaceId, ruleId ?? null, { ...toSave, include_present: include || undefined, ...(on ? { enabled: true } : {}) });
      toast(t(off ? (on ? 'rule.savedOn' : 'rule.savedOff') : button ? 'rule.savedButton' : 'rule.saved'));
      onClose();
    } catch (error) {
      if (error instanceof ApiError && error.code === 'rule_changed') {
        const theirs = (error.body as { rule?: { saved_at?: number } } | null)?.rule;
        setBase(theirs?.saved_at ?? null);
        toast(t('rule.changedMeanwhile'));
      } else {
        const theirs = (error instanceof ApiError && (error.body as { problems?: RuleProblem[] } | null)?.problems) || [];
        setRefused(theirs);
        if (theirs.length) setMisses((now) => now + 1);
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
          {/* A rule that is off has one button more. A phone has no room for it, and has the X for the one that goes. */}
          <span className="flex min-w-0 flex-1 flex-wrap justify-end gap-2">
            <Button className={off && !switchOn ? 'not-sm' : undefined} onClick={onClose}>{t('action.cancel')}</Button>
            {off && !switchOn && <Button disabled={busy} onClick={() => void save(true)}>{t('rule.saveOn')}</Button>}
            <Button variant="primary" disabled={busy} onClick={() => void save()}>{t(off && switchOn ? 'rule.saveOn' : 'action.save')}</Button>
          </span>
        </>
      }
    >
      <div ref={body}>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] items-start gap-x-2.5">
          <div className={formField} data-part="name">
            <label htmlFor="rule-title">{t(button ? 'rule.buttonName' : 'common.name')}</label>
            <Input
              id="rule-title" autoFocus={!ruleId} value={draft.name} placeholder={t(button ? 'rule.buttonNamePlaceholder' : 'rule.namePlaceholder')}
              aria-invalid={asked && !toSave.name} onChange={(event) => { setSuggested(false); setDraft({ ...draft, name: event.target.value }); }}
            />
            {asked && !toSave.name && <p role="alert" className="m-0 text-label text-danger">{t('rule.nameNeeded')}</p>}
            {suggested && <p role="alert" className="m-0 text-label text-accent">{t('rule.nameSuggested')}</p>}
          </div>
          <div className={formField}>
            <label htmlFor="rule-project">{t('rule.scope')}</label>
            <Select
              id="rule-project" value={draft.project_id ?? ''}
              onChange={(event) => setProject(event.target.value || null)}
            >
              <option value="">{t('rule.everyProject')}</option>
              {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
            </Select>
            {!draft.project_id && <span className="text-label text-muted">{t('rule.everyProjectHint')}</span>}
          </div>
        </div>

        <section aria-label={t('rule.when')} data-part="when">
          <h3 className="rule-head">{t('rule.when')}</h3>
          <div className="rule-box">
            <When when={when} projectId={draft.project_id} onChange={setWhen} />
            <Problems problems={problems.filter((problem) => problem.at === 'when' && problem.code !== 'no_steps')} />
          </div>
          {present && present.count > 0 && !goesOn && (
            <fieldset className="rule-present">
              <legend className="p-0">{t('rule.present', { count: present.count })}</legend>
              <label className={checkRow}><span className="select-box"><input type="radio" name="rule-present" checked={!include} onChange={() => setInclude(false)} /></span><span>{t('rule.presentLater')}</span></label>
              <label className={checkRow}><span className="select-box"><input type="radio" name="rule-present" checked={include} onChange={() => setInclude(true)} /></span><span>{t('rule.presentToo', { count: present.count })}</span></label>
            </fieldset>
          )}
        </section>

        {!task && draft.definition.if.length > 0 && <p className="mb-0 mt-3 text-label text-muted">{t('rule.conditionsAside')}</p>}
        {task && (
          <section aria-label={t('rule.onlyIf')} data-part="if">
            <h3 className="rule-head">{t('rule.onlyIf')} <span className="font-normal">{t('rule.optional')}</span></h3>
            <Conditions value={draft.definition.if} projectId={draft.project_id} made={!!triggerSpec(when.on)?.made} onChange={(next) => change({ if: next })} />
            <Problems problems={problems.filter((problem) => problem.at === 'if')} />
          </section>
        )}

        <section aria-label={t('rule.then')} data-part="then">
          <h3 className="rule-head">{t('rule.then')}</h3>
          <Steps steps={draft.definition.then} when={when} conditions={written.if} projectId={draft.project_id} problems={problems} onChange={(then) => change({ then })} />
          <Problems problems={problems.filter((problem) => problem.code === 'no_steps')} />
          {opposite && <p role="status" className="mb-0 mt-2 text-label text-soft">{t('rule.pushesBack', { name: opposite.name })}</p>}
        </section>

        {!button && task && (
          <section aria-label={t('rule.options')}>
            <h3 className="rule-head">{t('rule.options')}</h3>
            <Option field="once" definition={draft.definition} onChange={change} />
            {!nobodyDid(when) && <Option field="skip_actor" definition={draft.definition} onChange={change} />}
            <Option field="filed" definition={draft.definition} onChange={change} />
          </section>
        )}

        <div className="rule-said" aria-live="polite">
          <Sentence definition={definition} name={draft.name || t(button ? 'rule.newButton' : 'rule.new')} />
        </div>
        {when.on === 'call' ? <TryCall draft={toSave} disabled={found.length > 0} /> : task && <TryIt draft={{ ...toSave, id: ruleId }} disabled={found.length > 0} />}
      </div>
    </Sheet>
  );
  return <LastCallContext.Provider value={lastCall}>{sheet}</LastCallContext.Provider>;
}

function Option({ field, definition, onChange }: { field: 'once' | 'skip_actor' | 'filed'; definition: RuleDefinition; onChange: (patch: Partial<RuleDefinition>) => void }) {
  const t = useT();
  return (
    <label className={cn(checkRow, 'py-1')}>
      <span className="select-box">
        <input
          type="checkbox" checked={!!definition.options?.[field]}
          onChange={(event) => onChange({ options: { ...definition.options, [field]: event.target.checked || undefined } })}
        />
      </span>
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
