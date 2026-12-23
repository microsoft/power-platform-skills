'use strict';

/**
 * Catalog integrity smoke-test.
 *
 * Runs against the REAL on-disk catalog at
 * `plugins/power-pages/components/react/`. Verifies that:
 *
 *   1. Every `oob_components/<Pascal>.tsx` only imports shadcn primitives that
 *      exist as `shadcn_components/<kebab>.tsx` (no dangling `@/components/ui/x`).
 *   2. Every `oob_components/<Pascal>.tsx` only imports sibling OOB composites
 *      that exist as `oob_components/<Other>.tsx`.
 *   3. Every `shadcn_components/<kebab>.tsx` only imports sibling primitives
 *      that exist (no cross-tier or dangling imports).
 *
 * This catches accidental deletions / renames that would break a scaffold.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  listOobNames,
  listShadcnNames,
  parseCatalogImports,
  resolveComponentsRoot,
} = require('../../lib/install-oob-composites');

const ROOT = resolveComponentsRoot();
const SHADCN_DIR = path.join(ROOT, 'react', 'shadcn_components');
const OOB_DIR = path.join(ROOT, 'react', 'oob_components');

test('catalog dirs exist and contain at least one .tsx each', () => {
  assert.ok(fs.existsSync(SHADCN_DIR));
  assert.ok(fs.existsSync(OOB_DIR));
  assert.ok(listShadcnNames(ROOT).length > 0);
  assert.ok(listOobNames(ROOT).length > 0);
});

test('every oob composite only imports primitives + composites that exist', () => {
  const shadcn = new Set(listShadcnNames(ROOT));
  const oob = new Set(listOobNames(ROOT));
  const errors = [];
  for (const name of oob) {
    const src = fs.readFileSync(path.join(OOB_DIR, `${name}.tsx`), 'utf8');
    const { ui, oob: oobImports } = parseCatalogImports(src);
    for (const u of ui) {
      if (!shadcn.has(u)) errors.push(`oob/${name} imports missing primitive '${u}'`);
    }
    for (const o of oobImports) {
      if (!oob.has(o)) errors.push(`oob/${name} imports missing composite '${o}'`);
    }
  }
  assert.deepEqual(errors, [], errors.join('\n'));
});

test('every shadcn primitive only imports other primitives that exist', () => {
  const shadcn = new Set(listShadcnNames(ROOT));
  const errors = [];
  for (const name of shadcn) {
    const src = fs.readFileSync(path.join(SHADCN_DIR, `${name}.tsx`), 'utf8');
    const { ui, oob } = parseCatalogImports(src);
    for (const u of ui) {
      if (!shadcn.has(u)) errors.push(`shadcn/${name} imports missing primitive '${u}'`);
    }
    if (oob.size) {
      errors.push(`shadcn/${name} imports OOB composite(s): ${[...oob].join(', ')} (cross-tier dependency)`);
    }
  }
  assert.deepEqual(errors, [], errors.join('\n'));
});

test('_runtime contains canonical scaffold files and on-demand hook sources', () => {
  for (const rel of [
    'tailwind.config.js', 'postcss.config.js', 'components.json',
    'globals.css',
    path.join('lib', 'utils.ts'),
    path.join('hooks', 'use-toast.ts'),
    path.join('hooks', 'use-mobile.tsx'),
  ]) {
    assert.ok(fs.existsSync(path.join(ROOT, 'react', '_runtime', rel)), `missing _runtime/${rel}`);
  }
});
