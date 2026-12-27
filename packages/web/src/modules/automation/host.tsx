/**
 * The dialogs the rest of the app can ask for: the builder, a template, and
 * what a button wants to know before it runs. Mounted once, by the shell.
 */
import { lazy, Suspense, useEffect, useState } from 'react';
import { definitionOf, type Automation, type RuleDefinition, type RuleQuestion, type Task } from '@kolibri/shared';
import { remove } from '../../kernel/sync/mutations';
import { useMe } from '../../kernel/identity/session';
import { useI18n, useT } from '../../kernel/i18n/i18n';
import { announceLeaving } from '../../kernel/design-system/extras';
import { Button } from '../../kernel/design-system/ui/button';
import { DateField } from '../../kernel/design-system/ui/date-field';
import { Input, formField } from '../../kernel/design-system/ui/field';
import { meant, type Typed } from './meant';
import { PickPerson } from './pick-person';
import { Sheet, useConfirm } from '../../kernel/design-system/ui/sheet';
import { failure, useToast } from '../../kernel/design-system/ui/toast';
import { onRuleRequest, type RuleRequest } from './host-events';
import { pressSaid } from './outcome';
import { press } from './press';
import { taskRuns } from './requests';

/** Fetched when somebody opens it: most people press rules and never write one. */
const RuleEditor = lazy(() => import('./editor').then((m) => ({ default: m.RuleEditor })));
const TemplateEditor = lazy(() => import('./templates').then((m) => ({ default: m.TemplateEditor })));

const LogSheet = lazy(() => import('./log').then((m) => ({ default: m.LogSheet })));

export function RuleHost() {
  const { t, locale } = useI18n();
  const toast = useToast();
  const me = useMe();
  const { confirm, dialog } = useConfirm();
  const [request, setRequest] = useState<RuleRequest | null>(null);
  const [round, setRound] = useState(0);

  const run = async (rule: Automation, definition: RuleDefinition, tasks: Task[], answers: Record<string, string>) => {
    try {
      const done = await press(rule, definition, tasks, me, answers);
      if (done.left.length) announceLeaving(done.left);
      const undo = done.count ? done.undo : undefined;
      toast(pressSaid({ name: rule.name, definition }, done, tasks, locale, t), undo && {
        label: t('action.undo'),
        run: () => { if (!undo()) toast(t('rule.press.out')); },
      });
    } catch (error) {
      toast(failure(error, t));
    }
  };

  useEffect(() => onRuleRequest((next) => {
    // A button with nothing to ask is one press, not a dialog with one button in it.
    if (next.open === 'press') {
      const definition = definitionOf(next.rule);
      if (!definition || definition.when.on !== 'button') return;
      if (!definition.when.ask?.length) { void run(next.rule, definition, next.tasks, {}); return; }
    }
    setRequest(next);
    setRound((now) => now + 1);
    // The listener reads the current session; it is replaced whenever that changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [me, t]);

  const close = () => setRequest(null);
  return (
    <>
      {request?.open === 'editor' && (
        <Suspense fallback={null}><RuleEditor
          key={round} ruleId={request.ruleId} seed={request.seed} switchOn={request.switchOn} onClose={close}
          onDelete={async (id, name) => {
            if (!(await confirm(t('rule.deleteConfirm', { name })))) return;
            remove('automation', id);
            toast(t('rule.deleted', { name }));
            close();
          }}
        /></Suspense>
      )}
      {request?.open === 'runs' && (
        <Suspense fallback={null}>
          <LogSheet
            key={round} named title={`${t('rule.log.onTask')}: ${request.task.identifier}`} empty={t('rule.log.emptyTask')}
            ask={() => taskRuns(request.task.id)} onClose={close}
          />
        </Suspense>
      )}
      {request?.open === 'template' && (
        <Suspense fallback={null}><TemplateEditor
          key={round} templateId={request.templateId} onClose={close}
          onDelete={async (id, name) => {
            if (!(await confirm(t('tpl.deleteConfirm', { name })))) return;
            remove('template', id);
            close();
          }}
        /></Suspense>
      )}
      {request?.open === 'press' && (
        <Questions key={round} rule={request.rule} tasks={request.tasks} onClose={close} onAnswer={(definition, answers) => {
          close();
          void run(request.rule, definition, request.tasks, answers);
        }} />
      )}
      {dialog}
    </>
  );
}

function Questions({ rule, tasks, onClose, onAnswer }: {
  rule: Automation; tasks: Task[]; onClose: () => void; onAnswer: (definition: RuleDefinition, answers: Record<string, string>) => void;
}) {
  const t = useT();
  const definition = definitionOf(rule)!;
  const ask = definition.when.on === 'button' ? definition.when.ask ?? [] : [];
  const [answers, setAnswers] = useState<Record<string, string>>({});
  /** What stands in the box above each list of people, and who of them it leaves. */
  const [typed, setTyped] = useState<Record<string, Typed>>({});
  const [asked, setAsked] = useState(false);
  const now = meant(answers, typed);
  const missing = ask.filter((question) => question.required && !now.answers[question.id]?.trim());
  /** Somebody chosen with Enter: that is the whole answer where there is nothing after it. */
  const chosen = (question: RuleQuestion, value: string) => {
    const next = { ...answers, [question.id]: value };
    setAnswers(next);
    const after = ask[ask.indexOf(question) + 1];
    setTyped({ ...typed, [question.id]: { text: '', ids: [] } });
    if (after) document.getElementById(`rule-ask-${after.id}`)?.focus();
    else if (!ask.some((one) => one.required && !next[one.id]?.trim())) onAnswer(definition, next);
  };
  return (
    <Sheet
      title={`${definition.when.on === 'button' && definition.when.icon ? `${definition.when.icon} ` : ''}${rule.name}`}
      onClose={onClose}
      dirty={Object.values(answers).some((answer) => answer.trim()) || Object.values(typed).some(({ text }) => text.trim())}
    >
      {/* A form, so Enter in a field is the press it looks like. */}
      <form onSubmit={(event) => {
        event.preventDefault();
        setAsked(true);
        if (!missing.length && !now.unclear.length) onAnswer(definition, now.answers);
      }}>
        <p className="mt-0 text-label text-soft">
          {tasks.length === 1 ? `${tasks[0].identifier} ${tasks[0].title}` : t('rule.press.tasks', { count: tasks.length })}
        </p>
        {ask.map((question, index) => (
          <div className={formField} key={question.id}>
            <label htmlFor={`rule-ask-${question.id}`}>{question.label}{question.required ? '' : ` ${t('rule.optional')}`}</label>
            <Answer
              question={question} projects={tasks.map((task) => task.project_id)} first={index === 0} value={answers[question.id] ?? ''} onChange={(value) => setAnswers({ ...answers, [question.id]: value })}
              onTyped={(value) => setTyped((before) => ({ ...before, [question.id]: value }))} onEnter={(value) => chosen(question, value)}
            />
            {asked && (now.unclear.includes(question.id) || missing.includes(question)) && (
              <p role="alert" className="m-0 text-label text-danger">{t(now.unclear.includes(question.id) ? 'rule.press.who' : 'rule.press.needed')}</p>
            )}
          </div>
        ))}
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button variant="primary" type="submit">{rule.name}</Button>
        </div>
      </form>
    </Sheet>
  );
}

function Answer({ question, projects, first, value, onChange, onTyped, onEnter }: {
  question: RuleQuestion; projects: string[]; first: boolean; value: string; onChange: (value: string) => void; onTyped: (typed: Typed) => void; onEnter: (value: string) => void;
}) {
  const id = `rule-ask-${question.id}`;
  if (question.kind === 'date') return <DateField id={id} value={value || null} onChange={(next) => onChange(next ?? '')} />;
  if (question.kind === 'person') return <PickPerson id={id} label={question.label} projects={projects} first={first} value={value} onChange={onChange} onTyped={onTyped} onEnter={onEnter} />;
  return <Input id={id} autoFocus={first} value={value} onChange={(event) => onChange(event.target.value)} />;
}
