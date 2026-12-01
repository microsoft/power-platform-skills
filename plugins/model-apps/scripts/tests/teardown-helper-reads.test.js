'use strict'; // @test area=teardown layer=root kind=behaviour
// teardownModelApp, the exported teardown a caller hands its own SDK to, reads what it is handed in the order the command line's run
// always read it: the spec first, validated as the caller's own object, and nothing of the options or the deps before a refusal — an
// invalid spec, a teardown not authorized by allowDestructive. A caller's SDK getter that throws (no SDK in this process) is therefore
// never reached on a refusal, and a spec that is not an object, or that the engine cannot take as plain data, is answered, not thrown.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { teardownModelApp } = require('../teardown-model-app.js');

const SAMPLE = path.join(__dirname, '..', '..', 'samples', 'app-spec.support-desk.json');
const sample = () => JSON.parse(fs.readFileSync(SAMPLE, 'utf8'));
const noSdk = () => ({ get sdk() { throw new Error('sdk not available'); } });

test('an invalid spec is answered without reading the SDK', async () => {
  const r = await teardownModelApp({}, {}, noSdk());
  assert.equal(r.ok, false);
  assert.equal(r.errors[0], 'solution.uniqueName is required');
});

test('a teardown not authorized is refused without reading the SDK', async () => {
  const r = await teardownModelApp(sample(), { apply: true, allowDestructive: false }, noSdk());
  assert.equal(r.ok, false);
  assert.match(r.errors[0], /^teardown of \d+ artifact\(s\) requires --allow-destructive$/);
});

test('an invalid spec is answered without reading the options', async () => {
  const r = await teardownModelApp({}, { get apply() { throw new Error('apply read'); } }, {});
  assert.equal(r.ok, false);
  assert.equal(r.errors[0], 'solution.uniqueName is required');
});

test('no spec at all is answered in the contract\'s words, not thrown', async () => {
  assert.deepEqual(await teardownModelApp(undefined, { apply: true, allowDestructive: true }, {}), { ok: false, errors: ['spec is not an object'] });
});

test('a spec holding a cycle is answered as a refusal, not thrown, and nothing is deleted', async () => {
  const spec = sample();
  spec.app.loop = spec.app;
  const r = await teardownModelApp(spec, { apply: true, allowDestructive: true }, noSdk());
  assert.equal(r.ok, false);
  assert.ok(Array.isArray(r.errors) && r.errors.length === 1, JSON.stringify(r));
});
