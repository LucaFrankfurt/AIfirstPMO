/**
 * Which pages each support widget reads, from the server: it answers visitors
 * out of the same reading (`knowledgeByWidget` in `modules/support/coverage.ts`).
 * Admins only, as the server answers it.
 */
import { useEffect, useState } from 'react';
import { api, ApiError } from '../../kernel/sync/api';
import { useFeature, useRunsWorkspace } from '../../kernel/identity/session';
import { list, useQuery } from '../../kernel/sync/store';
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
 * Asked again when a page or a widget has changed — the pages beside it are the
 * device's own and change at once, and a new article stood under "in no widget"
 * for as long as the screen was open — and every ten seconds where no answer
 * came. Not when the sync is back: it may never have been gone, and has nothing
 * to say while nothing changes. `round` counts the answers, for what else has
 * to be as fresh as this.
 */
export function useWidgetKnowledge(workspaceId: string): { read: KnowledgeByWidget | null; failed: boolean; round: number } {
  const runs = useRunsWorkspace();
  const support = useFeature('support');
  const allowed = runs && support && !!workspaceId;
  const [state, setState] = useState<{ of: string; read: KnowledgeByWidget | null; failed: boolean; round: number }>({ of: '', read: null, failed: false, round: 0 });
  const [again, setAgain] = useState(0);
  const rows = useQuery(() => `${stamp(list('page'))} ${stamp(list('widget'))}`, []);
  useEffect(() => {
    if (!allowed) return undefined;
    let live = true;
    // A page being typed into is saved every few seconds; one question follows a burst of them.
    let wait = setTimeout(() => {
      api.get<KnowledgeByWidget>(`/api/workspaces/${workspaceId}/knowledge-widgets`)
        .then((read) => {
          if (!live) return;
          setState((now) => ({ of: workspaceId, read, failed: false, round: now.round + 1 }));
        })
        .catch((error) => {
          if (!live) return;
          setState((now) => ({ of: workspaceId, read: now.of === workspaceId ? now.read : null, failed: true, round: now.round }));
          // "No such route" and "not yours" are answers, and stay the same.
          if (!(error instanceof ApiError && error.status >= 400 && error.status < 500)) wait = setTimeout(() => setAgain((count) => count + 1), 10_000);
        });
    }, state.of === workspaceId ? 800 : 0);
    return () => {
      live = false;
      clearTimeout(wait);
    };
    // `state.of` says how long to wait and is no reason to ask.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowed, workspaceId, rows, again]);
  return allowed && state.of === workspaceId
    ? { read: state.read, failed: state.failed && !state.read, round: state.round }
    : { read: null, failed: false, round: 0 };
}
