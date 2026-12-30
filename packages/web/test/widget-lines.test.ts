/**
 * What the visitor's window shows of their own lines while they are being
 * sent, and when one of them is said again.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hear, merge, type Line } from '../src/adapters/widget/lines.ts';

const line = (id: string, body: string, at: number, more: Partial<Line> = {}): Line => ({
  id, author: 'visitor', agent: null, body, files: [], created_at: at, seq: at, ...more,
});

describe('a visitor\'s line heard from the server', () => {
  it('stands for the pending one it is the stored copy of', () => {
    const lines = merge([], line('temp-1', 'Hello?', 1, { pending: true }));
    assert.deepEqual(hear(lines, line('a', 'Hello?', 2)).map((one) => one.id), ['a']);
  });

  it('takes no other line off the screen when it is said again', () => {
    // The first picture, stored and then marked when it went to the team, while
    // the second is on its way: neither has a word, so their words are the same.
    const lines = [line('a', '', 1), line('temp-2', '', 2, { pending: true })];
    assert.deepEqual(hear(lines, line('a', '', 1, { seq: 9 })).map((one) => one.id), ['a', 'temp-2']);
  });

  it('leaves one that could not be sent where it can be sent again', () => {
    const lines = [line('temp-1', 'Hello?', 1, { failed: true })];
    assert.deepEqual(hear(lines, line('a', 'Hello?', 2)).map((one) => one.id), ['temp-1', 'a']);
  });
});
