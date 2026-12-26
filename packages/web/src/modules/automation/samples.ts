/** The last call an incoming address received, for picking fields out of. */
import { useEffect, useState } from 'react';
import { pathsOf } from '@kolibri/shared';
import { api } from '../../kernel/sync/api';

export interface Sample { id: string; received_at: number; body: unknown }

export function useSample(hook: string): Sample | null {
  const [sample, setSample] = useState<{ hook: string; found: Sample | null }>({ hook: '', found: null });
  useEffect(() => {
    if (!hook) return undefined;
    let mine = true;
    api.get<{ sample: Sample | null }>(`/api/webhooks/${hook}/sample`)
      .then((answer) => { if (mine) setSample({ hook, found: answer.sample }); })
      .catch(() => { if (mine) setSample({ hook, found: null }); });
    return () => { mine = false; };
  }, [hook]);
  return sample.hook === hook ? sample.found : null;
}

/** Its fields as names a text can use. */
export const namesIn = (sample: Sample | null): string[] => (sample ? pathsOf(sample.body, 12).map((field) => `body.${field.path}`) : []);
