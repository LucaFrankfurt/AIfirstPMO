/**
 * How often each knowledge page was the source of a support answer, and the
 * questions handed over for want of one — read from the server, which keeps
 * the answers (`modules/support/coverage.ts`), for the library's card and the
 * knowledge screen. Admins only, as the server answers it: the questions are
 * what visitors wrote. Nothing while the device is offline, rather than a
 * zero that would read as "never used".
 */
import { useEffect, useState } from 'react';
import { api } from '../../kernel/sync/api';
import { useRunsWorkspace } from '../../kernel/identity/session';

export interface Coverage {
  days: number;
  answers: number;
  sources: Record<string, number>;
  unanswered: { conversation_id: string; at: number; question: string }[];
  // An app newer than its server gets neither of these.
  can_draft?: boolean;
  outcomes?: {
    conversations: number; solved: number; handed: number; given_up: number; no_signal: number; unrecorded: number;
  };
}

/** `round`: read again when it goes up, with the last figures standing until the new ones are here. */
export function useKnowledgeCoverage(workspaceId: string, round = 0): Coverage | null {
  const admin = useRunsWorkspace();
  const [coverage, setCoverage] = useState<Coverage | null>(null);
  // Another workspace's visitors' questions do not stand in for this one's while it is read.
  useEffect(() => setCoverage(null), [admin, workspaceId]);
  useEffect(() => {
    if (!admin || !workspaceId) return undefined;
    let live = true;
    api.get<Coverage>(`/api/workspaces/${workspaceId}/knowledge-coverage`)
      .then((read) => live && setCoverage(read))
      .catch(() => live && setCoverage(null));
    return () => {
      live = false;
    };
  }, [admin, workspaceId, round]);
  return coverage;
}
