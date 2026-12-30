/** What a widget's assistant works from, as the tree the knowledge screen draws. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { below, branches, openAtFirst, pageFlow, type FlowNode, type ReachedPage } from '../src/modules/pages/knowledge-flow.ts';

const page = (id: string, under: string | null = null, more: Partial<ReachedPage> = {}): ReachedPage =>
  ({ id, title: id, under, skipped: null, chars: 10, chars_read: 10, used: 0, ...more });
const flow = (pages: ReachedPage[]) => pageFlow(pages, (one) => ({ label: one.title ?? '', warn: one.skipped ?? undefined }));
const shape = (nodes: FlowNode[]): unknown[] => nodes.map((node) => (node.kids.length ? [node.id, shape(node.kids)] : node.id));

describe('the pages of a widget as a tree', () => {
  it('hangs each page under the one it was reached through, in the order it is read', () => {
    assert.deepEqual(shape(flow([page('prices'), page('help'), page('billing', 'help'), page('refund', 'billing'), page('staff', 'help')])),
      ['prices', ['help', [['billing', ['refund']], 'staff']]]);
  });

  it('keeps a page whose way is not among them', () => {
    assert.deepEqual(shape(flow([page('lost', 'somewhere')])), ['lost']);
  });

  it('says what a closed branch hides, all the way down', () => {
    const [help] = flow([page('help', null, { used: 9 }), page('billing', 'help', { used: 2 }), page('refund', 'billing', { used: 3, skipped: 'superseded' })]);
    assert.deepEqual(below(help), { nodes: 2, used: 2, warned: 1 }, 'how many were a source, not how often; its own is beside its name already');
  });
});

describe('which branches stand open at first', () => {
  const section = (name: string, many: number) => [page(name, 'help'), ...Array.from({ length: many }, (_, at) => page(`${name}-${at}`, name))];

  it('is everything while it can be taken in at a look', () => {
    assert.deepEqual(openAtFirst(flow([page('help'), ...section('a', 2), ...section('b', 3)])), ['help', 'a', 'b']);
    assert.deepEqual(openAtFirst(flow([page('one')])), []);
    assert.deepEqual(openAtFirst([]), []);
  });

  it('is a whole level or none of it: not the small section open beside the large one shut', () => {
    const nodes = flow([page('help'), ...section('a', 2), ...section('b', 40)]);
    assert.deepEqual(openAtFirst(nodes), ['help']);
    assert.deepEqual(branches(nodes), ['help', 'a', 'b']);
  });
});
