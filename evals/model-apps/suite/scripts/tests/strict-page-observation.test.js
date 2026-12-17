'use strict'; // @test area=support layer=entry kind=guard
// The strict page observer's own proof (helpers/strict-page-runner.js and the files it names). Every run here is of the checked-in plugin
// (HEAD, read out of git), so a control's changed run is judged against an unchanged run of the same scenario, made with the same seed
// in the same folder: the one deliberate change must be rejected, by the check named for it, at the event where it was made. A change
// the legacy comparison (helpers/create-ordered-comparison.js `differences`) does not see is reported as such, so each blind spot it had
// is shown closed.
//
// Kinds of change:
//   * in the observer, at a boundary the product calls (STRICT_PERTURB, helpers/strict-page-boundaries.js): a member looked up in another
//     order or once more, a call's arguments with a key added, reordered, set to undefined or one more, another receiver, another function
//     object, a callback handed one more argument, the probe or a capture left out, a module loaded out of order, a launch option changed,
//     and work done inside a genuine record module (an effect, a read or a launch it has no rule for, a file it must not leave);
//   * in the child (helpers/page-upload-rerun-child.js `perturb`): another id on the command line, a file left behind, a byte of a request
//     or of stderr, a module or an environment read, a draw, and a module named as a record module that is not one;
//   * in the kept receipt, read back: no service log, a trace cut to its exit, a child that never reported, an attempt dropped, a run
//     judged against another cut, and receipts folders missing a side.
// STRICT_PAGE_DISABLE=<check> turns that check off: every control that names it must then fail (the switch-off rows), and pass again
// with the check back on. STRICT_PAGE_RECEIPTS=<folder> keeps every run and verdict there.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const runner = require('./helpers/strict-page-runner.js');
const completeness = require('./helpers/strict-page-completeness.js');
const { extractTree } = require('./helpers/cli-differential.js');
const { SCENARIOS, SUPPLEMENTAL, runKept, judgeControl, slug } = runner;

const scenario = (key) => {
  const sc = [...SCENARIOS, ...SUPPLEMENTAL].find((s) => s.key === key);
  assert.ok(sc, `no scenario ${key}`);
  return sc;
};
const roots = fs.mkdtempSync(path.join(os.tmpdir(), 'strict-controls-'));
// The checked-in product, read out of git like the matrix's trees: a checkout's own folder is a development install, which keeps no
// telemetry and so starts no child process, and the controls must see what the matrix sees.
const PLUGIN_ROOT = extractTree('HEAD', path.join(roots, 'trees')).plugin;
const receipts = process.env.STRICT_PAGE_RECEIPTS ? path.resolve(process.env.STRICT_PAGE_RECEIPTS) : path.join(roots, 'receipts');
let rootCount = 0;
const freshRoot = () => path.join(roots, String((rootCount += 1)));
if (!process.env.STRICT_PAGE_RECEIPTS) process.on('exit', () => fs.rmSync(roots, { recursive: true, force: true, maxRetries: 5 }));

/** An unchanged run and a changed one of one scenario, one seed, one folder; the verdict kept with them. */
async function pair(name, key, { strict, child } = {}) {
  const sc = scenario(key);
  const root = freshRoot();
  const out = path.join(receipts, slug(name));
  const plain = await runKept(sc, PLUGIN_ROOT, root, path.join(out, 'plain'));
  const changed = await runKept(sc, PLUGIN_ROOT, root, path.join(out, 'changed'), { strictPerturb: strict, childPerturb: typeof child === 'function' ? child(plain) : child });
  return { sc, plain, changed, out };
}
// An unchanged run per scenario, for the changes made to a receipt after it was kept (nothing of it is written back).
const kept = new Map();
const plainOf = (key) => {
  if (!kept.has(key)) kept.set(key, runKept(scenario(key), PLUGIN_ROOT, freshRoot(), path.join(receipts, `plain-${slug(key)}`)));
  return kept.get(key);
};
const copyRun = (run) => ({ ...run, result: JSON.parse(JSON.stringify(run.result)), traces: { ...run.traces }, observe: { ...run.observe }, log: run.log && JSON.parse(JSON.stringify(run.log)), attempts: [...run.attempts] });
const keep = (out, name, verdict) => {
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'verdict.json'), JSON.stringify({ control: name, off: process.env.STRICT_PAGE_DISABLE || '', ...verdict }, null, 1));
};
const shown = (r) => JSON.stringify(r, null, 1).slice(0, 4000);

/**
 * The named rejection, first, at the event where the change was made: `at` is matched against the event the rejection points to (the
 * changed run's entry, or the reason a completeness check gives).
 */
function rejected(verdict, check, at) {
  assert.equal(verdict.ok, false, `the change was not rejected; legacy ${shown(verdict.legacy)}`);
  assert.equal(verdict.rejection.check, check, shown(verdict.rejection));
  if (at) assert.match(String(verdict.rejection.head || verdict.rejection.entry || verdict.rejection.why), at, shown(verdict.rejection));
}

// A host module the unchanged run did not load (as the ordered comparison's own control picks it), loaded by the changed one.
const unloadedModule = (plain) => {
  const loaded = new Set(plain.traces.main.filter((e) => e[2] === 'load').map((e) => e[3]));
  const module = fs.readdirSync(path.join(PLUGIN_ROOT, 'scripts', 'host')).filter((f) => f.endsWith('.js')).sort().find((f) => !loaded.has(`<PLUGIN>/scripts/host/${f}`));
  return { kind: 'load', module };
};
// name, scenario, change, the check that must reject it, the event it must point to, and whether the legacy comparison is blind to it.
const BOTH = (key) => [`script:${key}`, `dispatch:${key}`];
const LIVE = [
  ...BOTH('upload/create-placed').flatMap((key) => [
    [`${key} a port member looked up in the other order`, key, { strict: { kind: 'swap-lookup', site: 'port', a: 'create', b: 'placeInApp' } }, 'port lookup', /"get","(create|placeInApp)"/, true],
    [`${key} one more real backend member looked up`, key, { strict: { kind: 'extra-getter', site: 'backend', key: 'create', extra: 'update' } }, 'port lookup', /"get","update"/, true],
    [`${key} a key added to the backend port's flags`, key, { strict: { kind: 'arg-added', site: 'upload', key: 'backendPort', at: 1 } }, 'argument shape', /"call","backendPort"/, true],
    [`${key} the backend port's flags in another order`, key, { strict: { kind: 'arg-order', site: 'upload', key: 'backendPort', at: 1 } }, 'argument shape', /"call","backendPort"/, true],
    [`${key} an undefined key in the backend port's flags`, key, { strict: { kind: 'arg-undefined', site: 'upload', key: 'backendPort', at: 1 } }, 'argument shape', /"call","backendPort"/, true],
    [`${key} one more argument to the backend port`, key, { strict: { kind: 'arg-arity', site: 'upload', key: 'backendPort' } }, 'argument shape', /"call","backendPort"/, true],
    [`${key} the create called on another receiver`, key, { strict: { kind: 'receiver', site: 'backend', key: 'create' } }, 'receiver', /"call","create"/, true],
    [`${key} another function object of the same name for the warning callback`, key, { strict: { kind: 'alias', site: 'upload', key: 'backendPort', at: 3 } }, 'alias', /"call","backendPort"/, true],
    [`${key} the record's callback handed one more argument`, key, { strict: { kind: 'callback', key: 'beforeSend' } }, 'callback', /"callback","beforeSend"/, true],
    [`${key} the sdk's making not captured`, key, { strict: { kind: 'no-sdk-capture' } }, 'reached boundary witnessed', /sdk was never seen/, true],
    [`${key} a builtin already loaded before the product asks for it`, key, { strict: { kind: 'builtin-cached' } }, 'first product load', /node:v8/, true],
    [`${key} a whoami option changed before the launch`, key, { strict: { kind: 'launch-option' } }, 'launch input exact', /whoami/i, true],
    [`${key} the app id changed by one character`, key, { child: { kind: 'guid-character' } }, 'fixed identity', null, false],
    [`${key} an unrelated module loaded`, key, { child: unloadedModule }, 'first product load', /scripts\/host\//, false],
    [`${key} an environment variable read`, key, { child: { kind: 'getter' } }, 'environment event', /ORDERED_TRACE_EXTRA/, false],
    [`${key} a random id drawn`, key, { child: { kind: 'draw' } }, 'draw ordinal', /randomUUID/, false],
    [`${key} one byte of a request header`, key, { child: { kind: 'header-byte' } }, 'dispatch bytes', /"dispatch"/, false],
    [`${key} one byte of a request body`, key, { child: { kind: 'body-byte' } }, 'dispatch bytes', /"dispatch"/, false],
    [`${key} one byte added to stderr`, key, { child: { kind: 'stderr-byte' } }, 'stream byte', null, false],
    [`${key} a module named as a record module that is not one`, key, { child: { kind: 'record-operation' } }, 'resolved origin', /harness\/perturb\/scripts\/host\/create-intent-store\.js/, true],
    [`${key} the record looks for the telemetry consent`, key, { strict: { kind: 'record-telemetry' } }, 'forbidden effect', /config\.json/, true],
    [`${key} the record sends a request`, key, { strict: { kind: 'record-dispatch' } }, 'forbidden effect', /WhoAmI|dispatch/, false],
    [`${key} the record arms a timer`, key, { strict: { kind: 'record-timer' } }, 'forbidden effect', /timer|setTimeout/, false],
    [`${key} the record draws a random id`, key, { strict: { kind: 'record-draw' } }, 'forbidden effect', /randomUUID|draw/, true],
    [`${key} the genuine record module reads an unlisted sibling`, key, { strict: { kind: 'record-sibling' } }, 'target', /genpage-sdk\.js/, true],
    [`${key} the genuine record module starts a harmless unlisted executable`, key, { strict: { kind: 'record-exec' } }, 'executable', /hostname/i, true],
    [`${key} a file left in the record folder`, key, { strict: { kind: 'record-left-behind' } }, 'exact path', /left-behind\.txt/, false],
    [`${key} the record written under another key`, key, { strict: { kind: 'record-wrong-key' } }, 'exact path', /0{64}\.json/, true],
    [`${key} a record descriptor used after it was closed`, key, { strict: { kind: 'record-reused-fd' } }, 'handle lifetime', null, true],
    [`${key} the record folder's access set on its parent`, key, { strict: { kind: 'record-acl-target' } }, 'ACL', /icacls/i, true],
    [`${key} the record's bytes changed`, key, { strict: { kind: 'record-contents' } }, 'record contents', null, true],
  ]),
  ['dispatch:upload/create-placed the inspector probe silent', 'dispatch:upload/create-placed', { strict: { kind: 'probe-silent' } }, 'reached boundary witnessed', /located/, true],
  ['dispatch:upload/create-placed the dispatcher not captured', 'dispatch:upload/create-placed', { strict: { kind: 'no-dispatch-capture' } }, 'reached boundary witnessed', /dispatcher was never called/, true],
  ...BOTH('upload/placed-lost-batch').map((key) => [`${key} one byte of the request whose answer is lost`, key, { child: { kind: 'request-before-lost' } }, 'dispatch bytes', /"dispatch"/, false]),
  ...BOTH('upload/placed-throttled').map((key) => [`${key} the throttle's pause one millisecond longer`, key, { strict: { kind: 'throttle-wait' } }, 'wait before resend', /timer|setTimeout/, false]),
  ...BOTH('upload/create').map((key) => [`${key} a file left behind by an upload that failed`, key, { child: { kind: 'leave-file' } }, 'snapshot', /left-behind\.txt/, false]),
  ...BOTH('upload/create').map((key) => [`${key} a genuine record module reading on a route that keeps no record`, key, { strict: { kind: 'record-excluded' } }, 'route forbidden', /create-intent-store|page-create/, false]),
  ...BOTH('upload/create').map((key) => [`${key} a module named as a record module on a route that keeps no record`, key, { child: { kind: 'record-operation' } }, 'route forbidden', /create-intent-store/, false]),
];

describe('a deliberate change is rejected by its check, at its event', { concurrency: 4 }, () => {
  for (const [name, key, change, check, at, blind] of LIVE) {
    it(name, async () => {
      const { sc, plain, changed, out } = await pair(name, key, change);
      const verdict = judgeControl(sc, plain, changed);
      keep(out, name, { expect: check, blind, ...verdict });
      rejected(verdict, check, at);
      if (blind) assert.equal(verdict.legacy, null, `the legacy comparison already saw it: ${shown(verdict.legacy)}`);
    });
  }
});

// Changes made to a kept receipt as it is read back: what a run that left less evidence looks like.
const TAMPERED = [
  ['no service log', 'script:upload/create-placed', (run) => { run.log = null; run.result.service = null; }, 'service present', /no readable log/],
  ['a trace cut to its exit', 'dispatch:upload/create-placed', (run) => { run.traces.main = run.traces.main.filter((e) => e[2] === 'exit' || e[2] === 'end'); }, 'trace complete', /lines mirrored/],
  ['a child that never reported', 'script:upload/placed-lost-batch', (run) => { delete run.observe['run-1']; delete run.traces['run-1']; }, 'launch reconciled', /never reported/],
  ['an attempt dropped before the cut', 'dispatch:upload/placed-lost-batch', (run) => { run.attempts.pop(); }, 'dispatch prefix', /attempted/],
  ['killed after the first write, judged as cut after the second', 'script:upload/placed-killed-after-batch', null, 'terminal match', /write 2/, (sc) => ({ ...sc, killAfterWrite: 2 })],
  ['interrupted at the first write, judged as ending normally', 'dispatch:upload/sigint-placed', null, 'terminal match', /no normal end/, (sc) => ({ ...sc, sigintAtWrite: false })],
];

describe('a run that left less evidence is rejected for it', { concurrency: 4 }, () => {
  for (const [name, key, tamper, check, at, judgedAs] of TAMPERED) {
    it(`${key} ${name}`, async () => {
      const plain = await plainOf(key);
      const changed = copyRun(plain);
      if (tamper) tamper(changed);
      const sc = judgedAs ? judgedAs(scenario(key)) : scenario(key);
      const verdict = judgeControl(sc, plain, changed);
      keep(path.join(receipts, slug(`${key} ${name}`)), name, { expect: check, ...verdict });
      rejected(verdict, check, at);
    });
  }
});

describe('the selection and the receipts are exactly the matrix', () => {
  const pick = (keys) => keys.map((k) => scenario(k));
  const manifestRejects = (fn, at) => assert.throws(fn, (e) => e.check === 'manifest exact' && at.test(e.message));
  it('the 92 ordered scenarios, 22 of them able to keep a record, are the matrix', () => {
    assert.equal(completeness.selection(SCENARIOS).length, 92);
    assert.equal(SCENARIOS.filter(runner.mayKeepRecord).length, 22);
  });
  it('one scenario fewer is not the matrix', () => manifestRejects(() => completeness.selection(SCENARIOS.slice(1)), /91 scenarios/));
  it('a scenario listed twice is not the matrix', () => manifestRejects(() => completeness.selection([...SCENARIOS.slice(1), SCENARIOS[2]]), /twice/));
  it('an empty selection', () => manifestRejects(() => completeness.selection([], { only: [] }), /empty/));
  it('an unknown key', () => manifestRejects(() => completeness.selection([], { only: ['script:upload/nothing'] }), /unknown/));
  it('a key named twice', () => manifestRejects(() => completeness.selection(pick(['script:upload/create']), { only: ['script:upload/create', 'script:upload/create'] }), /twice/));
  it('the matrix and the supplemental pair mixed', () => {
    const only = ['script:upload/create', SUPPLEMENTAL[0].key];
    manifestRejects(() => completeness.selection(pick(only), { only }), /mixed/);
  });
  it('a selection that is not the scenarios named', () => manifestRejects(() => completeness.selection(pick(['script:upload/create']), { only: ['script:upload/update'] }), /not the scenarios named/));
  it('a receipts folder with a side, a verdict or a case missing, or a case too many', () => {
    const out = path.join(roots, 'manifest');
    const chosen = ['script:upload/create', 'dispatch:upload/create', 'script:upload/update'];
    for (const [i, k] of chosen.entries()) {
      for (const side of ['candidate', 'candidate-again', 'parent']) {
        fs.mkdirSync(path.join(out, `00${i + 1}-${slug(k)}`, side), { recursive: true });
        fs.writeFileSync(path.join(out, `00${i + 1}-${slug(k)}`, side, 'result.json'), '{}');
      }
      fs.writeFileSync(path.join(out, `00${i + 1}-${slug(k)}`, 'verdict.json'), '{}');
    }
    assert.deepEqual(completeness.manifest(out, chosen), []);
    fs.rmSync(path.join(out, `001-${slug(chosen[0])}`, 'parent'), { recursive: true });
    fs.rmSync(path.join(out, `002-${slug(chosen[1])}`, 'verdict.json'));
    fs.rmSync(path.join(out, `003-${slug(chosen[2])}`), { recursive: true });
    fs.mkdirSync(path.join(out, '004-script_upload_turn'));
    assert.deepEqual(completeness.manifest(out, chosen).map((p) => [p.check, p.why]), [
      ['manifest exact', `001-${slug(chosen[0])} has no parent result`],
      ['manifest exact', `002-${slug(chosen[1])} has no verdict`],
      ['manifest exact', `no receipt for 003-${slug(chosen[2])}`],
      ['manifest exact', 'a receipt that is not of the selection: 004-script_upload_turn'],
    ]);
  });
});

describe('what is left alone passes', { concurrency: 4 }, () => {
  for (const key of [...BOTH('upload/create-placed'), ...BOTH('upload/placed-killed-after-batch'), 'script:upload/update', 'dispatch:command/add-to-app']) {
    it(`${key}: a second run of one tree is the same, with its genuine record authorised`, async () => {
      const { sc, plain, changed, out } = await pair(`same ${key}`, key);
      const verdict = judgeControl(sc, plain, changed);
      keep(out, `same ${key}`, verdict);
      assert.equal(verdict.ok, true, shown(verdict.rejection));
      assert.equal(completeness.sameRun(plain, changed), null);
      const record = changed.traces.main.filter((e) => e[e.length - 1] === 'record').length;
      assert.equal(record > 0, runner.mayKeepRecord(sc), 'a record is made exactly where one may be kept');
    });
  }
});
