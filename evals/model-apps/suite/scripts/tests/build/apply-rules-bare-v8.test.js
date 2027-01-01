'use strict'; // @test area=build layer=unit kind=behaviour
// The build's rules the engine now holds (engine/build/apply-authorize.js, apply-discovery.js, apply-rules.js) in a bare V8 context
// (engine/tests/helpers/bare-vm.js: no Node built-in, no require outside engine/) answer what the same modules loaded by Node answer:
//   - the `--authorize` grammar with its refusals, over every argument list the plugin's own tests hand it (fixtures/apply-pins/
//     rule-cases.json), over the build command's own key functions — and the same answers the build entry's export gives;
//   - the preflight's collision and op-diff decisions over memory ports (a provision that answers each read from a table, and memory
//     form and table lookups), with the reads each made, in order;
//   - the outcome classifier over each outcome.
// Each rule takes its host's members before its first effect (a missing one is PORT_MISSING), and a Node global planted in any of the
// three modules fails the proof. Results cross realms, so they are compared as JSON text.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBare } = require('../../../engine/tests/helpers/bare-vm.js');
const entry = require('../../../../../../plugins/model-apps/scripts/build-model-app.js');
const { commandStateAuthorizationKeys } = require('../../../../../../plugins/model-apps/scripts/host/command-state-contract.js');
const { configurationAuthorizationKeys } = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
const { isDeclaredForm, formLayoutKey } = require('../../../../../../plugins/model-apps/scripts/host/form-layout-reconcile.js');
const { isDeclaredDashboard, dashboardKey } = require('../../../../../../plugins/model-apps/scripts/host/dashboard-reconcile.js');
const { isDeclaredWebResource } = require('../../../../../../plugins/model-apps/engine/features/web-resources/web-resource-reconcile.js');
const { publicationRiskApproval } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const CASES = require('../fixtures/apply-pins/rule-cases.json');

const MODULES = Object.freeze({ authorize: 'build/apply-authorize.js', discovery: 'build/apply-discovery.js', rules: 'build/apply-rules.js' });
const asData = (abs, source) => (abs.endsWith('.json') ? `module.exports = ${source};` : source);
const bare = () => loadBare(MODULES, { transform: asData }).exports;
const onNode = Object.fromEntries(Object.entries(MODULES).map(([k, rel]) => [k, require(`../../../../../../plugins/model-apps/engine/${rel}`)]));

// A Set, a Map or an Error made in the other realm is not an instance of this realm's, so each is told by its tag.
const tag = (x) => Object.prototype.toString.call(x);
const text = (value) => JSON.stringify(value === undefined ? null : value, (k, x) => (tag(x) === '[object Set]' ? { $set: [...x] } : tag(x) === '[object Map]' ? { $map: [...x] } : tag(x) === '[object Error]' ? { error: x.message, code: x.code } : x));
const settle = async (fn) => { try { return text({ value: await fn() }); } catch (err) { return text({ throws: err && err.message, code: err && err.code }); } };

const AUTHORIZE_HOST = Object.freeze({
  commandStateAuthorizationKeys, configurationAuthorizationKeys, isDeclaredForm, formLayoutKey, isDeclaredDashboard, dashboardKey,
  isDeclaredWebResource, publicationRiskApproval,
});

test('the --authorize grammar answers in a bare V8 context what it answers on Node and in the build command, refusals included', async () => {
  const there = bare().authorize.createAuthorizationKeys(AUTHORIZE_HOST);
  const here = onNode.authorize.createAuthorizationKeys(AUTHORIZE_HOST);
  const rows = CASES.filter((c) => c[0] === 'authorizationKeys');
  assert.ok(rows.length > 100);
  let refusals = 0;
  for (const [, argv, spec] of rows) {
    const want = await settle(() => entry.authorizationKeys(argv, spec));
    if (/"(throws|error)":/.test(want)) refusals += 1;
    assert.equal(await settle(() => here(argv, spec)), want, JSON.stringify(argv));
    assert.equal(await settle(() => there(argv, spec)), want, JSON.stringify(argv));
  }
  assert.ok(refusals > 10, 'the cases include the grammar\'s refusals');
});

// Memory ports for the preflight: the provision answers each read from `answers` and logs it; the form and table lookups are tables.
function memoryHost(log) {
  return {
    appUniqueName: (spec) => `new_${String(spec.app && spec.app.name).toLowerCase()}`,
    compileFormIntent: (spec, f) => ({ entityLogicalName: String(f.entity).toLowerCase(), __explicitLayout: f.layout === 'explicit', __prune: f.prune }),
    resolveExistingFormId: async (provision, def, { tableNotInCache }) => {
      log.push(['resolveExistingFormId', def.entityLogicalName]);
      const rows = await provision.queryRecords('systemform', { filter: def.entityLogicalName });
      if (rows === 'lag') return (await tableNotInCache()) ? null : Promise.reject(Object.assign(new Error('not in the metadata cache'), { code: 'LAG' }));
      return rows[0] ? rows[0].formid : null;
    },
    isDeclaredForm: (f) => f.reconcile === 'declared',
    findExistingTable: async (provision, name, { hasLocalizedLabels }) => { log.push(['findExistingTable', name, hasLocalizedLabels]); return provision.table || null; },
    entityHasLocalizedLabels: (e) => typeof e.displayName === 'object',
  };
}
function provisionOf(answers, log) {
  const as = (name) => async (...args) => { log.push([name, ...JSON.parse(text(args))]); const a = answers[name]; return typeof a === 'function' ? a(...args) : a; };
  return { queryRecords: as('queryRecords'), findArtifact: as('findArtifact'), fetchArtifact: as('fetchArtifact'), getArtifact: as('getArtifact'), table: answers.table };
}
const rowsFor = (rows) => (set) => (rows[set] === undefined ? [] : rows[set]);
const sol = { uniqueName: "o'neil", publisherPrefix: 'new' };
const ticket = { schemaName: 'new_ticket', displayName: 'Ticket' };
const form = { entity: 'new_ticket', name: 'Ticket', layout: 'explicit' };
const shell = { areas: [{ title: 'Main', groups: [{ title: 'G', subAreas: [{ entity: 'new_ticket' }] }] }] };
const DISCOVERIES = [
  ['nothing deployed', { solution: sol, app: { name: 'Desk' } }, { queryRecords: rowsFor({}) }],
  ['solution and app found', { solution: sol, app: { name: "O'Desk" } }, { queryRecords: rowsFor({ solution: [{ solutionid: 's1' }], appmodule: [{ appmoduleid: 'a1' }] }) }],
  ['navigation over a deployed app', { solution: sol, app: { name: 'Desk' }, appShell: shell },
    { queryRecords: rowsFor({ appmodule: [{ appmoduleid: 'a1' }] }), findArtifact: 'a1', getArtifact: { siteMap: { areas: [{ title: 'Old', groups: [{ title: 'G', subAreas: [{ entity: 'contact' }] }] }] } } }],
  ['appShell without areas', { solution: sol, app: { name: 'Desk' }, appShell: {} }, { queryRecords: rowsFor({ appmodule: [{ appmoduleid: 'a1' }] }), findArtifact: 'a1' }],
  ['explicit form deployed', { solution: sol, app: { name: 'Desk' }, entities: [ticket], forms: [form] }, { queryRecords: rowsFor({ systemform: [{ formid: 'f1' }] }), getArtifact: { tabs: [] } }],
  ['explicit form, prune off', { solution: sol, app: { name: 'Desk' }, entities: [ticket], forms: [{ ...form, prune: false }] }, { queryRecords: rowsFor({ systemform: [{ formid: 'f1' }] }) }],
  ['declared form', { solution: sol, app: { name: 'Desk' }, entities: [ticket], forms: [{ ...form, reconcile: 'declared' }] }, { queryRecords: rowsFor({ systemform: [{ formid: 'f1' }] }) }],
  ['localized table, lookup lags, table absent', { solution: sol, app: { name: 'Desk' }, entities: [{ ...ticket, displayName: { 1033: 'Ticket' } }], forms: [form] }, { queryRecords: rowsFor({ systemform: 'lag' }) }],
  ['table present, lookup lags', { solution: sol, app: { name: 'Desk' }, entities: [ticket], forms: [form] }, { queryRecords: rowsFor({ systemform: 'lag' }), table: { LogicalName: 'new_ticket' } }],
  ['a read fails', { solution: sol, app: { name: 'Desk' } }, { queryRecords: (set) => { if (set === 'appmodule') throw Object.assign(new Error('503'), { statusCode: 503 }); return []; } }],
];

test('the collision and op-diff decisions answer in a bare V8 context what they answer on Node, with the same reads in order', async () => {
  const there = bare().discovery;
  for (const [label, spec, answers] of DISCOVERIES) {
    const answer = async (mod, read) => {
      const log = [];
      const made = mod.createOpDiffDiscovery(memoryHost(log));
      const out = await settle(() => made[read](spec, provisionOf(answers, log)));
      return `${out} ${text(log)}`;
    };
    for (const read of ['checkCollisions', 'discoverOpDiffState']) {
      assert.equal(await answer(there, read), await answer(onNode.discovery, read), `${label}: ${read}`);
    }
  }
});

test('the outcome classifier answers in a bare V8 context what it answers on Node', () => {
  const there = bare().rules.outcomeRules.completionFor;
  const run = (over) => ({ tally: { snapshot: () => ({}) }, changedOnly: false, staged: false, opts: {}, ...over });
  const err = (code, extra) => Object.assign(new Error('x'), code ? { code } : {}, extra);
  const outcomes = [
    [run({ opts: { publish: true } }), { ok: true, payload: { ok: true, verify: { ok: true } } }],
    [run({ changedOnly: true }), { ok: true, payload: { ok: true } }],
    [run({ staged: true }), { ok: false, error: err('build-locked') }],
    [run({}), { ok: false, error: err('pages-locked') }],
    [run({}), { ok: false, error: err('build-lease-invalid') }],
    [run({}), { ok: false, error: err('workspace-busy') }],
    [run({}), { ok: false, error: err(null, { phase: 'forms' }) }],
    [run({}), { ok: false, error: new Error('x') }],
    [run({}), { ok: false, payload: { ok: true, verify: { ok: false } } }],
    [run({}), { ok: false, payload: { ok: false, error: 'no identity' } }],
    [run({ tally: { snapshot: () => ({ data: { ok: 1, error: 1 } }) } }), { ok: false, payload: { ok: false, errors: ['x'] } }],
    [run({}), { ok: false }],
  ];
  const answers = outcomes.map(([r, result]) => text(onNode.rules.outcomeRules.completionFor(r, result)));
  assert.equal(new Set(answers).size > 6, true, 'the outcomes are told apart');
  assert.deepEqual(outcomes.map(([r, result]) => text(there(r, result))), answers);
  assert.deepEqual(outcomes.map(([r, result]) => text(entry.completionFor(r, result))), answers);
});

test('each rule takes its host members before its first effect: a missing one is PORT_MISSING, nothing read', async () => {
  const there = bare();
  const log = [];
  const provision = provisionOf({ queryRecords: rowsFor({}) }, log);
  const { appUniqueName, ...noName } = memoryHost(log);
  await assert.rejects(() => there.discovery.createOpDiffDiscovery(noName).checkCollisions({ app: { name: 'Desk' } }, provision), (e) => e.code === 'PORT_MISSING');
  assert.deepEqual(log, []);
  // The op-diff discovery takes all six members it calls at its start, so two missing ones are named together.
  const { compileFormIntent: _c, ...noNameNorForm } = noName;
  await assert.rejects(() => there.discovery.createOpDiffDiscovery(noNameNorForm).discoverOpDiffState({ app: { name: 'Desk' } }, provision), (e) => e.code === 'PORT_MISSING' && [...e.ports].sort().join() === 'appUniqueName,compileFormIntent');
  assert.deepEqual(log, []);
  const { dashboardKey: _d, ...noDashboard } = AUTHORIZE_HOST;
  assert.throws(() => there.authorize.createAuthorizationKeys(noDashboard)(['--authorize', 'x'], {}), (e) => e.code === 'PORT_MISSING');
});

test('a Node global planted in any of the three rule modules fails the bare proof', () => {
  for (const rel of Object.values(MODULES)) {
    const plant = (abs, source) => (abs.split(/[\\/]/).join('/').endsWith(`/engine/${rel}`) ? source.replace("'use strict';", "'use strict'; void process.env;") : asData(abs, source));
    assert.throws(() => loadBare(MODULES, { transform: plant }), /process is not defined/, rel);
  }
});
