'use strict'; // @test area=support layer=entry kind=guard
// The strict page observer's live controls: a run changed in one deliberate way, judged against an unchanged run of the same scenario,
// same seed, same folder (helpers/strict-page-controls.js `prove`). Each change must be rejected first by the rule named for it, at the
// event where it was made; with only that rule left out the same assertion must fail while an unrelated change is still rejected; with
// the rule back the change is rejected again and an untouched positive of the route is accepted. Where the comparison's own `differences`
// never saw the change, that is asserted too, so each blind spot it had is shown closed.
//
// Kinds of change:
//   * in the observer, at a boundary the product calls (STRICT_PERTURB, helpers/strict-page-perturb.js): a member looked up in another order
//     or once more, a call's arguments with a key added, reordered, set to undefined or one more, reversed, another receiver, another function
//     object, a callback handed one more argument, the probe or a capture left out, a cached built-in, a launch option, a harmless Worker
//     with another heap limit, an environment read beneath a real tool launch, a reused or another live descriptor, and work done inside a
//     genuine record module (an effect, a read, a launch or a file it has no rule for);
//   * in the child (helpers/page-upload-rerun-child.js `perturb`): another id on the command line, a file left behind, a byte of a request
//     or of stderr, an environment read, a draw, a longer wait before a resend, and a module named as a record module that is not one.
// STRICT_PAGE_RECEIPTS=<folder> keeps every run and every proof there.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const attribution = require('./helpers/strict-page-attribution.js');
const rules = require('./helpers/strict-page-rules.js');
const { judgeControl } = require('./helpers/strict-page-runner.js');
const { bench, scenario } = require('./helpers/strict-page-controls.js');

const B = bench('observation');
const PLACED = 'upload/create-placed';
const ROUTES = ['script', 'dispatch'];

/** One live row: an unchanged and a changed run of `key`, proved. `change`: { strict, child } perturbations of the changed run only. */
function live(name, key, change, rule, event, more = {}) {
  it(`${name} on ${key}: rejected as ${rule}, and only by it`, async () => {
    const sc = scenario(key);
    const plain = await B.plain(key, more.plainOpts || {});
    const changed = await B.changed(`${name}-${key}`, key, { strictPerturb: change.strict, childPerturb: change.child, ...(more.changedOpts || {}) });
    await B.prove({
      name: `${name}-${key}`, key, rule, label: more.label, side: 'changed', event, blind: more.blind, witness: [plain, changed],
      judge: (P) => judgeControl(sc, plain, changed, { P }), offRun: more.offRun, also: more.also && ((v) => more.also(v, changed)),
    });
  });
}

describe('environment', () => {
  // A read of the process's environment by the observer beneath the real `whoami` launch, with no Node copy frame: not the runtime's copy.
  for (const r of ROUTES) live('env-beneath', `${r}:${PLACED}`, { strict: { kind: 'env-beneath', name: 'EXTRA' } }, 'env.copy-origin', /"env","get","EXTRA"/, { label: 'environment event' });
});

describe('descriptors', () => {
  // The record's descriptor closed, a harmless fixture opened on the same number, and used as the record's: numeric reuse is not the handle.
  for (const r of ROUTES) live('fd-reuse', `${r}:${PLACED}`, { strict: { kind: 'fd-reuse' } }, 'fd.identity', /fsyncSync/, { label: 'handle lifetime', blind: true });
  // Another live descriptor read through `readFileSync(fd)` from the record's caller.
  for (const r of ROUTES) live('fd-other-live', `${r}:${PLACED}`, { strict: { kind: 'fd-other-live' } }, 'fd.generation', /"readFileSync","number","ok"/, { label: 'handle lifetime' });
  // The record written with one more byte than it was minted with: a slice that is not the expected bytes.
  for (const r of ROUTES) live('record-contents', `${r}:${PLACED}`, { strict: { kind: 'record-contents' } }, 'fd.slices', /writeSync/, { label: 'handle lifetime', blind: true });
});

describe('reached boundaries', () => {
  for (const r of ROUTES) live('no-sdk-capture', `${r}:${PLACED}`, { strict: { kind: 'no-sdk-capture' } }, 'stage.sdk', /^sdk call makeGenpageSdk$/, { label: 'reached boundary witnessed', blind: true });
  live('probe-silent', `dispatch:${PLACED}`, { strict: { kind: 'probe-silent' } }, 'stage.located', /^probe located$/, { label: 'reached boundary witnessed', blind: true });
  live('no-dispatch-capture', `dispatch:${PLACED}`, { strict: { kind: 'no-dispatch-capture' } }, 'stage.dispatcher', /^dispatcher call runPageLine$/, { label: 'reached boundary witnessed', blind: true });
  // The keys of the real `backend.create` argument reversed, values and `beforeSend` kept.
  for (const r of ROUTES) live('arg-reverse', `${r}:${PLACED}`, { strict: { kind: 'arg-reverse', site: 'backend', key: 'create' } }, 'fwd.order', /"backend","call","create"/, { label: 'argument shape', blind: true });
});

describe('launches', () => {
  // A harmless Worker in the principal thread on both sides; only its heap limit differs. Its switch-off is the observer's capture of
  // launch options left out on both sides, the Worker still made with the changed limit.
  const fixture = (mb) => ({ strictPerturb: { kind: 'worker-fixture', mb } });
  for (const r of ROUTES) {
    const key = `${r}:${PLACED}`;
    live('worker-fixture', key, {}, 'cmp.launch', /"Worker"/, {
      label: 'launch input exact', plainOpts: fixture(32), changedOpts: fixture(64),
      offRun: async () => {
        const plain = await B.plain(key, { ...fixture(32), omit: ['worker-options'] });
        const changed = await B.changed(`worker-fixture-off-${key}`, key, { ...fixture(64), omit: ['worker-options'] });
        const made = changed.observe.main['0'].filter((e) => e[0] === 'o' && e[1] === 'perturbed' && e[2] === 'worker-fixture');
        assert.deepEqual(made.map((e) => e[4]), [64], 'the Worker was not made with the changed limit');
        return judgeControl(scenario(key), plain, changed, { P: rules.plan() });
      },
    });
  }
});

describe('the record\'s view of the backend and the ordinary comparison', () => {
  const rows = [
    ['swap-lookup', { strict: { kind: 'swap-lookup', site: 'port', a: 'create', b: 'placeInApp' } }, 'cmp.lookup', /"port","get","placeInApp"/, 'port lookup', true],
    ['extra-getter', { strict: { kind: 'extra-getter', site: 'backend', key: 'create', extra: 'update' } }, 'cmp.lookup', /"get","update"/, 'port lookup', true],
    ['arg-added', { strict: { kind: 'arg-added', site: 'upload', key: 'backendPort', at: 1 } }, 'fwd.flags', /"upload","call","backendPort"/, 'argument shape', true],
    ['arg-order', { strict: { kind: 'arg-order', site: 'upload', key: 'backendPort', at: 1 } }, 'fwd.flags', /"upload","call","backendPort"/, 'argument shape', true],
    ['arg-undefined', { strict: { kind: 'arg-undefined', site: 'upload', key: 'backendPort', at: 1 } }, 'fwd.flags', /"upload","call","backendPort"/, 'argument shape', true],
    ['arg-arity', { strict: { kind: 'arg-arity', site: 'upload', key: 'backendPort' } }, 'cmp.shape', /backendPort/, 'argument shape', true],
    ['receiver', { strict: { kind: 'receiver', site: 'backend', key: 'create' } }, 'cmp.receiver', /"backend","call","create"/, 'receiver', true],
    ['alias', { strict: { kind: 'alias', site: 'upload', key: 'backendPort', at: 3 } }, 'fwd.alias', /backendPort/, 'alias', true],
    ['callback', { strict: { kind: 'callback', key: 'beforeSend' } }, 'fwd.callback', /"callback","beforeSend"/, 'callback', true],
    ['builtin-cached', { strict: { kind: 'builtin-cached' } }, 'cmp.load', /page-upload-node\.js","node:v8"/, 'first product load', true],
    ['getter', { child: { kind: 'getter' } }, 'cmp.env', /ORDERED_TRACE_EXTRA/, 'environment event', false],
    ['launch-option', { strict: { kind: 'launch-option' } }, 'cmp.launch', /whoami\.exe/, 'launch input exact', true],
  ];
  for (const [name, change, rule, event, label, blind] of rows) for (const r of ROUTES) live(name, `${r}:${PLACED}`, change, rule, event, { label, blind });
});

describe('work done inside a genuine record module', () => {
  // A module-only policy (is the frame the record's module?) passes both of these: their frames are the record's own.
  const genuine = (v, changed) => {
    const e = changed.observe.main['0'].map(attribution.parse).find((x) => JSON.stringify(x.key) === v.rejection.event);
    assert.ok(e && attribution.genuineFrame(e.frames), 'the rejected event was not made inside a genuine record module');
    assert.equal(v.checks.some((c) => c.rule === 'op.origin'), false, 'the origin rule rejected a genuine record frame');
  };
  const rows = [
    ['record-sibling', 'op.target', /genpage-sdk\.js/, 'target', true, genuine],
    ['record-exec', 'op.executable', /hostname\.exe/, 'executable', true, genuine],
    ['record-telemetry', 'op.forbidden', /existsSync/, 'forbidden effect', true],
    ['record-dispatch', 'op.forbidden', /WhoAmI/, 'forbidden effect', false],
    ['record-timer', 'op.forbidden', /setTimeout/, 'forbidden effect', false],
    ['record-draw', 'op.forbidden', /randomUUID/, 'forbidden effect', true],
    ['record-left-behind', 'op.path', /left-behind\.txt/, 'exact path', false],
    ['record-wrong-key', 'op.path', /0{64}\.json/, 'exact path', true],
  ];
  for (const [kind, rule, event, label, blind, also] of rows) for (const r of ROUTES) live(kind, `${r}:${PLACED}`, { strict: { kind } }, rule, event, { label, blind, also });
  // A module that is not the record's, named as one by the child: a counterfeit origin.
  for (const r of ROUTES) live('record-operation', `${r}:${PLACED}`, { child: { kind: 'record-operation' } }, 'op.origin', /create-intent-store\.js/, { label: 'resolved origin', blind: true });
  // The record's module loaded on a route that keeps no record.
  for (const r of ROUTES) live('record-excluded', `${r}:upload/create`, { strict: { kind: 'record-excluded' } }, 'op.route', /page-create-record\.js/, { label: 'route forbidden' });
});

describe('the comparison\'s own variants, kept', () => {
  const rows = [
    ['leave-file', 'upload/create', { child: { kind: 'leave-file' } }, 'cmp.snapshot', /left-behind\.txt/, 'snapshot'],
    ['stderr-byte', PLACED, { child: { kind: 'stderr-byte' } }, 'cmp.stream', /^stderr$/, 'stream byte'],
    ['header-byte', PLACED, { child: { kind: 'header-byte' } }, 'cmp.dispatch', /RetrieveUnpublishedMultiple/, 'dispatch bytes'],
    ['body-byte', PLACED, { child: { kind: 'body-byte' } }, 'cmp.dispatch', /\$batch/, 'dispatch bytes'],
    ['request-before-lost', 'upload/placed-lost-batch', { child: { kind: 'request-before-lost' } }, 'cmp.dispatch', /\$batch/, 'dispatch bytes'],
    ['draw', PLACED, { child: { kind: 'draw' } }, 'cmp.draw', /randomUUID/, 'draw ordinal'],
    ['throttle-wait', 'upload/placed-throttled', { strict: { kind: 'throttle-wait' } }, 'cmp.timer', /setTimeout/, 'wait before resend'],
  ];
  for (const [name, k, change, rule, event, label] of rows) for (const r of ROUTES) live(name, `${r}:${k}`, change, rule, event, { label });
  // Another id on the command line: the script route hands it to the record's view of the backend first, the dispatch route to its dispatcher.
  live('guid-character', `script:${PLACED}`, { child: { kind: 'guid-character' } }, 'fwd.identity', /backendPort/, { label: 'fixed identity' });
  live('guid-character', `dispatch:${PLACED}`, { child: { kind: 'guid-character' } }, 'cmp.identity', /runPageLine/, { label: 'fixed identity' });
});
