/** Tokens and the assistants’ door, on top of `rules-kit.ts`. */
import type { AddressInfo } from 'node:net';
import { api, place, type Who } from './rules-kit.ts';
const { server } = await import('../src/index.ts');
export const base = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

export async function tokenOf(who: Who, scopes = 'read,write', extra: Record<string, unknown> = {}): Promise<string> {
  return (await api(who, '/api/tokens', { name: 't', workspaceId: place.ws, scopes, ...extra })).token;
}
export async function withToken(token: string, path: string, body?: unknown, method?: string): Promise<{ status: number; body: any }> {
  const response = await fetch(`${base()}${path}`, {
    method: method ?? (body !== undefined ? 'POST' : 'GET'),
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let parsed: any = text; try { parsed = JSON.parse(text); } catch { /* text */ }
  return { status: response.status, body: parsed };
}
let rpc = 0;
export async function tool(token: string, name: string, args: Record<string, unknown> = {}): Promise<any> {
  const { body } = await withToken(token, '/mcp', { jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } });
  if (body.error) return { refused: body.error.message };
  const text = body.result.content[0].text;
  if (body.result.isError) return { refused: text };
  return JSON.parse(text);
}
