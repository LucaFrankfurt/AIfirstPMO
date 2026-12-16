/**
 * A setting of the workspace decided on this device: what the server last said
 * it was, and a change decided here that the server has not taken yet.
 *
 * A workspace setting is not a row, so it has no place in the mirror or the
 * outbox — and the first of them, the roadmap's rule, simply could not be
 * changed offline, which is the one thing an offline-first app is not allowed
 * to say. So a change made without a connection is kept here with the moment
 * it was decided, and sent the next time the sync layer reports a good pull:
 * not on `online` alone, because a network that is up is not yet a session
 * that is signed in, and a refusal for that would throw the change away.
 *
 * The moment matters because somebody else may change the setting meanwhile.
 * The server keeps the later *decision*, and when this one turns out to be
 * older it says so (a 409 with the setting's `newerCode`) rather than quietly
 * winning or quietly losing; the screen then shows what stands and that this
 * change was not taken.
 *
 * Written once for the roadmap's rule and then needed again for the standard
 * dashboard; this is that first version moved down, so the two cannot come to
 * disagree about when a queued decision is kept, sent or dropped. Without
 * React on purpose: a queue is installed at start from the shell's wiring, and
 * pulling a screen into the first load to flush one setting is the wrong trade.
 */
import { api, ApiError, isOffline } from './api';
import { now } from './clock';
import { subscribeSync } from './sync';

/** What became of the last change this device sent from its queue. */
export type SettingOutcome<T> = { kind: 'overruled'; standing: T } | { kind: 'refused'; reason: string };

/** A change decided here: the setting as decided, with the moment. */
export type Decided<V> = V & { decided_at: number };

export interface SettingQueue<V extends object, T extends object, A> {
  /** The setting as this device last heard it, or nothing for a corrupt entry. */
  remembered(workspaceId: string): T | undefined;
  /** Keep the setting as the server said it, and tell whoever draws it. */
  remember(workspaceId: string, value: T): void;
  pending(workspaceId: string): Decided<V> | undefined;
  lastOutcome(workspaceId: string): SettingOutcome<T> | undefined;
  forgetOutcome(workspaceId: string): void;
  /** Told when the remembered setting, the queued change or its outcome moves. */
  onChange(listener: () => void): () => void;
  /** Keep a decision for later, and show it as the setting meanwhile. */
  queue(workspaceId: string, value: V): Decided<V>;
  /**
   * Send a decision. Returns the server's answer, with a decision somebody
   * overruled turned into `overruled` rather than an error; throws anything
   * else the request threw.
   */
  send(workspaceId: string, decision: Decided<V>): Promise<{ saved: A } | { overruled: T }>;
  /**
   * Send every queued decision this device holds, one workspace at a time.
   *
   * Kept on anything that looks like the connection or the session rather
   * than the decision — offline, a 401, a 5xx — and dropped only on an answer
   * about the decision itself: overruled by a later one, or refused (no longer
   * an admin, a value the server will not take), which is remembered as the
   * outcome so the screen can say what happened to it.
   */
  flush(): Promise<void>;
  /** Hung off the sync layer by the shell: every good pull sends what waits, including one left from before the app was closed. */
  install(): void;
}

export function settingQueue<V extends object, T extends object, A>(setting: {
  /** Where on the device it is kept: the setting at `prefix + workspace`, the queue and the outcome beside it. */
  prefix: string;
  path: (workspaceId: string) => string;
  method: 'PATCH' | 'PUT';
  /** A stored value, or nothing: a corrupt entry must not say a setting exists that nobody set. */
  read: (raw: unknown) => T | undefined;
  /** The same, for a decision waiting to be sent (without its moment). */
  readDecision: (raw: unknown) => V | undefined;
  /** What to remember of the server's answer. */
  standing: (answer: A) => T;
  /** The code the server refuses an older decision with. */
  newerCode: string;
}): SettingQueue<V, T, A> {
  const PENDING = `${setting.prefix}pending.`;
  const OUTCOME = `${setting.prefix}outcome.`;

  const load = (key: string): unknown => {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) as unknown : undefined;
    } catch {
      return undefined;
    }
  };
  const write = (key: string, value: unknown): void => {
    try {
      if (value === undefined) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* storage refused: it is asked again next time */
    }
  };

  const listeners = new Set<() => void>();
  const tell = (): void => { for (const listener of listeners) listener(); };

  const remembered = (workspaceId: string): T | undefined => setting.read(load(setting.prefix + workspaceId));
  const remember = (workspaceId: string, value: T): void => {
    write(setting.prefix + workspaceId, value);
    // The telling is the point: the roadmap's line read the remembered rule
    // only when something else redrew the screen, and on a screen nothing else
    // redrew it never appeared at all.
    tell();
  };
  const pending = (workspaceId: string): Decided<V> | undefined => {
    const raw = load(PENDING + workspaceId) as { decided_at?: unknown } | undefined;
    const value = setting.readDecision(raw);
    return value && typeof raw?.decided_at === 'number' ? { ...value, decided_at: raw.decided_at } : undefined;
  };
  const lastOutcome = (workspaceId: string): SettingOutcome<T> | undefined => load(OUTCOME + workspaceId) as SettingOutcome<T> | undefined;

  async function send(workspaceId: string, decision: Decided<V>): Promise<{ saved: A } | { overruled: T }> {
    try {
      const saved = await api.post<A>(setting.path(workspaceId), decision, { method: setting.method });
      remember(workspaceId, setting.standing(saved));
      // A decision that waited and is older than this one has been overtaken
      // by it — sending it later would only be refused as older anyway.
      if ((pending(workspaceId)?.decided_at ?? Infinity) <= decision.decided_at) write(PENDING + workspaceId, undefined);
      tell();
      return { saved };
    } catch (error) {
      if (error instanceof ApiError && error.code === setting.newerCode) {
        const standing = setting.standing(await api.get<A>(setting.path(workspaceId)));
        remember(workspaceId, standing);
        return { overruled: standing };
      }
      throw error;
    }
  }

  /*
   * One pass at a time, and another pass when something was queued during it.
   *
   * The first version returned at once when a pass was already running: a
   * decision queued in the middle of one was not among the keys that pass had
   * collected, so it waited for the next good sync — and the screen, asked
   * straight after, said "waiting" about a change made online. Now a call
   * during a pass asks for one more, and resolves when that one is done.
   */
  let running: Promise<void> | null = null;
  let again = false;
  function flush(): Promise<void> {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          await flushOnce();
        } while (again);
      } finally {
        running = null;
      }
    })();
    return running;
  }

  async function flushOnce(): Promise<void> {
    try {
      const keys: string[] = [];
      for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index);
        if (key?.startsWith(PENDING)) keys.push(key);
      }
      for (const key of keys) {
        const workspaceId = key.slice(PENDING.length);
        const decision = pending(workspaceId);
        if (!decision) { write(key, undefined); continue; }
        // Only what was sent is done with. A decision made on this device
        // while this one was on its way is later, waits under the same key,
        // and goes on the next pass — the first version cleared the key
        // whatever was in it by then, and lost it.
        const settled = () => {
          if ((pending(workspaceId)?.decided_at ?? -Infinity) <= decision.decided_at) write(key, undefined);
        };
        try {
          const sent = await send(workspaceId, decision);
          settled();
          if ('overruled' in sent) write(OUTCOME + workspaceId, { kind: 'overruled', standing: sent.overruled } satisfies SettingOutcome<T>);
        } catch (error) {
          if (isOffline(error) || !(error instanceof ApiError) || error.status === 401 || error.status >= 500) break;
          settled();
          write(OUTCOME + workspaceId, { kind: 'refused', reason: error.message } satisfies SettingOutcome<T>);
        }
      }
    } finally {
      tell();
    }
  }

  const anyPending = (): boolean => {
    for (let index = 0; index < localStorage.length; index += 1) {
      if (localStorage.key(index)?.startsWith(PENDING)) return true;
    }
    return false;
  };

  return {
    remembered,
    remember,
    pending,
    lastOutcome,
    forgetOutcome: (workspaceId) => { write(OUTCOME + workspaceId, undefined); tell(); },
    onChange: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    queue: (workspaceId, value) => {
      // Strictly after the one waiting: two clicks in one millisecond are two
      // decisions in an order, and the later must not count as already sent.
      const decision = { ...value, decided_at: Math.max(now(), (pending(workspaceId)?.decided_at ?? 0) + 1) };
      write(PENDING + workspaceId, decision);
      write(OUTCOME + workspaceId, undefined);
      tell();
      return decision;
    },
    send,
    flush,
    install: () => {
      subscribeSync((status) => {
        if (status.state === 'synced' && anyPending()) void flush();
      });
    },
  };
}
