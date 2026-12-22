/**
 * What the support window brings with it onto somebody else's site.
 *
 * Every visitor who opens the chat downloads whatever `main.tsx` reaches, and
 * reaching is easy: a text field shared a file with the app's dropdown, the
 * dropdown brings a popover, and for a day each first click cost 24 KB more
 * for a thing the window never shows. Nothing failed. This walks the imports
 * and names the parts of the app that have no business there.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';

const src = resolve(dirname(fileURLToPath(import.meta.url)), '../src');

/** The app's floating layers, its catalogue, and its copy of the workspace. */
const NOT_THERE = [/^kernel\/i18n\//, /^kernel\/sync\//, /^kernel\/identity\//, /ui\/(popover|menu|menu-button|sheet|select-list|field)\.tsx?$/];

function reached(entry: string): Map<string, string> {
  const from = new Map([[entry, '']]);
  const queue = [entry];
  for (let file = queue.shift(); file; file = queue.shift()) {
    // An `import type` is erased and costs nobody a byte.
    for (const [, path] of readFileSync(file, 'utf8').matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from\s+'(\.[^']+)'/gm)) {
      const at = resolve(dirname(file), path);
      const found = [at, `${at}.ts`, `${at}.tsx`, join(at, 'index.ts')].find((one) => /\.tsx?$/.test(one) && existsSync(one));
      if (found && !from.has(found)) {
        from.set(found, file);
        queue.push(found);
      }
    }
  }
  return from;
}

it('the visitor\'s window brings nothing of the app it does not draw', () => {
  const files = reached(join(src, 'adapters/widget/main.tsx'));
  assert.ok(files.size > 8, `the walk found only ${files.size} files, so it is the walk that is broken`);
  const strays = [...files].filter(([file]) => NOT_THERE.some((one) => one.test(relative(src, file))))
    .map(([file, by]) => `${relative(src, file)}, by way of ${relative(src, by)}`);
  assert.deepEqual(strays, []);
});
