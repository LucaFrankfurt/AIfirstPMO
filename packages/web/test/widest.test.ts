/** Which rows of a long table its columns are measured by: the browser only sees the ones that are drawn. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { widest } from '../src/kernel/design-system/widest.ts';

const of = (rows: string[]) => widest(rows.map((title) => ({ title })), (row) => row.title).map((row) => row.title);

describe('the widest things in a column', () => {
  it('are the longest texts of the whole list, wherever they stand', () => {
    const rows = Array.from({ length: 500 }, (_, at) => 'x'.repeat(at % 40));
    rows[470] = 'the longest of them all, and far below what is drawn';
    const found = of(rows);
    assert.ok(found.includes(rows[470]));
    assert.deepEqual(found.map((text) => text.length).sort((a, b) => b - a), [rows[470].length, 39, 38, 37, 36, 35]);
  });

  it('are different ones, because the longest word is not always the widest', () => {
    assert.deepEqual(of([...Array(300).fill('In Progress'), 'WWWWWWWWWW', 'Done', '']).sort(), ['Done', 'In Progress', 'WWWWWWWWWW']);
  });

  it('are none where the column is empty', () => {
    assert.deepEqual(of(['', '']), []);
  });
});
