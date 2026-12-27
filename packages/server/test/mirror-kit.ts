/** The copy of a workspace on somebody's device, for the tests that ask what it holds. */
import { api, place, type Who } from './rules-kit.ts';

/** A mirror, kept the way the app keeps one: rows put over rows, and what a purge names dropped. */
export class Device {
  cursor = 0;
  rows = new Map<string, any>();
  /** What the last pull brought, page after page. */
  news: Record<string, any[]>[] = [];
  private readonly who: Who;
  constructor(who: Who) { this.who = who; }
  async pull(): Promise<Device> {
    this.news = [];
    let fresh = 0;
    for (let more = true; more;) {
      const { changes, cursor, hasMore, reset, upto } = await api(this.who, `/api/sync/pull?workspace=${place.ws}&since=${this.cursor}&knows=rules&fresh=${fresh}`);
      if (reset) fresh = upto;
      for (const [entity, rows] of Object.entries<any[]>(changes)) for (const row of rows) this.rows.set(`${entity}:${row.id}`, row);
      for (const { entity, row_id } of changes.purge ?? []) this.rows.delete(`${entity}:${row_id}`);
      this.news.push(changes);
      this.cursor = cursor;
      more = hasMore;
    }
    return this;
  }
  holds = (which: (kind: string) => boolean = (kind) => kind !== 'purge'): string[] => [...this.rows.keys()].filter((key) => which(key.split(':')[0])).sort();
}

/** Which kinds are among the keys of a mirror. */
export const kinds = (keys: string[]) => [...new Set(keys.map((key) => key.split(':')[0]))].sort();
