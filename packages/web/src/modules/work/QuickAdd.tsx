import { useEffect, useMemo, useState } from 'react';
import { coversProject, labelApplies, PRIORITIES, parseQuickAdd, QUICK_ADD_SYNTAX, type Priority, type Template } from '@kolibri/shared';
import { byId, list, useQuery } from '../../kernel/sync/store';
import { createTask, defaultStateId } from '../../kernel/sync/mutations';
import { api } from '../../kernel/sync/api';
import { pull } from '../../kernel/sync/sync';
import { priorityKey, useI18n } from '../../kernel/i18n/i18n';
import { useProjectPeople, useTurnedAway } from '../../kernel/identity/project-people';
import { useMe, useMembers, useSession } from '../../kernel/identity/session';
import { MarkdownEditor } from '../pages/Markdown';
import { gateNew, gateSentence } from '../planning/needs';
import { fromTemplate, projectOf, projectsForTasks, standsIn } from './from-template';
import { useStates } from './task-parts';
import { Button } from '../../kernel/design-system/ui/button';
import { Input } from '../../kernel/design-system/ui/field';
import { Avatar } from '../../kernel/design-system/ui/avatar';
import { Icon } from '../../kernel/design-system/ui/icon';
import { MenuButton, type MenuItem } from '../../kernel/design-system/ui/menu-button';
import { PriorityBars, StateDot } from '../../kernel/design-system/ui/marks';
import { Sheet } from '../../kernel/design-system/ui/sheet';
import { useToast } from '../../kernel/design-system/ui/toast';
import { Chip } from '../../kernel/design-system/ui/chip';
import { today } from '../../kernel/design-system/format';
import { DateField } from '../../kernel/design-system/ui/date-field';

const LAST_PROJECT_KEY = 'kolibri.last-project';

/**
 * Create a task from anywhere (`c` or the + button). Everything is optional
 * except the title — filling in details later is the normal case.
 */
export function QuickAdd({ onClose, projectId: initialProject, cycleId }: { onClose: () => void; projectId?: string; cycleId?: string }) {
  const { t, locale } = useI18n();
  const { workspaceId } = useSession();
  const me = useMe();
  const members = useMembers();
  const toast = useToast();
  const turnedAway = useTurnedAway();

  // Somewhere a task can go — in the menu, through a `#KEY` token, and where the sheet stands.
  const projects = useQuery(() => projectsForTasks(workspaceId), [workspaceId]);
  /** The sprint the sheet was opened from, where it is one of the project the task goes to. */
  const cycleOf = (goes: string) => {
    const cycle = byId('cycle', cycleId);
    return cycle && coversProject(cycle, goes) ? cycle.id : undefined;
  };
  const start = () => {
    const inCycle = projects.filter((one) => cycleOf(one.id));
    return standsIn(inCycle.length ? inCycle : projects, initialProject, localStorage.getItem(LAST_PROJECT_KEY));
  };
  const [projectId, setProjectId] = useState(start);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<Priority>('none');
  const [assignees, setAssignees] = useState<string[]>([]);
  const [stateId, setStateId] = useState<string | undefined>(undefined);
  const [due, setDue] = useState('');
  const [more, setMore] = useState(false);
  const [applying, setApplying] = useState(false);
  /** The project was chosen here, and is not only the one the sheet opened with. */
  const [chosen, setChosen] = useState(false);

  const states = useStates(projectId);

  const labels = useQuery(
    () => list('label', (row) => row.workspace_id === workspaceId && labelApplies(row, 'task')),
    [workspaceId],
  );

  /**
   * What the line says, as it is typed.
   *
   * The parser never invents a field, so `??` here is exactly right: a token
   * wins where one was typed, and every dropdown keeps whatever it was set to
   * otherwise. Typing `!high` and then choosing *Low* from the menu leaves the
   * `!high` visible in the box, which is why the token wins — the alternative
   * is a form that disagrees with the words next to it.
   */
  const vocabulary = useMemo(() => ({
    today: today(),
    meId: me,
    people: members.map((member) => ({ id: member.id, name: member.name, email: member.email })),
    projects: projects.map((row) => ({ id: row.id, key: row.key, name: row.name })),
    labels: labels.map((row) => ({ id: row.id, name: row.name })),
  }), [me, members, projects, labels]);
  const spoken = useMemo(() => parseQuickAdd(title, vocabulary), [title, vocabulary]);
  const scope = spoken.projectId ?? projectId;
  const { people, invite } = useProjectPeople(scope);
  const parsed = useMemo(() => {
    /*
     * Twice, and the second time with the labels narrowed to one project, and
     * the people to those who can open it.
     *
     * A label belongs to a project, so a workspace with three projects has
     * three rows called `bug` — and the parser drops a token that matches more
     * than one, because two labels of the same name are not something it can
     * choose between. That made `*bug` do nothing at all in any workspace with
     * more than one project, silently, since the word looked like it had been
     * understood right up until the task arrived without it.
     *
     * The project is what settles it, and the project may be in the line: the
     * first pass is only there to find `#KEY`. Both passes are pure and run on
     * a string somebody is still typing, so this costs nothing worth counting.
     */
    return parseQuickAdd(title, {
      ...vocabulary,
      people: people.map((person) => ({ id: person.id, name: person.name, email: person.email })),
      labels: labels
        .filter((row) => !row.project_id || row.project_id === scope)
        .map((row) => ({ id: row.id, name: row.name })),
    });
  }, [title, vocabulary, people, labels, scope]);
  // Named in the line, or chosen before the project was another one: said rather than dropped.
  const mayHaveIt = new Set(people.map((person) => person.id));
  const picked = assignees.filter((id) => mayHaveIt.has(id));
  const outside = [...new Set([...spoken.assignees, ...assignees])].filter((id) => !mayHaveIt.has(id));

  const effective = {
    projectId: parsed.projectId ?? projectId,
    priority: parsed.priority ?? priority,
    assignees: parsed.assignees.length ? parsed.assignees : picked,
    due: parsed.dueDate ?? due,
  };
  // None where it was closed to this person or put away under the open sheet. What
  // is written stays, and goes nowhere until another one is chosen.
  const project = projects.find((p) => p.id === effective.projectId);
  const nowhere = !projects.length ? t('quickAdd.needProject') : projectId && !project ? t('quickAdd.projectGone') : null;
  const written = !!title.trim() || !!description.trim();

  // Templates for the project it says above, plus the workspace-wide ones.
  const templates = useQuery(
    () => list('template', (row) => row.workspace_id === workspaceId && !row.archived
      && (!row.project_id || row.project_id === effective.projectId)),
    [workspaceId, effective.projectId],
  );

  useEffect(() => {
    if (!projectId && projects[0]) setProjectId(start());
  }, [projects, projectId]);

  useEffect(() => setStateId(defaultStateId(projectId)), [projectId]);

  const submit = (keepOpen = false) => {
    if (!parsed.title.trim() || !project) return;
    const column = parsed.projectId && parsed.projectId !== projectId ? undefined : stateId;
    const asked = gateNew(project.id, column, { assignees: effective.assignees, due_date: effective.due || null });
    if (asked.kept.length) { toast(gateSentence(asked, t, locale)); return; }
    createTask({
      project_id: project.id,
      title: parsed.title.trim(),
      description: description.trim() || undefined,
      priority: effective.priority,
      assignees: effective.assignees,
      labels: parsed.labels.length ? parsed.labels : undefined,
      // A state chosen for the old project is not a state in the new one: it
      // belongs to the project, and `#KEY` can change which project this is
      // after it was picked.
      state_id: column,
      due_date: effective.due || null,
      cycle_id: cycleOf(project.id) ?? null,
      recurrence: parsed.recurrence,
    }, me);
    localStorage.setItem(LAST_PROJECT_KEY, project.id);
    toast([t('quickAdd.added', { project: project.name }), gateSentence(asked, t, locale)].filter(Boolean).join('. '));
    if (keepOpen) {
      setTitle('');
      setDescription('');
      setDue('');
    } else {
      onClose();
    }
  };

  /**
   * A template, on top of what is on the sheet already. The task goes where
   * somebody has said, then where the template says, and then where the sheet
   * stands. The sheet stays open until the task is there: what was typed is on it.
   *
   * What the sheet says about people is about its own project. Where the
   * template leads to another, whoever was named and cannot open that one is
   * said before anything is filed, and the message names the project.
   */
  const pick = async (template: Template) => {
    const goes = parsed.projectId ?? (chosen ? projectId : projectOf(template) ?? projectId);
    const there = projects.find((p) => p.id === goes);
    if (!there) return;
    const elsewhere = goes !== project?.id;
    const typed = [...new Set([...spoken.assignees, ...parsed.assignees])];
    const people = elsewhere ? (typed.length ? typed : assignees) : effective.assignees;
    if (elsewhere && turnedAway(people, goes)) return;
    const column = goes === projectId && stateId !== defaultStateId(projectId) ? stateId : undefined;
    const asked = gateNew(goes, column, {
      assignees: [...people, ...(template.assignees ?? [])],
      due_date: effective.due || (template.due_in_days == null ? null : today()),
      estimate: template.estimate,
    });
    if (asked.kept.length) { toast(gateSentence(asked, t, locale)); return; }
    setApplying(true);
    try {
      const task = await api.applyTemplate(template.id, fromTemplate(goes, {
        title: parsed.title, description, labels: parsed.labels, assignees: people, due: effective.due,
        priority: parsed.priority ?? (priority === 'none' ? undefined : priority),
        stateId: column, cycleId: cycleOf(goes), recurrence: parsed.recurrence,
      }));
      await pull();
      toast(t(elsewhere ? 'tpl.usedIn' : 'tpl.used', { identifier: task.identifier, project: there.name }));
      onClose();
    } catch (error) {
      toast(error instanceof Error ? error.message : t('common.somethingWentWrong'));
    } finally {
      setApplying(false);
    }
  };

  const projectItems: MenuItem[] = projects.map((p) => ({
    id: p.id,
    label: `${p.icon ?? ''} ${p.name}`.trim(),
    hint: p.key,
    selected: p.id === project?.id,
    onSelect: () => { setProjectId(p.id); setChosen(true); },
  }));

  const memberItems: MenuItem[] = [...people.map((member) => ({
    id: member.id,
    label: member.name,
    selected: assignees.includes(member.id),
    icon: <Avatar user={member} size={20} />,
    onSelect: () => setAssignees((current) => (current.includes(member.id) ? current.filter((id) => id !== member.id) : [...current, member.id])),
    keepOpen: true,
  })), ...invite];

  return (
    <Sheet
      title={t('quickAdd.title')}
      onClose={onClose}
      dirty={written}
      footer={
        <>
          <Button onClick={() => submit(true)} disabled={!parsed.title.trim() || !project} title={t('quickAdd.saveAndNewHint')}>
            {t('quickAdd.saveAndNew')}
          </Button>
          <Button variant="primary" onClick={() => submit(false)} disabled={!parsed.title.trim() || !project}>
            {t('quickAdd.create')}
          </Button>
        </>
      }
    >
      {nowhere && <p role="status" className="mb-2.5 text-muted">{nowhere}</p>}
      {(projects.length > 0 || written) && (
        <>
          <Input
            autoFocus
            placeholder={t('quickAdd.placeholder')}
            aria-label={t('task.titleLabel')}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => {
              // Plain Enter creates too; not while an IME is still composing the word.
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                submit(false);
              }
            }}
            className="text-input mb-2.5"
          />

          {/* What the line was read as. Shown rather than only applied, because a
              parser that quietly changes the priority is a parser nobody
              trusts — and the token is still in the box to be deleted. */}
          {parsed.found.length > 0 && (
            <p className="flex items-center flex-wrap gap-1.5 mb-2.5 text-label text-muted">
              <Icon name="sparkle" size={13} />
              {t('quickAdd.read')}
              {parsed.found.map((entry) => (
                <Chip key={`${entry.kind}-${entry.token}`} title={entry.token}>{entry.label}</Chip>
              ))}
            </p>
          )}
          {!parsed.found.length && title.trim().length > 2 && (
            <p className="mb-2.5 text-label text-muted font-mono truncate">{QUICK_ADD_SYNTAX}</p>
          )}

          {outside.length > 0 && project && (
            <p role="status" className="mb-2.5 flex flex-wrap items-center gap-1.5 text-label text-soft">
              {t('people.cannotHave', {
                count: outside.length, project: project.name,
                names: new Intl.ListFormat(locale, { type: 'conjunction' }).format(outside.map((id) => members.find((member) => member.id === id)?.name ?? t('common.someone'))),
              })}
              {invite.map((row) => <Button key={row.id} size="sm" onClick={row.onSelect}>{t('people.invite')}</Button>)}
            </p>
          )}

          <div className="flex items-center flex-wrap gap-1.5 mb-2.5">
            <MenuButton items={projectItems} variant="secondary" size="sm" search>
              <span>{project ? `${project.icon ?? ''} ${project.name}` : t('quickAdd.project')}</span>
              <Icon name="chevronDown" size={13} />
            </MenuButton>

            <MenuButton
              variant="secondary" size="sm"
              items={states.map((state) => ({
                id: state.id,
                label: state.name,
                icon: <StateDot group={state.group_key} color={state.color} />,
                selected: state.id === stateId,
                onSelect: () => setStateId(state.id),
              }))}
            >
              <StateDot group={states.find((s) => s.id === stateId)?.group_key} color={states.find((s) => s.id === stateId)?.color} />
              {states.find((s) => s.id === stateId)?.name ?? t('task.state')}
            </MenuButton>

            <MenuButton
              variant="secondary" size="sm"
              items={PRIORITIES.map((value) => ({
                id: value,
                label: t(priorityKey(value)),
                icon: <PriorityBars priority={value} />,
                selected: value === effective.priority,
                onSelect: () => setPriority(value),
              }))}
            >
              <PriorityBars priority={effective.priority} />
              {t(priorityKey(effective.priority))}
            </MenuButton>

            <MenuButton items={memberItems} variant="secondary" size="sm" search>
              <Icon name="users" size={14} />
              {effective.assignees.length ? t('quickAdd.assigned', { count: effective.assignees.length }) : t('quickAdd.assign')}
            </MenuButton>

            {/* Every other control in this row says what it is. This one said it
                only to a screen reader: an empty `type="date"` draws a
                placeholder on some browsers and nothing at all on others, so on
                a phone it arrived as a blank box between two labelled chips and
                read as a field that had failed to load. The word is the fix. */}
            <label className="flex items-center gap-1.5 text-label">
              <span className="text-muted">{t('task.due')}</span>
              <DateField
                soon
                className="w-[152px]" label={t('task.due')}
                value={effective.due} onChange={(value) => setDue(value ?? '')}
              />
            </label>

            <MenuButton
              variant="secondary" size="sm"
              disabled={applying || !project}
              empty={t('tpl.pickEmpty')}
              items={templates.map((template) => ({
                id: template.id,
                label: `${template.icon ?? '📋'} ${template.name}`,
                onSelect: () => void pick(template),
              }))}
            >
              <Icon name="copy" size={13} /> {t('tpl.pick')}
            </MenuButton>
          </div>

          {more ? (
            <MarkdownEditor value={description} onChange={setDescription} projectId={project?.id} minHeight={110} placeholder={t('quickAdd.descriptionPlaceholder')} label={t('task.description')} />
          ) : (
            <Button variant="ghost" size="sm" onClick={() => setMore(true)}>
              <Icon name="plus" size={13} /> {t('quickAdd.addDescription')}
            </Button>
          )}
        </>
      )}
    </Sheet>
  );
}
