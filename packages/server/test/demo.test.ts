/**
 * The seeded demo: what its shared account may not do, and what it has to hold
 * for the browser checks that walk it.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-demo-${process.pid}`;
// Env is read when the module loads, hence up here.
process.env.KOLIBRI_DEMO = 'true';

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, describe, it } from 'node:test';
import { coversProject, helpLines } from '@kolibri/shared';

const db = await import('../src/kernel/platform/db/index.ts');
const { seedDemoData } = await import('../src/modules/operations/demo.ts');
(await import('../src/wiring.ts')).installEffects();

after(() => {
  db.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});

describe('the seeded demo with KOLIBRI_DEMO', () => {
  it('does not make the shared account an instance administrator', () => {
    assert.equal(seedDemoData(), true);
    const ada = db.get<any>(`SELECT is_admin FROM users WHERE email = 'ada@kolibri.dev'`);
    assert.ok(ada, 'the demo account exists');
    assert.equal(ada.is_admin, 0, 'anybody signing in to the public demo could rewire the server');
    assert.equal(db.get<any>(`SELECT count(*) AS n FROM users WHERE is_admin = 1`).n, 0);
  });
});

describe('what the seeded demo holds for the checks that walk it', () => {
  /*
   * The browser checks see only what the seed made. With no custom field in it
   * no task sheet had one, and the field editor came apart at 340px with
   * nothing to notice — so this says the field is there, everywhere, with help
   * that is a list, and a seed that loses it fails here rather than quietly
   * leaving the checks with less to look at.
   */
  it('has a custom field with help, asked in every project', () => {
    seedDemoData();
    const projects = db.all<any>(`SELECT id FROM projects WHERE deleted_at IS NULL`);
    const fields = db.all<any>(`SELECT * FROM custom_fields WHERE deleted_at IS NULL AND archived = 0`)
      .map((row) => ({ ...row, projects: JSON.parse(row.projects) }));
    const helped = fields.filter((field) => helpLines(field.help).length > 1);
    assert.ok(helped.length, 'no field in the demo has help that is a list');
    for (const project of projects) {
      assert.ok(helped.some((field) => coversProject(field, project.id)), `project ${project.id} asks no field with help`);
    }
  });
});
