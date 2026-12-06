'use strict'; // @test area=support layer=unit kind=behaviour

const { PLUGIN_ROOT } = require('../../scripts/tests/helpers/plugin-root.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const { SUPPORT_CODES, supportError } = require('../../../../../plugins/model-apps/engine/support/errors.js');

const SUPPORT_DIR = path.join(PLUGIN_ROOT, 'engine', 'support');

test('every code a support helper names is on the closed list, and the list holds no unused code', () => {
  const named = new Set();
  for (const file of fs.readdirSync(SUPPORT_DIR).filter((name) => name.endsWith('.js') && name !== 'errors.js')) {
    const source = fs.readFileSync(path.join(SUPPORT_DIR, file), 'utf8');
    for (const [, key] of source.matchAll(/SUPPORT_CODES\.([A-Z_]+)/g)) {
      assert.ok(Object.hasOwn(SUPPORT_CODES, key), `${file} names SUPPORT_CODES.${key}, which is not on the list`);
      named.add(key);
    }
  }
  assert.deepEqual([...named].sort(), Object.keys(SUPPORT_CODES).sort());
});

test('supportError refuses a code that is not on the closed list', () => {
  assert.equal(supportError(SUPPORT_CODES.CYCLE, 'm').code, 'SUPPORT_CYCLE');
  for (const code of [undefined, 'CYCLE', 'SUPPORT_NOPE', 'support_cycle']) {
    assert.throws(() => supportError(code, 'm'), (error) => error instanceof TypeError && !('code' in error), String(code));
  }
});