/**
 * Which pages each support widget reads, from the server: it answers visitors
 * out of the same reading (`knowledgeByWidget` in `modules/support/coverage.ts`).
 * Admins only, as the server answers it.
 */
import { useEffect, useState } from 'react';
import { api } from '../../kernel/sync/api';
import { useFeature, useRunsWorkspace } from '../../kernel/identity/session';
import { list, useQuery } from '../../kernel/sync/store';
import { getStatus, subscribeSync } from '../../kernel/sync/sync';
import type { ReachedPage } from './knowledge-flow';

export interface WidgetKnowledge {
  widget_id: string;
  mode: 'whole' | 'chosen';
  answers: number;
  pages: ReachedPage[];
}

export interface KnowledgeByWidget {
  days: number;
  pages_a_question: number;
  pages_max: number;
  /** False where no assistant answers, whatever its widget says: no model, or the workspace has AI switched off. */
  model: boolean;
  widgets: WidgetKnowledge[];
  /** Widgets of projects this person is not in. */
  closed: number;
}

/** What tells one state of these rows from the next: how many there are, and the newest the server has numbered. */
const stamp = (rows: { seq?: number }[]): string => `${rows.length}:${rows.reduce((newest, row) => Math.max(newest, row.seq ?? 0), 0)}`;

/**
 * Null until it is here, and `failed` where it does not come: offline, or a
 * server older than this app.
 *
 * Asked again when a page or a widget has changed and when the connection is
 * back: the pages beside it are the device's own and change at once, and a new
 * article stood under "in no widget" for as long as the screen was open.
 */
export function useWidgetKnowledge(workspaceId: string): { read: KnowledgeByWidget | null; failed: boolean } {
  const runs = useRunsWorkspace();
  const support = useFeature('support');
  const allowed = runs && support && !!workspaceId;
  const [state, setState] = useState<{ of: string; read: KnowledgeByWidget | null; failed: boolean }>({ of: '', read: null, failed: false });
  const [again, setAgain] = useState(0);
  const rows = useQuery(() => `${stamp(list('page'))} ${stamp(list('widget'))}`, []);
  useEffect(() => {
    if (!allowed) return undefined;
    let live = true;
    // A page being typed into is saved every few seconds; one question follows a burst of them.
    const wait = setTimeout(() => {
      api.get<KnowledgeByWidget>(`/api/workspaces/${workspaceId}/knowledge-widgets`)
        .then((read) => live && setState({ of: workspaceId, read, failed: false }))
        .catch(() => live && setState((now) => ({ of: workspaceId, read: now.of === workspaceId ? now.read : null, failed: true })));
    }, state.of === workspaceId ? 800 : 0);
    return () => {
      live = false;
      clearTimeout(wait);
    };
    // `state.of` says how long to wait and is no reason to ask.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowed, workspaceId, rows, again]);
  useEffect(() => {
    let was = getStatus().state;
    return subscribeSync(({ state: now }) => {
      if (was === 'offline' && now !== 'offline') setAgain((count) => count + 1);
      was = now;
    });
  }, []);
  // Another workspace's widgets do not stand in for this one's while they are read.
  return allowed && state.of === workspaceId ? { read: state.read, failed: state.failed && !state.read } : { read: null, failed: false };
}
