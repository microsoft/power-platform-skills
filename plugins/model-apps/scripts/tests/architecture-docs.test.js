'use strict'; // @test area=architecture layer=unit kind=guard
// docs/architecture/current-structure.md is generated from the code by helpers/architecture-map.js. This test
// fails when the committed doc no longer says what the code measures: the prose and every exact number must
// match; a `~` line count may drift 10% before the doc must be regenerated.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DOC, measureStructure, renderStructure } = require('./helpers/architecture-map');
const { PLUGIN_ROOT } = require('./helpers/architecture');
const fold = require('./helpers/fold-switch');

const REGENERATE = 'Run `node scripts/tests/helpers/architecture-map.js --write` from plugins/model-apps and commit the doc.';
const APPROX = /~([\d,]+)/g;

// The doc is generated: while the fold is in progress it is regenerated once per merge (helpers/fold-switch.js), not by each unit.
test('docs/architecture/current-structure.md matches the code it describes', { skip: fold.driftSkip() }, () => {
  const committed = fs.readFileSync(DOC, 'utf8').replace(/\r\n/g, '\n');
  const fresh = renderStructure(measureStructure());
  const mask = (s) => s.replace(APPROX, '~N');
  assert.equal(mask(committed), mask(fresh), `the structure doc drifted from the code. ${REGENERATE}`);
  const nums = (s) => [...s.matchAll(APPROX)].map((m) => Number(m[1].replace(/,/g, '')));
  const was = nums(committed);
  const now = nums(fresh);
  const drifted = was.map((n, i) => [n, now[i]]).filter(([a, b]) => Math.abs(a - b) > Math.max(10, b * 0.1));
  assert.deepEqual(drifted, [], `line counts moved more than 10% (doc, code): ${JSON.stringify(drifted)}. ${REGENERATE}`);
});

test('every state location in the structure doc is still owned by the module it names', { skip: fold.driftSkip() }, () => {
  const missing = measureStructure().state.filter((s) => !s.ok).map((s) => `${s.where} (${s.module})`);
  assert.deepEqual(missing, [], `fix the STATE table in helpers/architecture-map.js: ${missing.join('; ')}`);
});

test('every relative link in docs/architecture/ resolves', () => {
  const dir = path.join(PLUGIN_ROOT, 'docs', 'architecture');
  const broken = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, e.name);
      if (e.isDirectory()) { walk(abs); continue; }
      if (!e.name.endsWith('.md')) continue;
      for (const m of fs.readFileSync(abs, 'utf8').matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
        if (/^[a-z]+:/i.test(m[1])) continue;
        if (!fs.existsSync(path.resolve(path.dirname(abs), m[1]))) broken.push(`${path.relative(PLUGIN_ROOT, abs)} -> ${m[1]}`);
      }
    }
  };
  walk(dir);
  assert.deepEqual(broken, []);
});
