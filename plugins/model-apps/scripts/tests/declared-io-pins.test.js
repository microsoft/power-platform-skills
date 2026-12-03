'use strict'; // @test area=download layer=unit kind=pin
// The declared read and write-back modules (lib/declared-{form,view,chart,dashboard,rule,bpf}-io.js, lib/persona-restore.js,
// lib/managed-fragments.js, lib/managed-restore-report.js), pinned at their old paths against answers recorded from the code
// before it moved into the engine (fixtures/declared-io-pins.json): what each old path exports and the shape of each export, the
// pure answers over malformed inputs, every restore over a scripted SDK (its calls, its answer and the spec it leaves), the store
// file's refusals, and the fragments file (its name, its bytes, the order of its file calls, the default clock and random suffix).
//
// The families take the store reader off lib/declared-form-io.js when they load, as they always did, so a reader replaced on that
// module BEFORE they load is the one they call (and is called bare); restoreManagedForms calls its own and never the export.
//
// DECLARED_IO_PINS_RECORD=1 rewrites the fixture; only ever from the code the pins are meant to hold.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const FIXTURE = path.join(__dirname, 'fixtures', 'declared-io-pins.json');
const RECORD = process.env.DECLARED_IO_PINS_RECORD === '1';
const LIB = path.join(__dirname, '..', 'lib');
const OLD_PATHS = ['declared-form-io', 'declared-view-io', 'declared-chart-io', 'declared-dashboard-io', 'declared-rule-io', 'declared-bpf-io', 'persona-restore', 'managed-fragments', 'managed-restore-report'];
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

const formIo = require('../lib/declared-form-io.js');
const shapes = { 'declared-form-io': shapeOf(formIo) };

// The store reader the families capture when they load: a stand-in answering crafted groups, recording how it was called.
const readerCalls = [];
let storeAnswer = () => ({ groups: new Map(), pending: [], invalid: [] });
const realReader = formIo.readManagedFormFile;
formIo.readManagedFormFile = function fakeReader(...args) {
  readerCalls.push({ args, bare: this === undefined });
  return storeAnswer(args[1]);
};
const viewIo = require('../lib/declared-view-io.js');
const chartIo = require('../lib/declared-chart-io.js');
const dashboardIo = require('../lib/declared-dashboard-io.js');
const ruleIo = require('../lib/declared-rule-io.js');
const bpfIo = require('../lib/declared-bpf-io.js');
const fragments = require('../lib/managed-fragments.js');
const personaRestore = require('../../engine/features/app/persona-restore.js');
formIo.readManagedFormFile = realReader;
for (const name of OLD_PATHS) shapes[name] = shapes[name] || shapeOf(require(path.join(LIB, `${name}.js`)));

test('the old paths export the same names, kinds, lengths and property shapes', () => {
  pin('shapes', shapes);
});

const bag = (entityKids, fetchAttrs = []) => ({ a: fetchAttrs, c: [{ i: 0, node: { n: 'entity', a: [['name', 'account']], c: entityKids } }] });
const baseView = () => ({
  id: '11111111-1111-1111-1111-111111111111',
  entityLogicalName: 'account',
  name: 'Active accounts',
  queryType: 0,
  columns: [{ name: 'name', width: 300, order: 0 }, { name: 'accountnumber', width: 100, order: 1 }],
  fetchBag: bag([{ n: 'attribute', a: [['name', 'name']] }, { n: 'attribute', a: [['name', 'accountnumber']] }]),
  filters: { type: 'and', conditions: [], groups: [] },
  sort: [],
});
const VIEW_VARIANTS = {
  plain: (v) => v,
  noName: (v) => ({ ...v, name: '  ' }),
  notPublic: (v) => ({ ...v, queryType: 1 }),
  nonAscii: (v) => ({ ...v, name: 'Comptes actifs — été 東京', description: 'Ligne 1\r\nLigne 2 <&> "q"' }),
  extraColumnKey: (v) => ({ ...v, columns: [{ ...v.columns[0], extra: 1 }] }),
  undefinedExtraKey: (v) => ({ ...v, columns: [{ ...v.columns[0], extra: undefined }, v.columns[1]] }),
  noColumns: (v) => ({ ...v, columns: [] }),
  reorderedColumns: (v) => ({ ...v, columns: [{ name: 'B', width: 10, order: 2 }, { name: 'A', width: 20, order: 1 }] }),
  aggregate: (v) => ({ ...v, fetchBag: bag(v.fetchBag.c[0].node.c, [['aggregate', 'TRUE']]) }),
  top: (v) => ({ ...v, fetchBag: bag(v.fetchBag.c[0].node.c, [['top', '5']]) }),
  noBag: (v) => ({ ...v, fetchBag: undefined }),
  unknownNode: (v) => ({ ...v, fetchBag: bag([{ n: 'cdata', a: [] }]) }),
  quickFind: (v) => ({ ...v, fetchBag: bag([{ n: 'filter', a: [['isquickfindfields', '1']], c: [] }]) }),
  conditions: (v) => ({
    ...v,
    fetchBag: bag([{ n: 'filter', a: [['type', 'and']], c: [{ n: 'condition', a: [['attribute', 'statecode']] }, { n: 'condition', a: [['attribute', 'name']] }, { n: 'filter', a: [['type', 'or']], c: [{ n: 'condition', a: [] }, { n: 'condition', a: [] }] }] }]),
    filters: { type: 'and', conditions: [{ attribute: 'StateCode', operator: 'eq', value: '0' }, { attribute: 'name', operator: 'like', value: '%é&amp;%' }], groups: [{ type: 'or', conditions: [{ attribute: 'industrycode', operator: 'eq', value: '1' }, { attribute: 'IndustryCode', operator: 'eq', value: '007' }] }] },
  }),
  orFilter: (v) => ({ ...v, filters: { type: 'or', conditions: [] } }),
  singleIn: (v) => ({ ...v, filters: { type: 'and', conditions: [{ attribute: 'x', operator: 'in', value: '1' }] } }),
  mixedGroup: (v) => ({ ...v, filters: { type: 'and', conditions: [], groups: [{ type: 'or', conditions: [{ attribute: 'a', operator: 'eq', value: '1' }, { attribute: 'b', operator: 'eq', value: '2' }] }] } }),
  sortExtra: (v) => ({ ...v, sort: [{ attribute: 'name', descending: true, other: 1 }] }),
  sortOk: (v) => ({ ...v, fetchBag: bag([...v.fetchBag.c[0].node.c, { n: 'order', a: [['attribute', 'name']] }]), sort: [{ attribute: 'Name', descending: true }] }),
  joinMismatch: (v) => ({ ...v, linkEntities: [{ name: 'contact', from: 'contactid', to: 'primarycontactid', alias: 'c' }] }),
  notObject: () => 'view',
};

test('viewDeclarationFromLive answers the same over plain and malformed views', () => {
  const out = {};
  for (const [name, make] of Object.entries(VIEW_VARIANTS)) out[name] = outcome(() => viewIo.viewDeclarationFromLive(make(baseView()), { key: name === 'plain' ? 'account/other' : undefined }));
  pin('viewDeclarationFromLive', out);
});

test('chartDeclarationFromLive answers the same over plain and malformed charts', () => {
  const chart = { entityLogicalName: 'account', name: 'By industry', dataDescription: '<datadefinition/>', presentationDescription: '<Chart/>' };
  const out = {};
  for (const [name, c] of Object.entries({ plain: chart, noName: { ...chart, name: ' ' }, notObject: null, noTable: { name: 'x' }, nonAscii: { ...chart, name: 'Été', description: 'a\r\nb' } })) {
    out[name] = outcome(() => chartIo.chartDeclarationFromLive(c));
  }
  pin('chartDeclarationFromLive', out);
});

test('the fragments text, stubs and constants answer the same', () => {
  const items = [
    { family: 'form', key: 'b', reason: 'r\r\n', needs: [{ webResource: 'x_/a.js' }], paste: { forms: [{ name: 'Été <&>' }] } },
    { family: 'bpf', key: 'z', reason: 'y', needs: [{ persona: 'P' }], paste: { businessProcessFlows: [{}] } },
    { family: 'form', key: 'a', reason: 'x', needs: [], paste: { forms: [] } },
  ];
  pin('fragmentsText', {
    kind: fragments.FRAGMENTS_KIND,
    format: fragments.FRAGMENTS_FORMAT,
    text: fragments.fragmentsText('contoso_app', items),
    noApp: fragments.fragmentsText(undefined, []),
    stubs: [fragments.stubWebResource('x_/a.js'), fragments.stubPersona('P'), fragments.stubPersona('Q', 'Contact'), fragments.stubPersona('R', '')],
    job: personaRestore.JOB_NAME,
  });
});

test('committedUnits and the declared-by-key maps answer the same', () => {
  const units = [
    { family: 'form', key: 'f1', group: { family: 'form', root: { id: '1' } } },
    { family: 'form', key: 'f2', attempt: { root: { id: '2' } } },
    { family: 'form', key: 'f3', invalid: { toString: () => 'bad envelope' } },
    { family: 'form', key: 'f4', group: { family: 'view' } },
    { family: 'view', key: 'v1', group: { family: 'view' } },
  ];
  pin('committedUnits', {
    none: outcome(() => formIo.committedUnits(null, 'form')),
    form: outcome(() => formIo.committedUnits({ units: () => units }, 'form')),
    view: outcome(() => formIo.committedUnits({ units: () => units }, 'view')),
    rules: outcome(() => ruleIo.declaredRulesByKey([{ entity: 'Account', name: 'R', reconcile: 'declared' }, { entity: 'account', name: 'S' }, null, { key: 'k', entity: 'a', name: 'T', reconcile: 'declared' }])),
    rulesNotArray: outcome(() => ruleIo.declaredRulesByKey('x')),
    bpfs: outcome(() => bpfIo.declaredBpfsByKey([{ entity: 'Account', name: 'F', reconcile: 'declared' }, { entity: 'account', name: 'G' }])),
  });
});

test('the proof checks answer the same over malformed rows and groups', () => {
  const group = { proof: { savedSha256: 'x', semanticSha256: 'y', preservationSha256: 'z' }, declaration: { rule: { entity: 'account', name: 'R' } }, consumerState: {} };
  pin('proofIssues', {
    rule: outcome(() => ruleIo.ruleProofIssues(group, { name: 'R' })),
    ruleEmpty: outcome(() => ruleIo.ruleProofIssues(undefined, {})),
    verifyRule: outcome(() => ruleIo.verifyDeclaredRule({ rule: { entity: 'Account', name: 'R2' }, group, art: {} })),
    bpf: outcome(() => bpfIo.bpfProofIssues(group, { name: 'F' })),
    verifyBpf: outcome(() => bpfIo.verifyDeclaredBpf({ flow: { entity: 'account', name: 'F' }, group: { ...group, declaration: { flow: { entity: 'account', name: 'F' } } }, art: {} })),
    dashboard: outcome(() => dashboardIo.dashboardProofIssues(group, { name: 'D' }, 1033)),
    dashboardNotObject: outcome(() => dashboardIo.dashboardProofIssues(group, null, 1036)),
    verifyDashboard: outcome(() => dashboardIo.verifyDeclaredDashboard({ dashboard: { name: 'D' }, group, art: {}, languageCode: 1033 })),
  });
});

// An SDK that answers what a scenario scripts and records every call, in order. Anything it is not scripted for rejects.
function scriptedSdk({ arts = {}, fail = {}, languageCode = 1033 } = {}) {
  const calls = [];
  const refuse = (what) => Promise.reject(Object.assign(new Error(`not scripted: ${what}`), { statusCode: 500 }));
  const dataverse = new Proxy({}, { get: (_t, prop) => (typeof prop === 'symbol' ? undefined : (...args) => { calls.push(['dataverse', prop, ...args]); return refuse(`dataverse.${prop}`); }) });
  return {
    calls,
    languageCode,
    dataverse,
    async fetchArtifact(kind, id, options) {
      calls.push(['fetchArtifact', kind, id, options]);
      if (fail[id]) throw fail[id];
    },
    async getArtifact(kind, id) {
      calls.push(['getArtifact', kind, id]);
      return Object.prototype.hasOwnProperty.call(arts, id) ? arts[id] : null;
    },
    async queryRecords(table, query) {
      calls.push(['queryRecords', table, query]);
      return refuse(`queryRecords ${table}`);
    },
  };
}
const ID = (n) => `0000000${n}-0000-0000-0000-000000000000`;
const groupsOf = (entries) => new Map(entries);
const notFound = Object.assign(new Error('Not found'), { statusCode: 404 });
const boom = Object.assign(new Error('Connection reset — été'), { status: 503 });
const validators = {
  ok: () => ({ ok: true }),
  base: (spec) => ({ ok: !spec.__added }),
  never: () => ({ ok: false, errors: ['first', { message: 'second' }, { other: 'third' }, 'fourth'] }),
  silent: () => null,
};

async function restoreRun(restore, { family, groups, pending = [], invalid = [], sdk, spec = {}, validate = validators.ok, withFragments = false }) {
  readerCalls.length = 0;
  storeAnswer = (asked) => ({ groups, pending, invalid, asked });
  const notes = withFragments ? [] : undefined;
  const args = { sdk, spec, file: path.join('out', '.maker-workspace', 'store.json'), environment: 'https://contoso.crm.dynamics.com', appUniqueName: 'contoso_app', solutionUniqueName: 'contoso_sol', validate, ...(withFragments ? { fragments: notes } : {}), publisher: { prefix: 'contoso', resolved: true } };
  const answer = await settled(() => restore(args));
  return { family, answer, spec: normalize(spec), sdk: normalize(sdk.calls), reader: normalize(readerCalls), fragments: normalize(notes) };
}

const pendingUnits = [{ key: 'p/1', code: 'managed-pending' }];
const invalidUnits = [{ key: 'i/1', reason: 'bad envelope' }];

test('the view and chart restores answer the same over a scripted store and SDK', async () => {
  const viewGroup = (n, extra = {}) => ({ family: 'view', root: { id: ID(n) }, records: [{ kind: 'view', id: ID(n), origin: 'created', intentSha256: 'abc' }], publication: { state: 'confirmed', scope: { table: 'account' } }, ...extra });
  const groups = groupsOf([
    ['account/a', viewGroup(1)],
    ['account/b', viewGroup(2, { records: [] })],
    ['account/c', viewGroup(3, { records: [{ kind: 'view', id: `{${ID(3).toUpperCase()}}`, origin: 'adopted' }] })],
    ['account/d', viewGroup(4, { publication: { state: 'pending' } })],
    ['account/e', viewGroup(5)],
    ['account/f', viewGroup(6)],
    ['account/g', viewGroup(7)],
    ['account/h', viewGroup(8)],
  ]);
  const sdk = scriptedSdk({ arts: { [ID(1)]: { ...baseView(), id: ID(1) }, [ID(6)]: 'not an object', [ID(7)]: { ...baseView(), id: ID(7), entityLogicalName: 'contact' } }, fail: { [ID(5)]: notFound, [ID(8)]: boom } });
  const chartGroup = (n, extra = {}) => ({ ...viewGroup(n, extra), family: 'chart', records: [{ kind: 'chart', id: ID(n), origin: 'created' }], ...extra });
  const charts = groupsOf([['account/x', chartGroup(1)], ['account/y', chartGroup(2, { publication: { state: 'not-needed', scope: { table: 'account' } } })], ['account/z', chartGroup(3, { records: [] })]]);
  pin('restoreViewsCharts', {
    views: await restoreRun(viewIo.restoreManagedViews, { family: 'view', groups, pending: pendingUnits, invalid: invalidUnits, sdk, spec: { views: [{ entity: 'account', name: 'kept' }] } }),
    viewsEmpty: await restoreRun(viewIo.restoreManagedViews, { family: 'view', groups: new Map(), sdk: scriptedSdk() }),
    charts: await restoreRun(chartIo.restoreManagedCharts, { family: 'chart', groups: charts, pending: pendingUnits, invalid: invalidUnits, sdk: scriptedSdk({ arts: { [ID(1)]: { id: ID(1), entityLogicalName: 'account', name: 'C' } }, fail: { [ID(2)]: boom } }) }),
  });
});

test('the dashboard, rule and process flow restores answer the same over a scripted store and SDK', async () => {
  const group = (family, n, extra = {}) => ({ family, root: { id: `{${ID(n).toUpperCase()}}` }, proof: { savedSha256: 'x', semanticSha256: 'y' }, ...extra });
  const declared = (entity, name, more = {}) => ({ originalDeclaration: { entity, name, reconcile: 'declared', ...more }, consumerState: { declaration: { flow: { entity, name } }, managed: [], seeds: [] } });
  const families = {};
  for (const [family, restore, kind, extra] of [['dashboard', dashboardIo.restoreManagedDashboards, 'dashboard', { originalDeclaration: { name: 'D', reconcile: 'declared', tiles: [] } }], ['rule', ruleIo.restoreManagedRules, 'businessRule', declared('account', 'R')], ['bpf', bpfIo.restoreManagedBpfs, 'bpf', declared('account', 'F', { securityRoles: { personas: ['Sales', 'sales '] } })]]) {
    const groups = groupsOf([
      [`${family}/a`, group(family, 1, extra)],
      [`${family}/b`, group(family, 2)],
      [`${family}/c`, group(family, 3, extra)],
      [`${family}/d`, group(family, 4, extra)],
      [`${family}/e`, group(family, 5, { ...extra, consumerState: {} })],
    ]);
    const sdk = scriptedSdk({ arts: { [ID(1)]: { id: ID(1), name: 'Été', entity: 'account' }, [ID(5)]: { id: ID(5) } }, fail: { [ID(3)]: boom, [ID(4)]: notFound }, languageCode: 1036 });
    families[family] = {
      run: await restoreRun(restore, { family, groups, pending: pendingUnits, invalid: invalidUnits, sdk, spec: { dashboards: [{ dashboardId: ID(1), name: 'plain' }] }, withFragments: family === 'bpf' }),
      baseInvalid: await restoreRun(restore, { family, groups, sdk: scriptedSdk(), validate: validators.never }),
      silent: await restoreRun(restore, { family, groups, sdk: scriptedSdk(), validate: validators.silent }),
      empty: await restoreRun(restore, { family, groups: new Map(), pending: pendingUnits, sdk: scriptedSdk(), spec: { dashboards: 'x' } }),
    };
    void kind;
  }
  pin('restoreDashboardRuleBpf', families);
});

test('the form restore reads its own store file, never the export, and the store file refusals answer the same', async () => {
  const managedBindings = require('../lib/managed-bindings.js');
  const { environmentFingerprint } = require('../lib/page-ownership-records.js');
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
  readerCalls.length = 0;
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
  const rel = (p) => (typeof p === 'string' ? path.relative(dir, p).replace(/\\/g, '/') : typeof p);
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
