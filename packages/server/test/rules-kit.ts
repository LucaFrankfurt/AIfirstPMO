/** Shared setup of the review proofs: the harness of `rules.test.ts`, once. */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR ??= `/tmp/kolibri-review-${process.pid}`;

import { rmSync } from 'node:fs';
import { after, before, beforeEach } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { RuleDefinition } from '@kolibri/shared';

const { server } = await import('../src/index.ts');
export const { all, get, run } = await import('../src/kernel/platform/db/index.ts');

export const DAY = 86_400_000;
let base = '';
export type Who = { cookie: string; id: string };
const nobody = (): Who => ({ cookie: '', id: '' });
export const [ada, lin, max, guest]: Who[] = [nobody(), nobody(), nobody(), nobody()];
export const place = { ws: '' };

export async function raw(who: Who, path: string, body?: unknown, method?: string): Promise<{ status: number; body: any }> {
  const response = await fetch(`${base}${path}`, {
    method: method ?? (body !== undefined ? 'POST' : 'GET'),
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(who.cookie ? { cookie: who.cookie } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const cookie = response.headers.get('set-cookie');
  if (cookie && !who.cookie) who.cookie = cookie.split(';')[0];
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}
export async function api(who: Who, path: string, body?: unknown, method?: string): Promise<any> {
  const answer = await raw(who, path, body, method);
  if (answer.status >= 400) throw new Error(`${answer.status} ${path}: ${JSON.stringify(answer.body)}`);
  return answer.body;
}

export interface Project { id: string; states: Record<string, string>; labels: Record<string, string> }
let keys = 0;
export async function project(extra: Record<string, unknown> = {}, who = ada): Promise<Project> {
  const row = await api(who, `/api/workspaces/${place.ws}/projects`, { name: `Project ${++keys}`, key: `P${keys}X`, ...extra });
  const states = await api(who, `/api/workspaces/${place.ws}/states?project_id=${row.id}`);
  const labels = await api(who, `/api/workspaces/${place.ws}/labels?project_id=${row.id}`);
  const named = (rows: any[]) => Object.fromEntries(rows.map((entry) => [entry.name, entry.id]));
  return { id: row.id, states: named(states), labels: named(labels) };
}
export const task = (p: Project, body: Record<string, unknown> = {}, who = ada) => api(who, `/api/workspaces/${place.ws}/tasks`, { project_id: p.id, title: 'Work', ...body });
export const patch = (id: string, body: unknown, who = ada) => api(who, `/api/tasks/${id}`, body, 'PATCH');
export const read = (id: string): any => get(`SELECT * FROM tasks WHERE id = ?`, id);
export const row = (id: string): any => get(`SELECT * FROM automations WHERE id = ?`, id);
export const input = (p: Project | null, definition: Partial<RuleDefinition> | Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  name: 'Rule', project_id: p?.id ?? null, definition: { v: 1, if: [], options: {}, ...definition }, ...extra,
});
export const rule = (p: Project | null, definition: Partial<RuleDefinition> | Record<string, unknown>, extra: Record<string, unknown> = {}, who = ada) =>
  api(who, `/api/workspaces/${place.ws}/rules`, input(p, definition, extra));
export const template = (body: Record<string, unknown>, who = ada) => api(who, `/api/workspaces/${place.ws}/templates`, { kind: 'task', name: 'T', title: 'T', ...body });
export const runs = (id: string): any[] => all(`SELECT * FROM automation_runs WHERE automation_id = ? ORDER BY created_at, rowid`, id)
  .map((entry: any) => ({ ...entry, detail: entry.detail ? JSON.parse(entry.detail) : null }));
export const told = (who: Who, kind = 'rule') => all<any>(`SELECT * FROM notifications WHERE user_id = ? AND kind = ? ORDER BY rowid`, who.id, kind);
export const count = (sql: string, ...params: unknown[]) => Number(get<any>(sql, ...params).n);
export const pull = async (who: Who) => (await api(who, `/api/sync/pull?workspace=${place.ws}&since=0&knows=rules`)).changes;

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const session = await api(ada, '/api/auth/register', { email: 'ada@example.com', name: 'Ada', password: 'correct horse battery' });
  ada.id = session.user.id;
  place.ws = session.workspaces[0].id;
  for (const [who, name, role] of [[lin, 'Lin', 'member'], [max, 'Max', 'member'], [guest, 'Gus', 'guest']] as const) {
    const invite = await api(ada, `/api/workspaces/${place.ws}/invites`, { role });
    who.id = (await api(who, '/api/auth/register', { email: `${name}@example.com`, name, password: 'another good pass' })).user.id;
    await api(who, `/api/invites/${invite.code}/accept`, {});
  }
});
after(() => {
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});
beforeEach(() => { run(`UPDATE automations SET enabled = 0`); });
