/**
 * What you were just in, kept on this device.
 *
 * Not synced, for the same reason the folded sidebar branches are not: where I
 * have been is a fact about this browser, not about the workspace, and pushing
 * it as one would have two people's histories fighting over one list.
 *
 * It used to be projects alone, drawn as a strip of cards on *My work*, and
 * opening a task was deliberately not a visit: the strip was on the screen
 * *behind* the task, so recording one rearranged a page somebody was still
 * reading. The strip is gone. The list stands in the Today panel and at the top
 * of the ⌘K palette now, both of which are opened to go somewhere, and what
 * somebody wants back is as often the page or the task as the project it was in.
 */
import { useEffect, useSyncExternalStore } from 'react';
import type { EntityName } from '@kolibri/shared';
import { useLocation } from 'react-router-dom';
import { placeOf } from '../design-system/nav';
import type { IconName } from '../design-system/ui/icon';
import { byId, list, useQuery } from '../sync/store';

/**
 * How many to remember — comfortably more than any screen shows, so archiving
 * or deleting one thins the list instead of emptying it.
 */
const KEEP = 20;

const KEY = (workspaceId: string) => `kolibri.recents.${workspaceId}`;

const EMPTY: string[] = [];

const listeners = new Set<() => void>();
let cache: { workspaceId: string; ids: string[] } | undefined;

function read(workspaceId: string): string[] {
  if (!workspaceId) return EMPTY;
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY(workspaceId)) ?? '[]');
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : EMPTY;
  } catch {
    // A private window, or somebody else's JSON sitting in our key. Either way
    // the honest answer is "no history", not a crash on the home screen.
    return EMPTY;
  }
}

/**
 * The identity has to be stable across renders — `useSyncExternalStore` compares
 * snapshots by reference and would loop forever on a fresh array each time.
 */
function snapshot(workspaceId: string): string[] {
  if (cache?.workspaceId !== workspaceId) cache = { workspaceId, ids: read(workspaceId) };
  return cache.ids;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const announce = () => { for (const listener of [...listeners]) listener(); };

/** Another tab moved on. Drop what we cached rather than argue with it. */
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key && !event.key.startsWith('kolibri.recents.')) return;
    cache = undefined;
    announce();
  });
}

export function recordVisit(workspaceId: string, key: string): void {
  if (!workspaceId || !key) return;
  const current = snapshot(workspaceId);
  if (current[0] === key) return;
  const ids = [key, ...current.filter((other) => other !== key)].slice(0, KEEP);
  cache = { workspaceId, ids };
  try { localStorage.setItem(KEY(workspaceId), JSON.stringify(ids)); } catch { /* private window */ }
  announce();
}

/** What can be gone back to, by where it lives. */
const AT: { prefix: string; entity: EntityName; icon?: IconName }[] = [
  { prefix: '/projects/', entity: 'project', icon: 'board' },
  { prefix: '/t/', entity: 'task', icon: 'mywork' },
  { prefix: '/pages/', entity: 'page' },
  { prefix: '/meetings/', entity: 'meeting' },
  { prefix: '/decisions/', entity: 'decision' },
  { prefix: '/incidents/', entity: 'incident' },
  { prefix: '/budgets/', entity: 'budget' },
  { prefix: '/kpis/', entity: 'kpi' },
  { prefix: '/products/', entity: 'product' },
];

/** The row's own fields this list reads. Every entity above has one name or the other. */
interface Named { title?: string; name?: string; icon?: string | null; identifier?: string; archived?: number | boolean }

/** What a stored key points at, if this device still has it. */
function resolve(key: string): Recent | undefined {
  // Until the list held more than projects, a key was a project's id alone.
  const [entity, id] = key.includes(':') ? key.split(':', 2) : ['project', key];
  const at = AT.find((item) => item.entity === entity);
  const row = at && (byId(at.entity, id) as Named | undefined);
  const label = row?.title ?? row?.name;
  if (!at || !row || !label || row.archived) return undefined;
  const to = `${at.prefix}${id}`;
  return { key, to, label, icon: at.icon ?? placeOf(to)?.icon ?? 'recent', hint: row.identifier };
}

export interface Recent {
  key: string;
  to: string;
  label: string;
  icon: IconName;
  /** A task's `WEB-42`; the others have no short name. */
  hint?: string;
}

/**
 * Watch the address bar and remember where it went.
 *
 * Mounted once, in the shell, so every route is seen — including the ones
 * reached by a link inside a task sheet.
 */
export function useRecordVisits(workspaceId: string): void {
  const { pathname } = useLocation();
  const key = useQuery(() => {
    const at = AT.find((item) => pathname.startsWith(item.prefix));
    const ref = at && decodeURIComponent(pathname.slice(at.prefix.length).split('/')[0]);
    if (!at || !ref) return undefined;
    // A task is addressed by its row or by `WEB-42`; both are the one task.
    const id = at.entity === 'task'
      ? (byId('task', ref) ?? list('task', (task) => task.identifier === ref)[0])?.id
      : ref;
    // Resolved on the way in, so a form (`/projects/new`), an archived row and
    // an id nobody has are never kept: each would push a real one off the end.
    return id && resolve(`${at.entity}:${id}`)?.key;
  }, [pathname]);

  useEffect(() => {
    if (key) recordVisit(workspaceId, key);
  }, [workspaceId, key]);
}

/** The last few places, resolved and still real. */
export function useRecents(workspaceId: string, limit: number): Recent[] {
  const keys = useSyncExternalStore(subscribe, () => snapshot(workspaceId), () => EMPTY);
  return useQuery(
    () => keys.map(resolve).filter((item): item is Recent => !!item).slice(0, limit),
    [keys, limit],
  );
}
