/**
 * The projects, as the tree they are.
 *
 * Sub-projects sit under their parent, a branch folds, a project can be dragged
 * under another, and a task's card can be dropped on one to file it there. It
 * was in the shell, which is where a tree with two drag protocols has least
 * business being; the panel beside the rail and the Projects area on a phone
 * both draw it from here.
 */
import { useMemo, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { isDoneGroup } from '@kolibri/shared';
import { byId as byIdStore, list, useQuery } from '../../kernel/sync/store';
import { update } from '../../kernel/sync/mutations';
import { useCanWrite, useSession } from '../../kernel/identity/session';
import { useT } from '../../kernel/i18n/i18n';
import { isDrag, idFrom, PROJECT_DRAG, startDrag, TASK_DRAG } from '../../kernel/design-system/drag';
import { Button } from '../../kernel/design-system/ui/button';
import { Icon } from '../../kernel/design-system/ui/icon';
import { MenuButton } from '../../kernel/design-system/ui/menu-button';
import { cn } from '../../kernel/design-system/cn';
import { navCount, navItem } from '../../kernel/design-system/ui/nav';
import { ProjectMark } from '../../kernel/design-system/ui/project-mark';
import { useRefile } from './task-parts';

/** Which project branches this device has folded. Never synced — see below. */
const COLLAPSED_KEY = 'kolibri.collapsed-projects';

export function ProjectTree() {
  const t = useT();
  const navigate = useNavigate();
  const { workspaceId } = useSession();
  const canWrite = useCanWrite();
  // The same move the card's own menu makes — see `useRefile`.
  const refile = useRefile();

  const projects = useQuery(
    () => list('project', (p) => p.workspace_id === workspaceId && !p.archived).sort((a, b) => a.name.localeCompare(b.name)),
    [workspaceId],
  );
  const open = useQuery(() => {
    const counts = new Map<string, number>();
    for (const task of list('task', (row) => row.workspace_id === workspaceId && !row.archived)) {
      if (!task.project_id || isDoneGroup(byIdStore('state', task.state_id)?.group_key)) continue;
      counts.set(task.project_id, (counts.get(task.project_id) ?? 0) + 1);
    }
    return counts;
  }, [workspaceId]);

  /**
   * Which branches are folded, kept on this device.
   *
   * Not synced, and that is the point: whether *I* have the marketing tree
   * collapsed is not a fact about the workspace, and pushing it as one would
   * mean two people fighting over a chevron.
   */
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]') as string[]);
    } catch {
      return new Set();
    }
  });
  const toggleCollapsed = (id: string) => setCollapsed((current) => {
    const next = new Set(current);
    if (!next.delete(id)) next.add(id);
    try { localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next])); } catch { /* private window */ }
    return next;
  });

  const [dragging, setDragging] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  const nested = useMemo(() => {
    const known = new Set(projects.map((project) => project.id));
    const children = new Map<string | null, typeof projects>();
    for (const project of projects) {
      const parent = project.parent_id && known.has(project.parent_id) ? project.parent_id : null;
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent)!.push(project);
    }
    const out: { project: (typeof projects)[number]; depth: number; hasChildren: boolean }[] = [];
    const walk = (parent: string | null, depth: number): void => {
      for (const project of children.get(parent) ?? []) {
        const hasChildren = (children.get(project.id) ?? []).length > 0;
        out.push({ project, depth, hasChildren });
        // A folded branch is not walked, so its children are absent from the
        // list rather than hidden by CSS — which is what keeps the keyboard
        // and a screen reader agreeing with what is on screen.
        if (hasChildren && !collapsed.has(project.id) && depth < 3) walk(project.id, depth + 1);
      }
    };
    walk(null, 0);
    return out;
  }, [projects, collapsed]);

  /**
   * Move the dragged project under another one, or out to the top.
   *
   * The two refusals are the whole of the rule: a project cannot be its own
   * parent, and it cannot be moved under something it already contains — that
   * makes a ring, and a ring is a sidebar that renders until the stack runs
   * out. The server refuses a longer loop as well; this is the half that can
   * refuse it before anything is written.
   */
  const reparent = (parentId: string | null) => {
    const id = dragging;
    setDragging(null);
    setDropTarget(null);
    if (!id || id === parentId) return;

    if (parentId) {
      const byId = new Map(projects.map((project) => [project.id, project]));
      for (let at: string | null | undefined = parentId; at; at = byId.get(at)?.parent_id) {
        if (at === id) return;   // dropping a branch onto its own leaf
      }
    }
    if ((byIdStore('project', id) as { parent_id?: string | null } | undefined)?.parent_id === parentId) return;
    update('project', id, { parent_id: parentId });
  };

  // No branch anywhere: the chevron's slot would indent every row past the
  // places listed above them for the sake of a chevron none of them has.
  const branching = nested.some((row) => row.hasChildren);

  return (
    <div className={branching ? 'flex flex-col gap-0.5' : 'nav-flat flex flex-col gap-0.5'}>
      <div className="nav-section">
        {t('nav.allProjects')}
        <Button variant="ghost" size="iconSm" onClick={() => navigate('/projects/new')} title={t('nav.newProject')} aria-label={t('nav.newProject')}>
          <Icon name="plus" size={15} />
        </Button>
      </div>
      {nested.map(({ project, depth, hasChildren }) => (
        <ProjectRow
          key={project.id}
          project={project}
          open={open.get(project.id) ?? 0}
          depth={depth}
          hasChildren={hasChildren}
          collapsed={collapsed.has(project.id)}
          onToggle={() => toggleCollapsed(project.id)}
          canWrite={canWrite}
          dropping={dropTarget === project.id}
          onDragStart={() => setDragging(project.id)}
          onDragEnd={() => { setDragging(null); setDropTarget(null); }}
          onDragOver={() => setDropTarget(project.id)}
          onDrop={() => reparent(project.id)}
          onTaskDrop={(taskId) => { setDropTarget(null); refile([taskId], project.id); }}
          dragging={dragging === project.id}
        />
      ))}
      {/* The only way to say "no parent" with a pointer. A row is a project,
          so dropping onto one nests; this strip is the outdent, and it only
          appears while something is actually being dragged. */}
      {dragging && (
        <div
          className={`nav-root-drop${dropTarget === '' ? ' over' : ''}`}
          /* Projects only. "Move to the top" is a thing a project can be and
             a task cannot — a task always belongs to one. */
          onDragOver={(event) => {
            if (!isDrag(event, PROJECT_DRAG)) return;
            event.preventDefault();
            setDropTarget('');
          }}
          onDrop={(event) => {
            if (!isDrag(event, PROJECT_DRAG)) return;
            event.preventDefault();
            reparent(null);
          }}
        >
          {t('nav.moveToTop')}
        </div>
      )}
      {!projects.length && (
        <button className={navItem()} onClick={() => navigate('/projects/new')}>
          <Icon name="plus" size={15} /> {t('nav.firstProject')}
        </button>
      )}
    </div>
  );
}

/**
 * One project in the tree.
 *
 * Three things a flat `NavLink` could not do, and all three are what the
 * complaint was about: fold a branch, drag a project under another, and reach
 * "new sub-project" without going through a settings page.
 *
 * The chevron sits in the same 16px slot whether or not there is anything to
 * fold, so a project with children and one without line up — a tree whose rows
 * shift sideways by the width of a chevron reads as two lists.
 */
function ProjectRow({
  project, open, depth, hasChildren, collapsed, onToggle, canWrite,
  dragging, dropping, onDragStart, onDragEnd, onDragOver, onDrop, onTaskDrop,
}: {
  project: { id: string; name: string; icon?: string | null; is_container?: number };
  /** Tasks still open in it: the figure that says which one to look into. */
  open: number;
  depth: number;
  hasChildren: boolean;
  collapsed: boolean;
  onToggle: () => void;
  canWrite: boolean;
  dragging: boolean;
  dropping: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDragOver: () => void;
  onDrop: () => void;
  /** A task was let go over this row. */
  onTaskDrop: (taskId: string) => void;
}) {
  const t = useT();
  const navigate = useNavigate();

  return (
    <div
      className={`nav-project${dropping ? ' drop-into' : ''}${dragging ? ' dragging' : ''}`}
      style={{ paddingInlineStart: depth * 13 }}
      draggable={canWrite}
      onDragStart={(event) => {
        startDrag(event, PROJECT_DRAG, project.id);
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      /* Two kinds of thing can land here and they mean different things, so the
         row says which it will take before it takes it: `preventDefault` is
         what turns the cursor into a drop cursor, and skipping it is the only
         way to say no. A container holds projects, not tasks, and the row is
         allowed to refuse a task on that ground alone. */
      onDragOver={(event) => {
        if (isDrag(event, TASK_DRAG)) {
          if (!canWrite || project.is_container) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          onDragOver();
          return;
        }
        if (!isDrag(event, PROJECT_DRAG)) return;
        event.preventDefault();
        onDragOver();
      }}
      onDrop={(event) => {
        if (isDrag(event, TASK_DRAG)) {
          event.preventDefault();
          onTaskDrop(idFrom(event, TASK_DRAG));
          return;
        }
        if (!isDrag(event, PROJECT_DRAG)) return;
        event.preventDefault();
        onDrop();
      }}
    >
      {hasChildren ? (
        <button
          type="button"
          className="nav-twist"
          onClick={onToggle}
          aria-expanded={!collapsed}
          aria-label={collapsed ? t('nav.expand', { name: project.name }) : t('nav.collapse', { name: project.name })}
        >
          <Icon name={collapsed ? 'chevronRight' : 'chevronDown'} size={13} />
        </button>
      ) : (
        <span className="nav-twist" aria-hidden="true" />
      )}

      {/* Room for the menu where it always stands. A utility and not a rule in
          `app.css`, which the row's own padding would beat. */}
      <NavLink to={`/projects/${project.id}`} className={cn(navItem(), canWrite && '[@media(hover:none)]:pe-10')}>
        <ProjectMark project={project} />
        <span className="flex-1 min-w-0 truncate">{project.name}</span>
        {open > 0 && <span className={cn('count', navCount)}>{open}</span>}
      </NavLink>

      {canWrite && (
        <MenuButton
          className="nav-project-menu"
          variant="ghost"
          size="iconSm"
          label={t('common.moreActions')}
          items={[
            {
              id: 'sub',
              label: t('project.newSub'),
              icon: <Icon name="plus" size={13} />,
              onSelect: () => navigate(`/projects/new?parent=${project.id}`),
            },
            {
              id: 'settings',
              label: t('nav.projectSettings'),
              icon: <Icon name="settings" size={13} />,
              onSelect: () => navigate(`/projects/${project.id}?tab=settings`),
            },
          ]}
        >
          <Icon name="dots" size={13} />
        </MenuButton>
      )}
    </div>
  );
}
