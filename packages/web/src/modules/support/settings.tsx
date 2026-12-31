/**
 * Settings → Widgets: the chat windows this workspace puts on other sites.
 *
 * An administrator's screen, because a widget decides who outside the
 * workspace may write into it. The server refuses anybody else; this keeps
 * the screen from offering what would only answer 403.
 */
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ASSISTANT_STYLE_MAX, TERMS_MAX, TEST_QUESTIONS_MAX, TEST_QUESTION_CHARS, WIDGET_ASSISTANTS, WIDGET_HOURS_CHARS, WIDGET_IDENTITIES, WIDGET_QUESTIONS_MAX, appActionsText, appScreensText, cleanAppActions, cleanAppScreens, cleanContextFields, cleanOrigins,
  cleanQuestions, cleanTerms, cleanTestQuestions, KNOWLEDGE_PAGE_CHARS, contextFieldsText, isWidgetColor, pathOf, termsText, widgetSnippet,
  type Widget, type WidgetAssistant, type WidgetIdentity,
} from '@kolibri/shared';
import { Empty } from '../../kernel/design-system/ui/empty';
import { Icon } from '../../kernel/design-system/ui/icon';
import { Sheet, useConfirm } from '../../kernel/design-system/ui/sheet';
import { useAction, useToast } from '../../kernel/design-system/ui/toast';
import { Button } from '../../kernel/design-system/ui/button';
import { MenuButton } from '../../kernel/design-system/ui/menu-button';
import { Chip } from '../../kernel/design-system/ui/chip';
import { Input, Label, Select, Textarea, checkRow } from '../../kernel/design-system/ui/field';
import { SectionHeading } from '../../kernel/design-system/ui/section';
import { WidgetChecks } from './widget-checks';
import { WidgetUsage } from './widget-usage';
import { currentLocale, useT } from '../../kernel/i18n/i18n';
import { useProjectPeople } from '../../kernel/identity/project-people';
import { useFeature, useMembers, useRunsWorkspace } from '../../kernel/identity/session';
import { api } from '../../kernel/sync/api';
import { create, remove, update } from '../../kernel/sync/mutations';
import { publicOrigin } from '../../kernel/sync/server';
import { byId, list, useQuery } from '../../kernel/sync/store';

const ASSISTANT_LABEL = { off: 'widgets.assistantOff', suggest: 'widgets.assistantSuggest', answer: 'widgets.assistantAnswer' } as const;
const ASSISTANT_HINT = { off: 'widgets.assistantOffHint', suggest: 'widgets.assistantSuggestHint', answer: 'widgets.assistantAnswerHint' } as const;

const listOf = <T,>(value: unknown): T[] => (Array.isArray(value) ? value : []);

export function WidgetSettings() {
  const t = useT();
  const runs = useRunsWorkspace();
  const widgets = useQuery(() => list('widget').sort((a, b) => a.name.localeCompare(b.name)), []);
  const [editing, setEditing] = useState<Widget | 'new' | null>(null);

  if (!runs) return <p className="text-muted">{t('widgets.adminsOnly')}</p>;

  return (
    <>
      <div className="mb-3 flex items-center gap-2">
        <p className="m-0 flex-1 text-label text-muted">{t('widgets.intro')}</p>
        <Button size="sm" variant="primary" onClick={() => setEditing('new')}>{t('widgets.new')}</Button>
      </div>
      {!widgets.length && <Empty icon="chat" title={t('widgets.none')} hint={t('widgets.noneHint')} />}
      <div className="flex flex-col gap-3">
        {widgets.map((widget) => <WidgetCard key={widget.id} widget={widget} onEdit={() => setEditing(widget)} />)}
      </div>
      {editing && <WidgetSheet widget={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function WidgetCard({ widget, onEdit }: { widget: Widget; onEdit: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const toast = useToast();
  const action = useAction();
  const { confirm, dialog } = useConfirm();
  const [secret, setSecret] = useState('');
  const snippet = widgetSnippet(publicOrigin(), widget.id, widget.identity, widget.color);
  const origins = listOf<string>(widget.origins);

  const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => toast(t('widgets.copied')));

  return (
    <section className="rounded border border-line bg-raised p-4" style={widget.color ? { borderTopColor: widget.color, borderTopWidth: 3 } : undefined}>
      <div className="mb-2 flex items-center gap-2">
        <strong className="min-w-0 flex-1 truncate">{widget.name || t('widgets.unnamed')}</strong>
        <Chip className="h-6 leading-6" tone={widget.enabled ? 'on' : 'default'}>
          {t(widget.enabled ? 'widgets.live' : 'widgets.paused')}
        </Chip>
        <Button size="sm" variant="ghost" onClick={() => navigate(`/pages/knowledge/${widget.id}`)}>{t('page.widgetShow')}</Button>
        <Button size="sm" onClick={onEdit}>{t('action.edit')}</Button>
      </div>
      <p className="m-0 mb-2 text-label text-muted">
        {t(widget.identity === 'signed' ? 'widgets.signedSummary' : 'widgets.anonymousSummary')}
        {' · '}
        {origins.length ? origins.join(', ') : t('widgets.noSites')}
      </p>

      <SectionHeading>{t('widgets.snippet')}</SectionHeading>
      <pre className="m-0 mb-2 whitespace-pre-wrap break-all rounded-sm bg-sunken p-3 mono font-mono text-label leading-[1.5]">{snippet}</pre>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => copy(snippet)}>{t('widgets.copySnippet')}</Button>
        <Button size="sm" variant="ghost" onClick={() => window.open(`${publicOrigin()}/w/${widget.id}`, '_blank', 'noopener')}>
          {t('widgets.preview')}
        </Button>
      </div>

      {widget.identity === 'signed' && (
        <>
          <SectionHeading>{t('widgets.secret')}</SectionHeading>
          <p className="m-0 mb-2 text-label text-muted">{t('widgets.secretHint')}</p>
          {secret && <pre className="m-0 mb-2 whitespace-pre-wrap break-all rounded-sm bg-sunken p-3 mono font-mono text-label">{secret}</pre>}
          <div className="flex flex-wrap gap-2">
            {secret
              ? <Button size="sm" onClick={() => copy(secret)}>{t('widgets.copySecret')}</Button>
              : (
                <Button size="sm" disabled={action.busy} onClick={() => action.run(async () => {
                  setSecret((await api.get<{ secret: string }>(`/api/widgets/${widget.id}/secret`)).secret);
                })}>{t('widgets.reveal')}</Button>
              )}
            <Button size="sm" variant="danger" disabled={action.busy} onClick={async () => {
              if (!await confirm(t('widgets.rotateConfirm'), t('widgets.rotate'))) return;
              await action.run(async () => {
                setSecret((await api.post<{ secret: string }>(`/api/widgets/${widget.id}/secret`, {})).secret);
                toast(t('widgets.rotated'));
              });
            }}>{t('widgets.rotate')}</Button>
          </div>
        </>
      )}
      {dialog}
    </section>
  );
}

function WidgetSheet({ widget, onClose }: { widget: Widget | null; onClose: () => void }) {
  const t = useT();
  const members = useMembers();
  const projects = useQuery(() => list('project', (project) => !project.archived).sort((a, b) => a.name.localeCompare(b.name)), []);
  const { confirm, dialog } = useConfirm();
  const [name, setName] = useState(widget?.name ?? '');
  const [projectId, setProjectId] = useState(widget?.project_id ?? projects[0]?.id ?? '');
  const [identity, setIdentity] = useState<WidgetIdentity>(widget?.identity ?? 'signed');
  const [sites, setSites] = useState(listOf<string>(widget?.origins).join('\n'));
  const [greeting, setGreeting] = useState(widget?.greeting ?? '');
  const [color, setColor] = useState(widget?.color ?? '');
  // Read defensively, as below: a widget synced before these columns has none of them.
  const [questions, setQuestions] = useState(listOf<string>(widget?.questions).join('\n'));
  const [hours, setHours] = useState(widget?.hours ?? '');
  const [showTeam, setShowTeam] = useState(!!Number(widget?.show_team ?? 0));
  const [agents, setAgents] = useState<string[]>(listOf<string>(widget?.agents));
  // Whoever can open the project the chats land in, and whoever is chosen already.
  const { people } = useProjectPeople(projectId);
  const offeredAgents = members.filter((member) => people.includes(member) || agents.includes(member.id));
  const [enabled, setEnabled] = useState(widget ? !!widget.enabled : true);
  // Read defensively: a widget synced before these columns existed has none of them.
  const [replyTo, setReplyTo] = useState(widget?.reply_to ?? '');
  const [assistant, setAssistant] = useState<WidgetAssistant>(widget?.assistant ?? 'off');
  const [knowledge, setKnowledge] = useState<string[]>(listOf<string>(widget?.knowledge));
  const [subpages, setSubpages] = useState(!!Number(widget?.knowledge_subpages ?? 0));
  const [budget, setBudget] = useState(String(widget?.assistant_budget ?? 50));
  const [customerFields, setCustomerFields] = useState(contextFieldsText(widget?.context_fields));
  const [style, setStyle] = useState(widget?.assistant_style ?? '');
  const [screens, setScreens] = useState(appScreensText(widget?.app_screens));
  const [actions, setActions] = useState(appActionsText(widget?.app_actions));
  const [terms, setTerms] = useState(termsText(widget?.terms));
  const [tests, setTests] = useState(listOf<string>(widget?.test_questions).join('\n'));
  const aiSwitch = useFeature('ai');
  const [modelOn, setModelOn] = useState(true);
  useEffect(() => { api.config().then((config) => setModelOn(!!config.ai)).catch(() => setModelOn(false)); }, []);
  // Only pages in the public knowledge base are offered: the model reads no
  // other, and offering one would be offering a page it then quietly skips.
  const pages = useQuery(
    () => list('page', (page) => !page.archived && page.access !== 'private')
      .sort((a, b) => (a.title ?? '').localeCompare(b.title ?? '')),
    [],
  );
  const offered = pages.filter((page) => Number(page.public_knowledge) === 1);
  const whereOf = (id: string) => pathOf(id, (one) => byId('page', one), t('widgets.untitledPage'));
  const titleOf = new Map(pages.map((page) => [page.id, page.title || t('widgets.untitledPage')]));
  // Chosen before the mark existed, or unmarked since: kept in the list, and
  // said to be unread, so removing the mark never silently empties a widget.
  const unread = new Set(knowledge.filter((id) => !offered.some((page) => page.id === id)));

  const origins = cleanOrigins(sites);
  const typed = sites.split(/[\s,]+/).filter(Boolean);
  const dropped = typed.length - origins.length;
  const valid = !!name.trim() && !!projectId;
  const testLines = cleanTestQuestions(tests);
  const testsDropped = tests.split('\n').filter((line) => line.trim()).length - testLines.length;

  const save = () => {
    const values = {
      name: name.trim(), project_id: projectId, identity, origins, greeting: greeting.trim() || null,
      color: isWidgetColor(color) ? color : null, agents, enabled: enabled ? 1 : 0,
      reply_to: replyTo.trim() || null,
      questions: cleanQuestions(questions), hours: hours.trim() || null, show_team: showTeam ? 1 : 0,
      assistant, knowledge, knowledge_subpages: subpages ? 1 : 0, assistant_budget: Math.max(0, Math.round(Number(budget) || 0)),
      context_fields: cleanContextFields(customerFields),
      assistant_style: style.trim().slice(0, ASSISTANT_STYLE_MAX) || null,
      app_screens: cleanAppScreens(screens),
      app_actions: cleanAppActions(actions),
      terms: cleanTerms(terms),
      test_questions: testLines,
    };
    if (widget) update('widget', widget.id, values);
    else create('widget', values);
  };

  return (
    <Sheet
      title={widget ? t('widgets.edit') : t('widgets.new')}
      onClose={onClose}
      footer={(
        <>
          {widget && (
            <Button variant="danger" className="mr-auto" onClick={async () => {
              if (!await confirm(t('widgets.deleteConfirm'))) return;
              remove('widget', widget.id);
              onClose();
            }}>{t('action.delete')}</Button>
          )}
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button variant="primary" disabled={!valid} onClick={() => { save(); onClose(); }}>{t('action.save')}</Button>
        </>
      )}
    >
      <div className="flex flex-col gap-3.5">
        <Label label={t('widgets.name')} hint={t('widgets.nameHint')}>
          <Input value={name} autoFocus onChange={(event) => setName(event.target.value)} />
        </Label>
        <Label label={t('widgets.project')} hint={t('widgets.projectHint')}>
          <Select value={projectId} onChange={(event) => setProjectId(event.target.value)}>
            {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
          </Select>
        </Label>
        <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
          <legend className="mb-1 text-body font-medium">{t('widgets.identity')}</legend>
          {WIDGET_IDENTITIES.map((option) => (
            <label key={option} className={checkRow}>
              <input type="radio" name="identity" checked={identity === option} onChange={() => setIdentity(option)} />
              <span>
                <span>{t(option === 'signed' ? 'widgets.signed' : 'widgets.anonymous')}</span>
                <span className="text-label text-muted">{t(option === 'signed' ? 'widgets.signedHint' : 'widgets.anonymousHint')}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <Label label={t('widgets.sites')} hint={t('widgets.sitesHint')}>
          <Textarea rows={3} value={sites} placeholder={'example.com\ndev.example.com'} onChange={(event) => setSites(event.target.value)} />
        </Label>
        {dropped > 0 && <p className="m-0 text-label text-warn">{t('widgets.sitesDropped', { count: dropped })}</p>}
        <Label label={t('widgets.greeting')} hint={t('widgets.greetingHint')}>
          <Textarea rows={2} maxLength={500} value={greeting} onChange={(event) => setGreeting(event.target.value)} />
        </Label>
        <Label label={t('widgets.questions')} hint={t('widgets.questionsHint', { max: WIDGET_QUESTIONS_MAX })}>
          <Textarea rows={3} value={questions} placeholder={t('widgets.questionsPlaceholder')} onChange={(event) => setQuestions(event.target.value)} />
        </Label>
        <Label label={t('widgets.hours')} hint={t('widgets.hoursHint')}>
          <Input value={hours} maxLength={WIDGET_HOURS_CHARS} placeholder={t('widgets.hoursPlaceholder')} onChange={(event) => setHours(event.target.value)} />
        </Label>
        <label className={checkRow}>
          <input type="checkbox" checked={showTeam} onChange={(event) => setShowTeam(event.target.checked)} />
          <span>
            <span>{t('widgets.showTeam')}</span>
            <span className="text-label text-muted">{t('widgets.showTeamHint')}</span>
          </span>
        </label>
        <Label label={t('widgets.color')} hint={t('widgets.colorHint')}>
          <span className="flex items-center gap-2">
            <input type="color" value={isWidgetColor(color) ? color : '#076171'} aria-label={t('widgets.color')} onChange={(event) => setColor(event.target.value)} />
            {isWidgetColor(color) && <Button size="sm" variant="ghost" onClick={() => setColor('')}>{t('widgets.defaultColor')}</Button>}
          </span>
        </Label>
        <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
          <legend className="mb-1 text-body font-medium">{t('widgets.agents')}</legend>
          <span className="text-label text-muted">{t('widgets.agentsHint')}</span>
          {offeredAgents.map((member) => (
            <label key={member.id} className={checkRow}>
              <input
                type="checkbox"
                checked={agents.includes(member.id)}
                onChange={(event) => setAgents((now) => (event.target.checked ? [...now, member.id] : now.filter((one) => one !== member.id)))}
              />
              <span>{member.name}</span>
            </label>
          ))}
        </fieldset>
        <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
          <legend className="mb-1 text-body font-medium">{t('widgets.assistant')}</legend>
          {WIDGET_ASSISTANTS.map((option) => (
            <label key={option} className={checkRow}>
              <input type="radio" name="assistant" checked={assistant === option} onChange={() => setAssistant(option)} />
              <span>
                <span>{t(ASSISTANT_LABEL[option])}</span>
                <span className="text-label text-muted">{t(ASSISTANT_HINT[option])}</span>
              </span>
            </label>
          ))}
          {assistant !== 'off' && !(modelOn && aiSwitch) && (
            <p className="m-0 text-label text-warn">{t('widgets.assistantNeeds')}</p>
          )}
        </fieldset>
        {assistant !== 'off' && (
          <>
            <Label label={t('widgets.knowledge')} hint={t('widgets.knowledgeHint')}>
              {/* Searchable, with where each page hangs and how much of it the
                  model reads: a native list of a hundred titles A–Z, many of
                  them "(customer view)", was the picker for a knowledge base. */}
              <MenuButton
                variant="secondary"
                disabled={!offered.length}
                search
                label={t('widgets.knowledgeAdd')}
                items={offered.filter((page) => !knowledge.includes(page.id)).map((page) => ({
                  id: page.id,
                  label: page.title || t('widgets.untitledPage'),
                  hint: [
                    whereOf(page.id),
                    t('widgets.pageChars', { count: Math.min(String(page.content ?? '').length, KNOWLEDGE_PAGE_CHARS).toLocaleString(currentLocale()) }),
                  ].filter(Boolean).join(' · '),
                  onSelect: () => setKnowledge((now) => [...now, page.id]),
                }))}
              >
                {t('widgets.knowledgeAdd')}
              </MenuButton>
            </Label>
            {!offered.length && <p className="m-0 text-label text-muted">{t('widgets.knowledgeNone')}</p>}
            {knowledge.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {knowledge.map((id) => (
                  <Chip held key={id} className="h-7 leading-7" title={unread.has(id) ? t('widgets.notPublic') : undefined}>
                    {unread.has(id) && <Icon name="alert" size={12} className="text-warn" />}
                    <span className={`max-w-[200px] truncate${unread.has(id) ? ' line-through text-muted' : ''}`} title={whereOf(id) || undefined}>{titleOf.get(id) ?? t('widgets.untitledPage')}</span>
                    <button type="button" aria-label={t('action.remove')} onClick={() => setKnowledge((now) => now.filter((one) => one !== id))}>×</button>
                  </Chip>
                ))}
              </div>
            )}
            {unread.size > 0 && <p className="m-0 text-label text-warn">{t('widgets.notPublic')}</p>}
            {/* One page at the top of a knowledge base, instead of twenty picked
                by hand: what is under it is read on the same terms. */}
            <label className={checkRow}>
              <input type="checkbox" checked={subpages} onChange={(event) => setSubpages(event.target.checked)} />
              <span>
                <span>{t('widgets.subpages')}</span>
                <span className="text-label text-muted">{t('widgets.subpagesHint')}</span>
              </span>
            </label>
            {/* The business's own way of writing, where the admin sees it and the
                reading budget cannot cut it off — it used to be a knowledge page. */}
            <Label label={t('widgets.style')} hint={t('widgets.styleHint', { max: ASSISTANT_STYLE_MAX.toLocaleString(currentLocale()) })}>
              <Textarea
                rows={3}
                maxLength={ASSISTANT_STYLE_MAX}
                value={style}
                placeholder={t('widgets.stylePlaceholder')}
                onChange={(event) => setStyle(event.target.value)}
              />
            </Label>
            {/* Where in the host's own app the model may send a visitor: the
                host page has to allow it too (`navigate` in the snippet). */}
            <Label label={t('widgets.screens')} hint={t('widgets.screensHint')}>
              <Textarea rows={3} value={screens} placeholder={'Staff: /dashboard/staff\nSettings → Billing: /dashboard/settings#billing'} onChange={(event) => setScreens(event.target.value)} />
            </Label>
            {/* What the host's app can do: the host page registers a function for
                each (`actions` in the snippet), and the visitor presses. */}
            <Label label={t('widgets.actions')} hint={t('widgets.actionsHint')}>
              <Textarea rows={3} value={actions} placeholder={'campaign: Create a campaign (text: Message, channel: Channel)\nrewards!: Switch on the reward card'} onChange={(event) => setActions(event.target.value)} />
            </Label>
            {/* For knowledge written in another language than the app: what the
                visitor's screen says for each name the pages write. */}
            <Label label={t('widgets.terms')} hint={t('widgets.termsHint', { max: TERMS_MAX.toLocaleString(currentLocale()) })}>
              <Textarea rows={4} value={terms} placeholder={'[de]\nAdd Staff = Mitarbeiter hinzufügen\nSettings = Einstellungen'} onChange={(event) => setTerms(event.target.value)} />
            </Label>
            {/* Only where a host vouches for the visitor: an anonymous widget
                has nobody to say anything about. */}
            {identity === 'signed' && (
              <Label label={t('widgets.customerFields')} hint={t('widgets.customerFieldsHint')}>
                <Textarea rows={3} value={customerFields} placeholder={'plan: Plan\nstatus: Status'} onChange={(event) => setCustomerFields(event.target.value)} />
              </Label>
            )}
            {assistant === 'answer' && (
              <Label label={t('widgets.budget')} hint={t('widgets.budgetHint')}>
                <Input type="number" min={0} max={10000} value={budget} onChange={(event) => setBudget(event.target.value)} />
              </Label>
            )}
            {/* What is asked again after a change to anything above. */}
            <Label label={t('widgets.tests')} hint={t('widgets.testsHint', { max: TEST_QUESTIONS_MAX })}>
              <Textarea rows={4} value={tests} placeholder={t('widgets.testsPlaceholder')} onChange={(event) => setTests(event.target.value)} />
            </Label>
            {testsDropped > 0 && <p className="m-0 text-label text-warn">{t('widgets.testsDropped', { count: testsDropped, max: TEST_QUESTIONS_MAX, chars: TEST_QUESTION_CHARS })}</p>}
            {widget && (modelOn && aiSwitch
              ? <WidgetChecks widgetId={widget.id} lines={testLines} disabled={!valid} save={save} />
              : <p className="m-0 text-label text-warn">{t('widgets.assistantNeeds')}</p>)}
            {widget && <WidgetUsage widgetId={widget.id} />}
          </>
        )}
        <Label label={t('widgets.replyTo')} hint={t('widgets.replyToHint')}>
          <Input type="email" value={replyTo} placeholder="support@example.com" onChange={(event) => setReplyTo(event.target.value)} />
        </Label>
        <label className={checkRow}>
          <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
          <span>
            <span>{t('widgets.enabled')}</span>
            <span className="text-label text-muted">{t('widgets.enabledHint')}</span>
          </span>
        </label>
      </div>
      {dialog}
    </Sheet>
  );
}
