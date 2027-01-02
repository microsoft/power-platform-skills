'use strict'; // @test area=features layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// A create body that has no JSON text is refused BEFORE the create's receipt is written, as it was before the dashboard modules moved
// into the engine. The body the SDK would send is worked out (create-request-body.js expectedCreateBody), serialized (canonicalJson) and
// hashed, and the hash goes into the receipt the store keeps for the create. `JSON.stringify` answers undefined for a symbol or a
// function; Node's crypto refused that with ERR_INVALID_ARG_TYPE, so no receipt was written. A hash of the text "undefined" would write
// one and then stop the run as a changed draft, leaving a receipt no create matches. Each vector runs in an OS process of its own
// (helpers/dashboard-body-refusal-child.js: the library path reads expectedCreateBody once, at load) and must answer exactly what the
// merge-base answered (fixtures/dashboard-body-refusal.json, recorded by running the same child there): the error chain, whether a
// receipt exists, and the writes that reached the service (none).
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CHILD = path.join(SORTED_TESTS_DIR, 'helpers', 'dashboard-body-refusal-child.js');
const RECORDED = require('../fixtures/dashboard-body-refusal.json').vectors;

function run(vector) {
  const out = spawnSync(process.execPath, [CHILD, vector], { encoding: 'utf8', env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' } });
  assert.strictEqual(out.status, 0, `${vector}: ${out.stderr}`);
  const line = out.stdout.split(/\r?\n/).find((l) => l.startsWith('{'));
  assert.ok(line, `${vector}: no result line in ${out.stdout}`);
  return JSON.parse(line);
}

test('a create body with no JSON text is refused as before the move: no receipt is written for a symbol or a function, the same error chain and no write for every vector', () => {
  assert.deepStrictEqual(Object.keys(RECORDED), ['undefined', 'symbol', 'function', 'throwing-toJSON']);
  for (const [vector, expected] of Object.entries(RECORDED)) assert.deepStrictEqual(run(vector), expected, vector);
  assert.strictEqual(RECORDED.symbol.receipt, false);
  assert.strictEqual(RECORDED.symbol.error[1].code, 'ERR_INVALID_ARG_TYPE');
});
