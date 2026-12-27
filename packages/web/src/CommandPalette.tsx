import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { asIdentifier, matchesTerms, pageExcerpt, parseTerms, pathOf, RULE_VERSION, type Task } from '@kolibri/shared';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { useNavigate } from 'react-router-dom';
import { byId, list, useQuery } from './kernel/sync/store';
import { createPage } from './kernel/sync/mutations';
import { useActiveProject } from './kernel/design-system/active-project';
import { useOpenedTask, useOpenTask } from './kernel/design-system/navigation';
import { DESTINATIONS, enabled } from './kernel/design-system/nav';
import { goBackTo, openedFrom, openerNow } from './kernel/design-system/way-back';
import { useCanWrite, useFeatures, useMe, useSession } from './kernel/identity/session';
import { useT, type TranslationKey } from './kernel/i18n/i18n';
import { useRecents } from './kernel/search/recents';
import { Icon } from './kernel/design-system/ui/icon';
import { StateDot } from './kernel/design-system/ui/marks';
import { ProjectMark } from './kernel/design-system/ui/project-mark';
import { builtIn, pressable } from './modules/automation/built';
import { openRule } from './modules/automation/host-events';
import { useMayEdit } from './modules/automation/use-may-edit';
import { stateOf } from './modules/work/task-parts';
import { tickedTasks } from './modules/work/ticked';

interface Command {
  id: string;
  /** What stands in front of it: a drawing, or a task's own state. */
  mark: ReactNode;
  title: string;
  hint?: string;
  /** Other words somebody may look for it by. Never shown. */
  words?: string;
  /** The heading it stands under. Commands of one section are always neighbours. */
  section: TranslationKey;
  run: () => void;
}

/** How many of the last places are offered before anything is typed. */
const RECENT = 7;

/**
 * ⌘K search over everything already in the local cache — so it answers while
 * offline and never waits for a request.
 *
 * It reads what was typed with the same `parseTerms` the search screen and the
 * server use, which it did not used to: the filter here was one `includes` over
 * the whole string, so `des rev` found nothing, `Müller` had to be spelt with
 * the umlaut, and `WEB 12` missed `WEB-12` because of the hyphen. Three
 * different ways of saying "that is not how typing works", all fixed by asking
 * the one question the rest of the box already asks.
 *
 * A task named outright comes first. `FEE-1` into this field and Enter is the
 * shortest path from anywhere in the app to that task, which is the thing this
 * palette is for.
 */
export function CommandPalette({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const navigate = useNavigate();
  const openTask = useOpenTask();
  const { workspaceId } = useSession();
  const me = useMe();
  const has = useFeatures();
  const canWrite = useCanWrite();
  const listRef = useRef<HTMLDivElement>(null);
  // Radix returns focus only to a Dialog.Trigger, and the palette has none: ⌘K opens it from anywhere.
  const [opener] = useState(openerNow);
  const ran = useRef(false);

  const tasks = useQuery(() => list('task', (t) => t.workspace_id === workspaceId && !t.archived), [workspaceId]);
  const projects = useQuery(() => list('project', (p) => p.workspace_id === workspaceId), [workspaceId]);
  const pages = useQuery(() => list('page', (p) => p.workspace_id === workspaceId && !p.archived), [workspaceId]);

  const mayEdit = useMayEdit();
  const built = useQuery(() => builtIn(workspaceId, mayEdit), [workspaceId, mayEdit]);
  const activeProject = useActiveProject();
  const opened = useOpenedTask();
  const onTask = useQuery(() => {
    const task = opened ? byId('task', opened) : undefined;
    return { task, buttons: canWrite && task ? pressable([task]) : [] };
  }, [opened, canWrite]);
  const [ticked] = useState(tickedTasks);
  const onTicked = useQuery(() => {
    const picked = ticked.map((id) => byId('task', id)).filter((task): task is Task => !!task);
    return { count: picked.length, buttons: pressable(picked) };
  }, [ticked]);

  const recents = useRecents(workspaceId, RECENT);

  const commands = useMemo<Command[]>(() => {
    const go = (path: string) => () => {
      navigate(path);
      onClose();
    };
    const icon = (name: string) => <Icon name={name} size={16} />;
    // The things somebody opens this to do, before the places they could go.
    const actions: Command[] = [
      ...(canWrite ? [
        {
          id: 'new-task', section: 'palette.actions' as const, mark: icon('plus'), title: t('nav.newTask'), hint: 'C',
          run: () => {
            onClose();
            window.dispatchEvent(new CustomEvent('kolibri:new-task'));
          },
        },
        {
          id: 'new-page', section: 'palette.actions' as const, mark: icon('page'), title: t('project.newPage'),
          run: () => {
            navigate(`/pages/${createPage({ title: t('common.untitled') }, me)}`);
            onClose();
          },
        },
        {
          id: 'new-rule', section: 'palette.actions' as const, mark: icon('bolt'), title: t('rule.new'),
          // For the project somebody is in, as a new task is.
          run: () => {
            onClose();
            openRule({ seed: { project_id: activeProject ?? null, definition: { v: RULE_VERSION, when: { on: 'entered' }, if: [], then: [], options: {} } } });
          },
        },
      ] : []),
      { id: 'nav-new-project', section: 'palette.actions', mark: icon('folder'), title: t('nav.newProject'), run: go('/projects/new') },
    ];
    // The places the rail and its panel have, from the same list (UX-06).
    const navigation: Command[] = [
      ...enabled(DESTINATIONS, has, projects.filter((project) => !project.archived).length)
        .map((item) => ({ id: `nav-${item.to}`, section: 'palette.places' as const, mark: icon(item.icon), title: t(item.label), run: go(item.to) })),
      { id: 'nav-search', section: 'palette.places', mark: icon('search'), title: t('nav.search'), run: go('/search') },
      { id: 'nav-settings', section: 'palette.places', mark: icon('settings'), title: t('nav.settings'), run: go('/settings') },
    ];

    // Where rules, templates and webhooks are looked after. Settings pages are
    // not places somebody goes to, but this one is looked for by what is on it.
    const rulesScreen: Command = {
      id: 'nav-rules', section: 'palette.places', mark: icon('bolt'), title: t('settings.tabAutomation'), hint: t('nav.settings'),
      words: t('palette.rulesWords'), run: go('/settings?tab=automation'),
    };

    const terms = parseTerms(query);
    const match = (text: string) => matchesTerms(text, terms);
    // What the query spells out, if it spells a task's name. Compared against
    // the row rather than trusted: a workspace with no `FEE` project has no
    // `FEE-1`, and then it is three characters and a number like any other.
    const named = query.trim().split(/\s+/).map(asIdentifier).filter(Boolean);

    const taskCommands = tasks
      .filter((task) => match(`${task.identifier} ${task.title}`))
      // The task somebody named outright, ahead of the twenty the words turned
      // up — and before the slice, so it cannot be the twenty-first.
      .sort((a, b) => Number(named.includes(b.identifier)) - Number(named.includes(a.identifier)))
      .slice(0, 20)
      .map((task) => ({
        id: task.id,
        section: 'palette.tasks' as const,
        // Its own state. It was a tick for every one of them, so a list of
        // open work read as a list of finished work.
        mark: <StateDot group={stateOf(task)?.group_key} color={stateOf(task)?.color} />,
        title: task.title,
        hint: task.identifier,
        run: () => {
          openTask(task);
          onClose();
        },
      }));

    const projectCommands = projects
      .filter((project) => match(`${project.name} ${project.key}`))
      .slice(0, 8)
      .map((project) => ({
        id: project.id,
        section: 'palette.projects' as const,
        mark: <ProjectMark project={project} size={18} />,
        title: project.name,
        hint: project.key,
        run: go(`/projects/${project.id}`),
      }));

    const pageCommands = pages
      // `pageExcerpt` and not `excerpt`: an HTML page read raw makes the palette
      // match on `div` and `colspan` rather than on what the page says.
      .filter((page) => match(`${page.title} ${pageExcerpt(page.content, page.format, 200)}`))
      .slice(0, 8)
      .map((page) => ({
        id: page.id,
        section: 'palette.pages' as const,
        mark: icon('page'),
        title: page.title,
        // Where it hangs rather than that it is a page: the icon says that, and
        // two pages of one name are told apart by their place.
        hint: pathOf(page.id, (id) => byId('page', id), t('common.untitled')) || t('page.title'),
        run: go(`/pages/${page.id}`),
      }));

    // For the ones that are ticked before the one that is open beside them.
    const pressCommands: Command[] = [
      ...onTicked.buttons.filter((button) => match(button.name)).map((button): Command => ({
        id: `press-ticked-${button.id}`,
        section: 'palette.ticked',
        mark: button.icon || icon('bolt'),
        title: t('palette.pressTicked', { name: button.name, count: onTicked.count }),
        run: () => { onClose(); button.press(); },
      })),
      ...onTask.buttons.filter((button) => match(button.name)).map((button): Command => ({
        id: `press-${button.id}`,
        section: 'palette.buttons',
        mark: button.icon || icon('bolt'),
        title: button.name,
        hint: onTask.task?.identifier,
        run: () => { onClose(); button.press(); },
      })),
    ];

    const builtCommands = built.filter((entry) => match(entry.name)).slice(0, 8).map((entry) => ({
      id: entry.id,
      section: 'palette.rules' as const,
      mark: entry.icon || icon(entry.what === 'template' ? 'agenda' : 'bolt'),
      // A button's name reads as pressing it. This entry does not, and neither
      // does one that only leads to where it is written down.
      title: !entry.open ? t('palette.inSettings', { name: entry.name })
        : entry.what === 'button' ? t('palette.editButton', { name: entry.name }) : entry.name,
      hint: entry.project ? projects.find((project) => project.id === entry.project)?.key : undefined,
      run: entry.open ? () => { onClose(); entry.open!(); } : go('/settings?tab=automation'),
    }));

    // The palette answers from the local cache, which is fast and does not
    // know what is inside a description or a comment. Rather than end at "no
    // match", it hands the same words to the search screen, which does.
    const fullText: Command[] = terms.length
      ? [{
        id: 'search-all',
        section: 'palette.everywhere',
        mark: icon('search'),
        title: t('search.paletteAll', { query: query.trim() }),
        run: go(`/search?q=${encodeURIComponent(query.trim())}`),
      }]
      : [];

    // Nothing typed: where you just were, then what you can do. It opened with
    // twenty tasks in the order the store happened to hold them.
    if (!terms.length) {
      return [
        ...recents.map((item): Command => ({
          id: `recent-${item.key}`,
          section: 'nav.recent',
          mark: icon(item.icon),
          title: item.label,
          hint: item.hint,
          // A task opens over the screen it was asked for on, as it does from a list.
          run: () => {
            if (item.to.startsWith('/t/')) openTask({ id: item.to.slice(3) });
            else navigate(item.to);
            onClose();
          },
        })),
        ...pressCommands,
        ...actions,
        ...navigation,
      ];
    }

    return [
      ...pressCommands,
      ...taskCommands,
      ...projectCommands,
      ...pageCommands,
      ...builtCommands,
      ...actions.filter((command) => match(command.title)),
      ...[...navigation, rulesScreen].filter((command) => match(`${command.title} ${command.words ?? ''}`)),
      ...fullText,
    ];
  }, [query, tasks, projects, pages, built, onTask, onTicked, recents, navigate, openTask, onClose, t, has, canWrite, activeProject, me]);

  useEffect(() => setActive(0), [query]);

  const choose = (command: Command) => {
    ran.current = true;
    command.run();
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive((current) => Math.min(current + 1, commands.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((current) => Math.max(current - 1, 0));
    } else if (event.key === 'Enter' && commands[active]) {
      event.preventDefault();
      choose(commands[active]);
    }
  };

  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  // A real modal dialog (UX-05): focus trapped, the page behind hidden, Escape and the backdrop close it.
  return (
    <DialogPrimitive.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="palette" data-passing="" ref={openedFrom(opener)}>
          <DialogPrimitive.Content
            className="box"
            aria-describedby={undefined}
            onKeyDown={onKeyDown}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              // A command that ran has moved on (a new screen, a sheet) and has the focus there,
              // unless what it opens is still on its way: that goes back to where the focus is by then.
              if (!ran.current || document.activeElement === document.body) goBackTo(opener);
            }}
          >
            <DialogPrimitive.Title className="sr-only">{t('guide.key.palette')}</DialogPrimitive.Title>
            <input
              role="combobox"
              aria-label={t('search.title')}
              aria-expanded={commands.length > 0}
              aria-controls={commands.length ? 'palette-results' : undefined}
              aria-autocomplete="list"
              aria-activedescendant={commands[active] ? `palette-option-${active}` : undefined}
              placeholder={t('search.palettePlaceholder')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <div className="results menu" ref={listRef} style={{ position: 'static', border: 'none', boxShadow: 'none', maxHeight: 'none' }}>
              {commands.length === 0 ? (
                <div className="section">{t('search.paletteNoResults', { query })}</div>
              ) : (
                <div id="palette-results" role="listbox" aria-label={t('guide.key.palette')}>
                  {commands.map((command, index) => (
                    <Fragment key={command.id}>
                    {/* Said by the option too, for a reader who hears one row at a time. */}
                    {command.section !== commands[index - 1]?.section && (
                      <div className="section" role="presentation">{t(command.section)}</div>
                    )}
                    <button
                      id={`palette-option-${index}`}
                      type="button"
                      role="option"
                      aria-selected={index === active}
                      tabIndex={-1}
                      className={index === active ? 'highlight' : ''}
                      // The field keeps focus, so the combobox's active option stays what is announced.
                      onMouseDown={(event) => event.preventDefault()}
                      onPointerEnter={() => setActive(index)}
                      onClick={() => choose(command)}
                    >
                      <span className="grid w-5 flex-none place-items-center">{command.mark}</span>
                      <span className="flex-1 min-w-0 truncate">{command.title}</span>
                      {command.hint && <span className="text-muted mono font-mono text-label">{command.hint}</span>}
                    </button>
                    </Fragment>
                  ))}
                </div>
              )}
            </div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Overlay>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
