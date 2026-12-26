/**
 * What leaves the process waits until it cannot be taken back.
 *
 * Three promises, each of which used to be kept only when nothing else was
 * going on: an effect waits for the *outermost* transaction, a part that fails
 * takes back its own rows and its own effects and nothing else, and a write
 * that rolls back is one nobody heard about — the live stream included.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-after-commit-${process.pid}`;

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, beforeEach, describe, it } from 'node:test';

const { afterCommit, beforeCommit, currentSeq, get, run, savepoint, tx, close } = await import('../src/kernel/platform/db/index.ts');
const { createNotification, onNotification } = await import('../src/modules/notifications/notify.ts');
const { currentCause, onCommitted, withCause, writeEntity } = await import('../src/kernel/write-path/repo.ts');
const { serverClock } = await import('../src/kernel/write-path/bootstrap.ts');
const { subscribe } = await import('../src/kernel/platform/bus.ts');

run(`CREATE TABLE IF NOT EXISTS scraps (name TEXT)`);
const scraps = () => Number(get(`SELECT count(*) AS n FROM scraps`)!.n);
const opts = () => ({ workspaceId: 'w1', actorId: 'u1', hlc: serverClock.now(), system: true });

after(() => {
  close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});
beforeEach(() => { run(`DELETE FROM scraps`); });

describe('after the commit', () => {
  it('runs at once when nothing is open', () => {
    let ran = false;
    afterCommit(() => { ran = true; });
    assert.ok(ran);
  });

  it('waits for the outermost transaction, in the order it was asked', () => {
    const heard: string[] = [];
    tx(() => {
      afterCommit(() => heard.push('first'));
      tx(() => afterCommit(() => heard.push('second')));
      assert.deepEqual(heard, []);
    });
    assert.deepEqual(heard, ['first', 'second']);
  });

  it('never runs for a transaction that was taken back', () => {
    const heard: string[] = [];
    assert.throws(() => tx(() => { afterCommit(() => heard.push('no')); throw new Error('back'); }), /back/);
    afterCommit(() => heard.push('later'));
    assert.deepEqual(heard, ['later']);
  });

  it('steps over an effect that fails: the write is done either way', () => {
    const heard: string[] = [];
    tx(() => {
      run(`INSERT INTO scraps VALUES ('kept')`);
      afterCommit(() => { throw new Error('the bot is down'); });
      afterCommit(() => heard.push('next'));
    });
    assert.equal(scraps(), 1);
    assert.deepEqual(heard, ['next']);
  });
});

describe('before the commit', () => {
  it('looks once for each thing, when everything is written, and what it writes is part of it', () => {
    const seen: string[] = [];
    const look = (name: string) => () => { seen.push(`${name} ${scraps()}`); run(`INSERT INTO scraps VALUES ('found')`); };
    assert.throws(() => tx(() => { beforeCommit('budget', look('a')); throw new Error('back'); }), /back/);
    tx(() => {
      for (const name of ['a', 'b', 'c']) {
        run(`INSERT INTO scraps VALUES (?)`, name);
        beforeCommit('budget', look(name));
      }
      beforeCommit('budget', look('the server'), true);
      beforeCommit('kpi', look('the server'), true);
      assert.deepEqual(seen, []);
    });
    assert.deepEqual(seen, ['c 3', 'the server 4'], 'by the last to ask, and by one that yields only where nobody did');
    assert.equal(scraps(), 5);
    beforeCommit('budget', look('now'));
    assert.equal(seen.at(-1), 'now 5');
  });

  it('forgets what a part that failed had asked for, and a look that fails takes back only itself', () => {
    const seen: string[] = [];
    tx(() => {
      run(`INSERT INTO scraps VALUES ('kept')`);
      beforeCommit('budget', () => seen.push('the person'));
      assert.throws(() => savepoint(() => {
        beforeCommit('budget', () => seen.push('the rule'));
        beforeCommit('kpi', () => seen.push('the rule'));
        throw new Error('no');
      }));
      beforeCommit('page', () => { run(`INSERT INTO scraps VALUES ('half')`); throw new Error('cannot say'); });
    });
    assert.deepEqual(seen, ['the person']);
    assert.equal(scraps(), 1);
  });
});

describe('a part that may fail alone', () => {
  it('takes back its own rows and effects, and leaves the rest', () => {
    const heard: string[] = [];
    tx(() => {
      run(`INSERT INTO scraps VALUES ('the person')`);
      afterCommit(() => heard.push('the person'));
      assert.throws(() => savepoint(() => {
        run(`INSERT INTO scraps VALUES ('the rule')`);
        afterCommit(() => heard.push('the rule'));
        throw new Error('That project is private');
      }), /private/);
      savepoint(() => { run(`INSERT INTO scraps VALUES ('another rule')`); });
    });
    assert.equal(scraps(), 2);
    assert.deepEqual(heard, ['the person']);
  });

  it('nests, and is a transaction of its own where none is open', () => {
    savepoint(() => {
      run(`INSERT INTO scraps VALUES ('outer')`);
      assert.throws(() => savepoint(() => { run(`INSERT INTO scraps VALUES ('inner')`); throw new Error('no'); }));
    });
    assert.equal(scraps(), 1);
  });
});

describe('a write that is taken back', () => {
  it('is one nobody heard about: no phone, no listener, no live nudge', async () => {
    const carried: string[] = [];
    const committed: string[] = [];
    const nudged: number[] = [];
    onNotification(({ id }) => carried.push(id));
    onCommitted((_entity, row) => committed.push(String(row.id)));
    const off = subscribe('w1', (event) => nudged.push(event.seq));
    const seq = currentSeq();

    assert.throws(() => tx(() => {
      writeEntity('label', 'l1', { workspace_id: 'w1', name: 'bug' }, { ...opts(), announce: true });
      createNotification({ workspaceId: 'w1', userId: 'u1', kind: 'assigned', title: 'Yours' });
      throw new Error('the last of twenty');
    }));
    await new Promise((resolve) => setTimeout(resolve, 80));

    assert.equal(currentSeq(), seq);
    assert.deepEqual([carried, committed, nudged], [[], [], []]);

    writeEntity('label', 'l1', { workspace_id: 'w1', name: 'bug' }, { ...opts(), announce: true });
    await new Promise((resolve) => setTimeout(resolve, 80));
    off();
    assert.deepEqual(committed, ['l1']);
    assert.deepEqual(nudged, [currentSeq()]);
  });
});

describe('how a write came about', () => {
  it('reaches everything written inside, and nothing after', () => {
    const doors: (string | undefined)[] = [];
    onCommitted((_entity, _row, _before, _changed, o) => doors.push(o.cause?.door));
    withCause({ door: 'rule', ref: 'r1', name: 'Tidy up' }, () => {
      writeEntity('label', 'l2', { workspace_id: 'w1', name: 'feature' }, { ...opts(), announce: true });
      assert.equal(currentCause()?.ref, 'r1');
    });
    writeEntity('label', 'l3', { workspace_id: 'w1', name: 'docs' }, { ...opts(), announce: true });
    assert.deepEqual(doors, ['rule', undefined]);
  });

  it('is written into the trail, with the name the rule had then', () => {
    withCause({ door: 'rule', ref: 'r1', name: 'Tidy up' }, () => {
      writeEntity('project', 'p1', { workspace_id: 'w1', name: 'Website', key: 'WEB' }, { ...opts(), announce: true });
    });
    const line = get(`SELECT via, cause_id, cause_name FROM activities WHERE project_id = 'p1'`)!;
    assert.deepEqual({ ...line }, { via: 'rule', cause_id: 'r1', cause_name: 'Tidy up' });
  });
});
