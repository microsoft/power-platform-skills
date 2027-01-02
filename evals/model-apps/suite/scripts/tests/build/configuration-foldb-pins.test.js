'use strict'; // @test area=build layer=unit kind=golden
// The protected configuration write modules (host/configuration-protected.js, -value-entrance.js, -build.js, -create-writer.js,
// -create-guard.js and declared-configuration-io.js), pinned at their old paths against answers recorded from the code before they
// moved into the engine (fixtures/configuration-foldb-pins.json): the shape of every export, the receipt guards and the value
// entrance called directly, every pass of the protected route (each kind created, unchanged, updated, cleared, refused and adopted,
// the opt-in removed, no hookup) against the real maker-SDK bundle and the strict in-memory org (helpers/configuration-foldb-vectors.js),
// and the restore of a download from the binding store a protected build wrote: what each run decides, each request it sends in
// order with a hash of its body, the files it leaves, and that no bound value or connection reaches any of it. The faults at each
// protected write are pinned in configuration-foldb-faults*.test.js, the recovery command after each default write in
// configuration-foldb-recovery*.test.js (helpers/configuration-foldb-fault-groups.js).
//
// CONFIGURATION_FOLDB_PINS_RECORD=1 rewrites the fixture; only ever from the code the pins are meant to hold.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const W = require('../helpers/configuration-foldb-vectors.js');
const { pinSuite, shapeOf } = require('../helpers/configuration-foldb-suite.js');

const { pin, env } = pinSuite({ fixture: 'configuration-foldb-pins.json', record: process.env.CONFIGURATION_FOLDB_PINS_RECORD === '1' });
const OLD_PATHS = ['configuration-protected', 'configuration-value-entrance', 'configuration-build', 'configuration-create-writer',
  'configuration-create-guard', 'declared-configuration-io'];

test('the old paths export the same names, in the same order, of the same kinds, lengths and tables', () => {
  pin('shapes', Object.fromEntries(OLD_PATHS.map((name) => [name, shapeOf(W.lib(name))])));
});

const settledSync = (norm, fn) => {
  try {
    return { value: norm.value(fn()) };
  } catch (e) {
    return { threw: norm.value({ name: e && e.name, message: String(e && e.message), code: e && e.code, retry: e && e.retry, phase: e && e.phase }) };
  }
};

test('the value entrance answers the same', () => {
  const { norm } = env();
  const E = W.lib('configuration-value-entrance');
  const id = '00000000-0000-4000-8000-00000000000a';
  const accept = E.acceptValueResult({ token: 't', planned: [], key: '["p","value"]', id });
  const answers = [undefined, null, '', {}, { environmentvariablevalueid: id }, { environmentvariablevalueid: id.toUpperCase() },
    { environmentvariablevalueid: '00000000-0000-4000-8000-00000000000b' }, { error: { code: 'x' } }, [], 'text', 0, { status: 204 }];
  // A planned object not made by the plan is refused when the classifier is made.
  const classify = settledSync(norm, () => typeof E.classifierFor({ token: 't', planned: [], key: '["p","value"]', id }));
  pin('value-entrance', {
    accept: answers.map((a) => settledSync(norm, () => accept(a))),
    classify,
    recordReadOnce: (() => {
      const recorded = { token: 't', planned: [], key: 'k', id };
      const a = E.acceptValueResult(recorded);
      recorded.id = 'other';
      return a({ environmentvariablevalueid: id });
    })(),
  });
});

test('the receipt guards called directly answer the same', () => {
  const e = env();
  const G = W.lib('configuration-create-guard');
  const empty = e.makeTemp('foldb-ws-');
  const missing = path.join(empty, 'missing');
  const stray = e.makeTemp('foldb-stray-');
  fs.writeFileSync(path.join(stray, 'configuration-create-state.json'), '{ not json');
  const s = W.protectedSpec();
  const halt = Object.assign(new Error('configuration-create-pending: a unit is open'), { name: 'ConfigurationCreateHalt', code: 'configuration-create-pending', unitId: 'u', rootId: null, nextStep: 'n', reason: undefined });
  pin('guard', {
    declarations: settledSync(e.norm, () => G.createDeclarationsOf(s)),
    declarationsOfNothing: [undefined, null, 'x', {}].map((v) => settledSync(e.norm, () => G.createDeclarationsOf(v))),
    work: [undefined, ['pages'], ['data-model', 'pages'], 'data-model'].map((p) => [G.configurationWorkOf(s, p), G.configurationWorkOf({ entities: [] }, p)]),
    toBuildHalt: settledSync(e.norm, () => { const b = G.toBuildHalt(halt); return { name: b.name, message: b.message, code: b.code, retry: b.retry, phase: b.phase, recoverable: b.recoverable, unitId: b.unitId, rootId: b.rootId, nextStep: b.nextStep, own: Object.keys(b) }; }),
    clearEmpty: settledSync(e.norm, () => G.assertConfigurationCreatesClear(empty, { spec: s, env: 'https://contoso.crm.dynamics.com' })),
    clearMissing: settledSync(e.norm, () => G.assertConfigurationCreatesClear(missing, { spec: s, env: 'https://contoso.crm.dynamics.com' })),
    clearStray: settledSync(e.norm, () => G.assertConfigurationCreatesClear(stray, { spec: s, env: 'https://contoso.crm.dynamics.com' })),
    clearStrayNoUrl: settledSync(e.norm, () => G.assertConfigurationCreatesClear(stray, { spec: s, env: 'not a url' })),
    teardownEmpty: settledSync(e.norm, () => G.assertTeardownClear(empty)),
    teardownStray: settledSync(e.norm, () => G.assertTeardownClear(stray)),
    acknowledgeEmpty: settledSync(e.norm, () => G.acknowledgeQuarantines(empty, 'q1, q2')),
    acknowledgeStray: settledSync(e.norm, () => G.acknowledgeQuarantines(stray, '')),
  });
});

for (const [name, run] of Object.entries(W.PROTECTED_SCENARIOS)) {
  test(`the protected route answers the same: ${name}`, async () => {
    const { h, runs } = await run(env());
    assert.deepEqual(h.org.unexpected, [], 'every request the case sends is one the org models');
    assert.deepEqual(W.leaks(runs, h.dirs), [], 'no bound value or connection reaches a record or a file');
    pin(`scenario:${name}`, runs);
  });
}

test('the restore of a download from a protected build answers the same', async () => {
  const { h, runs } = await W.restoreCase(env());
  assert.deepEqual(h.org.unexpected, []);
  assert.deepEqual(W.leaks(runs, h.dirs), [], 'no bound value or connection reaches a record or a file');
  pin('restore', runs);
});
