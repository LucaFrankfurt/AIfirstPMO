/** The last call an incoming address received, for picking fields out of. */
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { pathsOf } from '@kolibri/shared';
import { api } from '../../kernel/sync/api';
import { byId, useQuery } from '../../kernel/sync/store';

export interface Sample { id: string; received_at: number; body: unknown }

export interface LastCall {
  sample: Sample | null;
  /** Ask again, for whoever has just sent one from the other side. */
  again: () => void;
}

/**
 * Asked again by itself when the hook says something new arrived, so a call
 * sent while the rule is being built turns up in it. The hook's row is not
 * sent out for every call, which is what `again` is for.
 */
export function useSample(hook: string): LastCall {
  const arrived = useQuery(() => byId('webhook', hook)?.last_received_at ?? 0, [hook]);
  const [round, setRound] = useState(0);
  const [found, setFound] = useState<{ hook: string; sample: Sample | null }>({ hook: '', sample: null });
  useEffect(() => {
    if (!hook) return undefined;
    let mine = true;
    api.get<{ sample: Sample | null }>(`/api/webhooks/${hook}/sample`)
      .then((answer) => { if (mine) setFound({ hook, sample: answer.sample }); })
      .catch(() => { if (mine) setFound({ hook, sample: null }); });
    return () => { mine = false; };
  }, [hook, arrived, round]);
  const again = useCallback(() => setRound((now) => now + 1), []);
  const sample = found.hook === hook ? found.sample : null;
  return useMemo(() => ({ sample, again }), [sample, again]);
}

/** Asked once by the editor and read by every part of it that offers the call's fields. */
export const LastCallContext = createContext<LastCall>({ sample: null, again: () => undefined });
export const useLastCall = (): LastCall => useContext(LastCallContext);

export type Field = ReturnType<typeof pathsOf>[number];

const NOISE = /(^|\.)(node_id|gravatar_id|avatar_url|_links\..*|sha|site_admin|user_view_type)$/;

/**
 * The fields of a call, and apart from them the ones nobody builds a rule on.
 *
 * GitHub alone sends some thirty addresses of its own API for every person,
 * repository and commit it mentions, and the title of the pull request is
 * somewhere behind them. A search finds those too. They are told by what stands
 * beside them: the same `_url` ending in a monitor's call is the link to the
 * runbook, which belongs in the task.
 */
export function fieldsOf(body: unknown, limit: number): { shown: Field[]; rest: Field[] } {
  const fields = pathsOf(body, limit);
  const here = new Set(fields.map(({ path }) => path));
  const noise = ({ path }: Field): boolean => {
    if (NOISE.test(path)) return true;
    const beside = path.slice(0, path.lastIndexOf('.') + 1);
    return path.endsWith('_url') && !path.endsWith('html_url') && (here.has(`${beside}html_url`) || here.has(`${beside}node_id`));
  };
  return { shown: fields.filter((field) => !noise(field)), rest: fields.filter(noise) };
}
