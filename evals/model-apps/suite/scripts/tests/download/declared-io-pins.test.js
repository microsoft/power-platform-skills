'use strict'; // @test area=download layer=unit kind=pin
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The declared read and write-back modules (lib/declared-{form,view,chart,dashboard,rule,bpf}-io.js, engine/features/app/persona-restore.js,
// host/managed-fragments.js, host/managed-restore-report.js), pinned at their old paths against answers recorded from the code
// before it moved into the engine (fixtures/declared-io-pins.json): what each old path exports and the shape of each export, the
// pure answers over malformed inputs, every restore over a scripted SDK (its calls, its answer and the spec it leaves), the store
// file's refusals, and the fragments file (its name, its bytes, the order of its file calls, the default clock and random suffix).
//
// The families take the store reader off host/declared-form-io.js when they load, as they always did, so a reader replaced on that
// module BEFORE they load is the one they call (and is called bare); restoreManagedForms calls its own and never the export.
//
// DECLARED_IO_PINS_RECORD=1 rewrites the fixture; only ever from the code the pins are meant to hold.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const FIXTURE = path.join(SORTED_TESTS_DIR, 'fixtures', 'declared-io-pins.json');
const RECORD = process.env.DECLARED_IO_PINS_RECORD === '1';
const LIB = path.join(PLUGIN_ROOT, 'scripts', 'lib');
const OLD_PATHS = ['declared-form-io', 'declared-view-io', 'declared-chart-io', 'declared-dashboard-io', 'declared-rule-io', 'declared-bpf-io', 'persona-restore', 'managed-fragments', 'managed-restore-report'];
const { scriptedSdk, validators, storeHarness, viewDeclarationAnswers, chartDeclarationAnswers, fragmentsTextAnswers, committedAnswers, proofAnswers, restoreViewsChartsAnswers, restoreDashboardRuleBpfAnswers, personaProverAnswers, layerAnswers } = require('../helpers/declared-io-vectors.js');
const answers = {};
let tmpRoot = null;

// Paths and line ends as one platform writes them, so a recording from Windows reads the same on Linux.
function normalize(value) {
  if (value === undefined) return null;
  return JSON.parse(JSON.stringify(value, (_k, v) => {
    if (v instanceof Map) return { map: [...v.entries()] };
    if (v instanceof Set) return { set: [...v] };
    if (typeof v === 'bigint') return { bigint: String(v) };
    if (typeof v !== 'string') return v;
    let s = v;
    if (tmpRoot) s = s.split(tmpRoot).join('<tmp>').split(fs.realpathSync.native(tmpRoot)).join('<tmp>');
    return s.replace(/\\/g, '/');
  }));
}
const outcome = (fn) => {
  try {
    return { value: normalize(fn()) };
  } catch (e) {
    return { threw: normalize({ message: String(e && e.message), code: e && e.code }) };
  }
};
const settled = async (fn) => {
  try {
    return { value: normalize(await fn()) };
  } catch (e) {
    return { threw: normalize({ message: String(e && e.message), code: e && e.code }) };
  }
};

function constructible(fn) {
  try {
    Reflect.construct(String, [], fn);
    return true;
  } catch {
    return false;
  }
}

function shapeOf(mod) {
  const out = [];
  for (const name of Object.keys(mod)) {
    const d = Object.getOwnPropertyDescriptor(mod, name);
    const v = d.value;
    const entry = { name, writable: d.writable, enumerable: d.enumerable, configurable: d.configurable, type: typeof v };
    if (typeof v === 'function') Object.assign(entry, { length: v.length, fnName: v.name, kind: v.constructor.name, constructible: constructible(v), ownPrototype: Object.prototype.hasOwnProperty.call(v, 'prototype') });
    else entry.value = normalize(v);
    out.push(entry);
  }
  return out;
}

test.before(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'declared-io-pins-'));
});
test.after(() => {
  if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
  if (RECORD) {
    fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
    fs.writeFileSync(FIXTURE, `${JSON.stringify(answers, null, 2)}\n`);
  }
});

// Every section is compared on its own, so a failure names the section.
function pin(section, value) {
  answers[section] = normalize(value);
  if (RECORD) return;
  const recorded = JSON.parse(fs.readFileSync(FIXTURE, 'utf8').replace(/\r\n/g, '\n'));
  assert.deepEqual(answers[section], recorded[section], section);
}

const formIo = require('../../../../../../plugins/model-apps/scripts/host/declared-form-io.js');
const shapes = { 'declared-form-io': shapeOf(formIo) };

// The store reader the families capture when they load: a stand-in answering crafted groups, recording how it was called
// (helpers/declared-io-vectors.js storeHarness).
const store = storeHarness();
const realReader = formIo.readManagedFormFile;
formIo.readManagedFormFile = function fakeReader(...args) {
  return store.reader.apply(this, args);
};
const viewIo = require('../../../../../../plugins/model-apps/scripts/host/declared-view-io.js');
const chartIo = require('../../../../../../plugins/model-apps/scripts/host/declared-chart-io.js');
const dashboardIo = require('../../../../../../plugins/model-apps/scripts/host/declared-dashboard-io.js');
const ruleIo = require('../../../../../../plugins/model-apps/scripts/host/declared-rule-io.js');
const bpfIo = require('../../../../../../plugins/model-apps/scripts/host/declared-bpf-io.js');
const fragments = require('../../../../../../plugins/model-apps/scripts/host/managed-fragments.js');
const personaRestore = require('../../../../../../plugins/model-apps/engine/features/app/persona-restore.js');
formIo.readManagedFormFile = realReader;
// The shapes are recorded under each module's old name; a module since moved from scripts/lib to scripts/host is read there, and
// one whose old path was a pure re-export, since removed, is read from the engine module it re-exported (the same names, in order).
const HOST = path.join(PLUGIN_ROOT, 'scripts', 'host');
const REMOVED = { 'persona-restore': path.join(PLUGIN_ROOT, 'engine', 'features', 'app', 'persona-restore.js') };
const at = (name) => REMOVED[name] || (fs.existsSync(path.join(LIB, `${name}.js`)) ? path.join(LIB, `${name}.js`) : path.join(HOST, `${name}.js`));
for (const name of OLD_PATHS) shapes[name] = shapes[name] || shapeOf(require(at(name)));

test('the old paths export the same names, kinds, lengths and property shapes', () => {
  pin('shapes', shapes);
});

test('viewDeclarationFromLive answers the same over plain and malformed views', () => {
  pin('viewDeclarationFromLive', viewDeclarationAnswers(viewIo));
});

test('chartDeclarationFromLive answers the same over plain and malformed charts', () => {
  pin('chartDeclarationFromLive', chartDeclarationAnswers(chartIo));
});

test('the fragments text, stubs and constants answer the same', () => {
  pin('fragmentsText', fragmentsTextAnswers(fragments, personaRestore));
});

test('committedUnits and the declared-by-key maps answer the same', () => {
  pin('committedUnits', committedAnswers(formIo, ruleIo, bpfIo));
});

test('the proof checks answer the same over malformed rows and groups', () => {
  pin('proofIssues', proofAnswers(ruleIo, bpfIo, dashboardIo));
});

test('the view and chart restores answer the same over a scripted store and SDK', async () => {
  pin('restoreViewsCharts', await restoreViewsChartsAnswers({ ...viewIo, ...chartIo }, store.run));
});

test('the dashboard, rule and process flow restores answer the same over a scripted store and SDK', async () => {
  pin('restoreDashboardRuleBpf', await restoreDashboardRuleBpfAnswers({ ...dashboardIo, ...ruleIo, ...bpfIo }, store.run));
});

test('the view and chart restores read both layers of a row and answer the same over missing, unpublished, failing and XML-variant layers', async () => {
  pin('layers', await layerAnswers({ ...viewIo, ...chartIo }, store.run));
});

test('the persona prover makes the same reads, in the same order, and answers the same proofs and refusals', async () => {
  pin('personaProver', await personaProverAnswers(personaRestore));
});

test('the form restore reads its own store file, never the export, and the store file refusals answer the same', async () => {
  const managedBindings = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
  const { environmentFingerprint } = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
  const env = 'https://contoso.crm.dynamics.com';
  const name = managedBindings.storeFileName(environmentFingerprint(env), 'contoso_app', 'contoso_sol');
  const dir = path.join(tmpRoot, 'ws', '.maker-workspace');
  fs.mkdirSync(dir, { recursive: true });
  const args = (file, more = {}) => ({ file, environment: env, appUniqueName: 'contoso_app', solutionUniqueName: 'contoso_sol', ...more });
  const out = {
    notString: outcome(() => formIo.readManagedFormFile(args(''))),
    notStoreEnv: outcome(() => formIo.readManagedFormFile(args('x.json', { environment: 'not a url' }))),
    noApp: outcome(() => formIo.readManagedFormFile(args('x.json', { appUniqueName: '' }))),
    wrongName: outcome(() => formIo.readManagedFormFile(args(path.join(dir, 'other.json')))),
    absent: outcome(() => formIo.readManagedFormFile(args(path.join(dir, name)))),
    absentUpper: outcome(() => formIo.readManagedFormFile(args(path.join(dir, name.toUpperCase())))),
  };
  for (const [label, bytes] of [['garbage', 'not json'], ['crlf', '{\r\n  "a": 1\r\n}\r\n'], ['bom', '\uFEFF{}'], ['empty', '']]) {
    fs.writeFileSync(path.join(dir, name), bytes);
    out[label] = outcome(() => formIo.readManagedFormFile(args(path.join(dir, name)), 'dashboard'));
    out[`${label}Verify`] = outcome(() => formIo.readVerifyManifest({ workspaceDir: path.dirname(dir), environment: env, appUniqueName: 'contoso_app', solutionUniqueName: 'contoso_sol' }));
  }
  fs.rmSync(path.join(dir, name));
  out.verifyAbsent = outcome(() => formIo.readVerifyManifest({ workspaceDir: path.dirname(dir), environment: env, appUniqueName: 'contoso_app', solutionUniqueName: 'contoso_sol' }));
  out.verifyNotStoreEnv = outcome(() => formIo.readVerifyManifest({ environment: 'x' }));
  out.verifyNoArgs = outcome(() => formIo.readVerifyManifest());
  // The export replaced: restoreManagedForms still reads the store file itself (absent here, so it throws its own refusal).
  formIo.readManagedFormFile = () => { throw new Error('the export was called'); };
  try {
    out.formRestoreAbsent = await settled(() => formIo.restoreManagedForms({ sdk: scriptedSdk(), spec: {}, ...args(path.join(dir, name)), validate: validators.ok }));
    out.formRestoreBadArgs = await settled(() => formIo.restoreManagedForms({ sdk: scriptedSdk(), spec: {}, ...args(undefined), validate: validators.ok }));
  } finally {
    formIo.readManagedFormFile = realReader;
  }
  out.readLiveForm = await settled(async () => [await formIo.readLiveForm(scriptedSdk({ arts: { f: { tabs: [] } } }), 'f'), await formIo.readLiveForm(scriptedSdk({ arts: { f: { tabs: {} } } }), 'f')]);
  pin('storeFile', out);
});

// The fragments file: every file call settleFragments makes, in order, as [call, path relative to the folder, …].
function recordFsCalls(t, dir) {
  const calls = [];
  // The writer resolves the folder first, so its file calls name the real path: on a runner whose temp folder is reached through
  // a link (macOS: /var -> /private/var) or a short name (Windows: RUNNER~1), that is not the path the test made. Either is the folder.
  const bases = [dir, fs.realpathSync.native(dir)];
  const within = (p) => bases.map((base) => path.relative(base, p)).find((r) => !r.startsWith('..') && !path.isAbsolute(r));
  const rel = (p) => (typeof p === 'string' ? (within(p) ?? path.relative(dir, p)).replace(/\\/g, '/') : typeof p);
  for (const method of ['lstatSync', 'openSync', 'fstatSync', 'writeFileSync', 'fsyncSync', 'closeSync', 'mkdirSync', 'statSync', 'realpathSync']) {
    const real = fs[method];
    t.mock.method(fs, method, function recorded(...args) {
      calls.push([method, rel(args[0]), ...(method === 'writeFileSync' ? [String(args[1])] : args.slice(1).map((a) => (a && typeof a === 'object' ? normalize(a) : a)))]);
      return real.apply(this, args);
    });
  }
  return calls;
}

test('the fragments file: its names, bytes, file calls and refusals answer the same', (t) => {
  const items = [{ family: 'form', key: 'k', reason: 'r', needs: [{ webResource: 'x_/a.js' }], paste: { forms: [{ name: 'F' }] } }];
  const fixed = { now: () => new Date('2026-11-03T17:14:12.667Z'), suffix: () => '3fa9c2' };
  const out = {};
  const run = (label, outDir, options, { calls = false } = {}) => {
    const recorded = calls ? recordFsCalls(t, outDir) : null;
    out[label] = outcome(() => fragments.settleFragments(outDir, options));
    if (recorded) {
      out[`${label}Calls`] = recorded.slice();
      t.mock.restoreAll();
    }
    const ws = path.join(outDir, '.maker-workspace');
    out[`${label}Files`] = fs.existsSync(ws) && fs.statSync(ws).isDirectory() ? fs.readdirSync(ws).sort().map((n) => [n, fs.readFileSync(path.join(ws, n), 'utf8')]) : null;
  };
  const a = path.join(tmpRoot, 'frag-a');
  fs.mkdirSync(a);
  run('none', a, { app: 'x', items: [] });
  run('noOptions', a, undefined);
  run('first', a, { app: 'contoso_app', items, ...fixed }, { calls: true });
  let n = 0;
  run('second', a, { app: 'contoso_app', items, now: fixed.now, suffix: () => ['3fa9c2', 'abcdef'][Math.min(n++, 1)] });
  run('allTaken', a, { app: 'contoso_app', items, ...fixed });
  const b = path.join(tmpRoot, 'frag-b');
  fs.mkdirSync(b);
  fs.writeFileSync(path.join(b, '.maker-workspace'), 'a file');
  run('workspaceIsFile', b, { app: 'x', items, ...fixed });
  // The default clock and suffix: the Date the process gives and three random bytes, read once per name tried.
  const c = path.join(tmpRoot, 'frag-c');
  fs.mkdirSync(c);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-02-01T08:09:10.123Z') });
  const random = [];
  t.mock.method(crypto, 'randomBytes', (size) => { random.push(size); return Buffer.from([0x0a, 0xbc, 0xde]); });
  try {
    out.defaults = outcome(() => fragments.settleFragments(c, { app: 'contoso_app', items }));
  } finally {
    t.mock.restoreAll();
    t.mock.timers.reset();
  }
  out.defaultsRandom = random;
  out.defaultsFiles = fs.readdirSync(path.join(c, '.maker-workspace')).sort();
  // A write that fails after the create: a partial file, reported with its name.
  const d = path.join(tmpRoot, 'frag-d');
  fs.mkdirSync(d);
  t.mock.method(fs, 'writeFileSync', () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); });
  try {
    out.partial = outcome(() => fragments.settleFragments(d, { app: 'x', items, ...fixed }));
  } finally {
    t.mock.restoreAll();
  }
  // A name that holds another file by the time it is checked: nothing is written to it.
  const e = path.join(tmpRoot, 'frag-e');
  fs.mkdirSync(e);
  const realLstat = fs.lstatSync;
  t.mock.method(fs, 'lstatSync', (p, o) => (o && o.bigint ? { isFile: () => false, ino: 0n } : realLstat(p, o)));
  try {
    out.moved = outcome(() => fragments.settleFragments(e, { app: 'x', items, ...fixed }));
  } finally {
    t.mock.restoreAll();
  }
  // An open that fails for another reason than a taken name.
  const f = path.join(tmpRoot, 'frag-f');
  fs.mkdirSync(f);
  t.mock.method(fs, 'openSync', () => { throw Object.assign(new Error('access denied'), { code: 'EACCES' }); });
  try {
    out.openFails = outcome(() => fragments.settleFragments(f, { app: 'x', items, ...fixed }));
  } finally {
    t.mock.restoreAll();
  }
  pin('settleFragments', out);
});
