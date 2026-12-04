import { useEffect, useMemo, useRef, useState } from 'react';
import { asIdentifier, matchesTerms, pageExcerpt, parseTerms, pathOf } from '@kolibri/shared';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { useNavigate } from 'react-router-dom';
import { byId, list, useQuery } from './kernel/sync/store';
import { createPage } from './kernel/sync/mutations';
import { useOpenTask } from './kernel/design-system/navigation';
import { DESTINATIONS, enabled } from './kernel/design-system/nav';
import { useCanWrite, useFeatures, useMe, useSession } from './kernel/identity/session';
import { useT } from './kernel/i18n/i18n';
import { Icon } from './kernel/design-system/ui/icon';
import { StateDot } from './kernel/design-system/ui/marks';
import { stateOf } from './modules/work/task-parts';

interface Command {
  id: string;
  icon: string;
  title: string;
  hint?: string;
  run: () => void;
}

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
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const ran = useRef(false);

  const tasks = useQuery(() => list('task', (t) => t.workspace_id === workspaceId && !t.archived), [workspaceId]);
  const projects = useQuery(() => list('project', (p) => p.workspace_id === workspaceId), [workspaceId]);
  const pages = useQuery(() => list('page', (p) => p.workspace_id === workspaceId && !p.archived), [workspaceId]);

  const commands = useMemo<Command[]>(() => {
    const go = (path: string) => () => {
      navigate(path);
      onClose();
    };
    // The sidebar's places, from the same list (UX-06), with Portfolio on the sidebar's condition.
    const navigation: Command[] = [
      { id: 'nav-my', icon: 'home', title: t('nav.myWork'), run: go('/') },
      { id: 'nav-inbox', icon: 'inbox', title: t('nav.inbox'), run: go('/inbox') },
      { id: 'nav-search', icon: 'search', title: t('nav.search'), run: go('/search') },
      ...enabled(DESTINATIONS, has).map((item) => ({ id: `nav-${item.to}`, icon: item.icon, title: t(item.label), run: go(item.to) })),
      ...(projects.filter((project) => !project.archived).length > 1
        ? [{ id: 'nav-portfolio', icon: 'target', title: t('nav.portfolio'), run: go('/portfolio') }]
        : []),
      { id: 'nav-settings', icon: 'settings', title: t('nav.settings'), run: go('/settings') },
      ...(canWrite ? [
        {
          id: 'new-task', icon: 'plus', title: t('nav.newTask'),
          run: () => {
            onClose();
            window.dispatchEvent(new CustomEvent('kolibri:new-task'));
          },
        },
        {
          id: 'new-page', icon: 'plus', title: t('project.newPage'),
          run: () => {
            navigate(`/pages/${createPage({ title: t('common.untitled') }, me)}`);
            onClose();
          },
        },
      ] : []),
      { id: 'nav-new-project', icon: 'plus', title: t('nav.newProject'), run: go('/projects/new') },
    ];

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
        icon: 'check',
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
        icon: 'folder',
        title: `${project.icon ?? ''} ${project.name}`.trim(),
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
        icon: 'page',
        title: page.title,
        // Where it hangs rather than that it is a page: the icon says that, and
        // two pages of one name are told apart by their place.
        hint: pathOf(page.id, (id) => byId('page', id), t('common.untitled')) || t('page.title'),
        run: go(`/pages/${page.id}`),
      }));

    // The palette answers from the local cache, which is fast and does not
    // know what is inside a description or a comment. Rather than end at "no
    // match", it hands the same words to the search screen, which does.
    const fullText: Command[] = terms.length
      ? [{
        id: 'search-all',
        icon: 'search',
        title: t('search.paletteAll', { query: query.trim() }),
        run: go(`/search?q=${encodeURIComponent(query.trim())}`),
      }]
      : [];

    return [
      ...taskCommands,
      ...projectCommands,
      ...pageCommands,
      ...navigation.filter((command) => match(command.title)),
      ...fullText,
    ];
  }, [query, tasks, projects, pages, navigate, openTask, onClose, t, has, canWrite, me]);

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
        <DialogPrimitive.Overlay className="palette">
          <DialogPrimitive.Content
            className="box"
            aria-describedby={undefined}
            onKeyDown={onKeyDown}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              // A command that ran has moved on (a new screen, a sheet); only a dismissal goes back.
              if (!ran.current && opener?.isConnected) opener.focus();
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
                    <button
                      key={command.id}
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
                      <Icon name={command.icon} size={15} />
                      <span className="flex-1 min-w-0 truncate">{command.title}</span>
                      {command.hint && <span className="text-muted mono font-mono text-label">{command.hint}</span>}
                    </button>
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

/** Tiny status marker reused in search results. */
export function TaskGlyph({ taskId }: { taskId: string }) {
  const task = useQuery(() => list('task', (t) => t.id === taskId)[0], [taskId]);
  const state = task ? stateOf(task) : undefined;
  return <StateDot group={state?.group_key} color={state?.color} />;
}
