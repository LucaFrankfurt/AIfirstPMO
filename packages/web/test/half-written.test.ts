/** What is being written in an open task, asked before the pane shows something else and when the task goes from under it. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { halfWritten, type Writing } from '../src/modules/work/half-written.ts';

const saved = { title: 'Book the stand', description: 'Hall 4' };
const quiet: Writing = { title: 'Book the stand', description: 'Hall 4', editing: false, subtask: '', comment: '' };
const written = (over: Partial<Writing>, task: typeof saved | undefined = saved) => halfWritten({ ...quiet, ...over }, task);

describe('what is written in an open task and saved nowhere', () => {
  it('is nothing on a task somebody only reads, or has only opened an editor on', () => {
    assert.deepEqual(written({}), []);
    assert.deepEqual(written({ editing: true, comment: ' \n', title: 'Book the stand ' }), []);
  });

  it('is each text that is not what the task says, as it was typed', () => {
    assert.deepEqual(written({ editing: true, description: 'Hall 4, number 42', comment: 'Too dear ' }), [['description', 'Hall 4, number 42'], ['comment', 'Too dear ']]);
    assert.deepEqual(written({ title: 'Book the big stand', subtask: 'Ask for prices' }), [['title', 'Book the big stand'], ['subtask', 'Ask for prices']]);
  });

  it('is not the description of a closed editor, which somebody else may have changed since', () => {
    assert.deepEqual(written({ description: 'Hall 3' }), []);
  });

  it('is still there where the task had no words of its own', () => {
    assert.deepEqual(halfWritten({ ...quiet, editing: true, title: 'x', description: 'First line' }, { title: 'x', description: null as never }), [['description', 'First line']]);
  });
});
