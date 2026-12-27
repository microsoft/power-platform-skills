'use strict'; // @test area=build layer=unit kind=behaviour
// Rules a plan and an apply share, each defined once in a module both load already, and made there over what its caller holds. An apply's
// module and the plan's read the same definition, so the two cannot answer differently; and each rule keeps what it did where it was
// before: what it reads first, what it loads and when, and the error it lets through.
const { PLUGIN_ROOT } = require('./helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('./helpers/temp-dirs.js');

const at = (rel) => require(path.join(PLUGIN_ROOT, rel));
const common = at('engine/contract/reconcile-common.js');
const { portsOnUse } = at('engine/support/required-ports.js');

test('an apply\'s modules hand on the shared definitions themselves, not copies', () => {
  const pairs = [
    ['engine/build/apply-rules.js', (m) => m.outcomeRules.haltDisplay, common.outcomeWords.haltDisplay],
    ['engine/managed/form-caption-sharing.js', (m) => m.captionSharingNoteOf, common.captionSharingNoteOf],
    ['scripts/host/dashboard-create-journal.js', (m) => m.parseDashboardDecision, at('engine/contract/dashboard-reconcile.js').parseDashboardDecision],
    ['engine/features/app/op-diff.js', (m) => m.exactMainFormsRemovals, at('engine/contract/form-order.js').exactMainFormsRemovals],
    ['engine/features/tables/schema-feature-contract.js', (m) => m.declaredTableFlags, at('engine/contract/schema-feature-contract.js').declaredTableFlags],
    ['engine/features/commands/command-state-run.js', (m) => m.REMEDY, at('engine/contract/command-state-contract.js').REMEDY],
    ['scripts/host/node/workspace-upgrade.js', (m) => m.workspaceUpgradeError, at('scripts/host/app-operation-lease.js').workspaceUpgradeError],
    ['scripts/host/engine-build-deps.js', (m) => m.withoutRootOwned, at('engine/build/entry-pair.js').withoutRootOwned],
  ];
  for (const [file, read, want] of pairs) {
    assert.notEqual(want, undefined, `${file}: the shared definition exists`);
    assert.equal(read(at(file)), want, file);
  }
});

test('the shared definitions load none of the modules an apply makes them over', () => {
  // Each is in a module a plan loads anyway: a require added to one, at its top or in a function a plan calls, would bring an apply's back.
  const probe = `
    const path = require('node:path');
    const root = ${JSON.stringify(PLUGIN_ROOT)};
    for (const f of ['engine/contract/reconcile-common.js', 'engine/contract/_graph.js', 'engine/contract/dashboard-reconcile.js']) require(path.join(root, f));
    const common = require(path.join(root, 'engine/contract/reconcile-common.js'));
    common.outcomeWords.haltDisplay(new Error('x'));
    require(path.join(root, 'engine/contract/dashboard-reconcile.js')).dashboardDecisionOf(['--spec', 'x']);
    process.stdout.write(JSON.stringify(Object.keys(require.cache).map((f) => path.relative(root, f).split(path.sep).join('/'))));`;
  const r = spawnSync(process.execPath, ['-e', probe], { encoding: 'utf8', timeout: 60000 });
  assert.equal(r.status, 0, r.stderr);
  const loaded = JSON.parse(r.stdout);
  assert.ok(loaded.includes('engine/contract/reconcile-common.js'), 'the definitions loaded (control)');
  assert.deepEqual(loaded.filter((f) => /^(scripts|engine\/(build|managed|features))\//.test(f)), []);
});

// ------------------------------------------------------------------------------------------------------------ the --authorize grammar

function grammar(over = {}, host = {}) {
  const calls = [];
  const none = () => false;
  const keysOf = common.authorizationKeysOver({
    portsOnUse, isDeclaredView: none, compileViewIntent: none, isDeclaredChart: none, compileChartIntent: none, declaredFeatureOn: none,
    checkGrantTokens: (spec, tokens) => { calls.push(tokens); return { problems: [], approved: new Set(tokens) }; }, ...over,
  })({
    commandStateAuthorizationKeys: (tokens) => ({ rest: tokens, rows: new Set(), tables: new Set(), problems: [] }),
    configurationAuthorizationKeys: (tokens) => ({ keys: [], problems: [], unclaimed: tokens }),
    isDeclaredForm: none, formLayoutKey: none, isDeclaredDashboard: none, dashboardKey: none, isDeclaredWebResource: none, publicationRiskApproval: none, ...host,
  });
  return { keysOf, calls };
}

test('the grammar asks for the grant rules only when a grant key was given, and answers no roleGrants otherwise', () => {
  const { keysOf, calls } = grammar();
  assert.equal('roleGrants' in keysOf(['--authorize', 'tableFlags:t'], { entities: [{ schemaName: 't', duplicateDetectionEnabled: false }] }), false);
  assert.deepEqual(calls, []);
  assert.deepEqual([...keysOf(['--authorize=grant:role:x'], {}).roleGrants], ['grant:role:x']);
  assert.deepEqual(calls, [['grant:role:x']]);
});

test('the grammar compiles a declared view even with no --authorize given, and lets the compiler\'s error through', () => {
  // A malformed declared view ({ "linkEntities": {} }) has always stopped a build here, before validation, with the compiler's own TypeError.
  const { keysOf } = grammar({ isDeclaredView: () => true, compileViewIntent: (v) => { v.linkEntities.forEach(() => {}); } });
  assert.throws(() => keysOf([], { views: [{ linkEntities: {} }] }), { name: 'TypeError', message: /forEach is not a function/ });
});

test('the grammar refuses a host that lacks a member before it reads an argument', () => {
  const { keysOf } = grammar({}, { dashboardKey: undefined });
  const untouched = new Proxy([], { get() { throw new Error('the argument list was read'); } });
  assert.throws(() => keysOf(untouched, {}), { code: 'PORT_MISSING' });
});

// ------------------------------------------------------------------------------------------------------------------ the failure display

const noted = (note, extra = {}) => Object.defineProperty(Object.assign(new Error('inner'), extra), 'formCaptionSharingNote', { value: note, enumerable: false });
const wrapped = (error, times) => (times === 0 ? error : wrapped(Object.assign(new Error('outer'), { cause: error }), times - 1));

test('a failure is printed with the note an error it wraps carries, up to eight errors deep', () => {
  assert.equal(common.outcomeWords.haltDisplay(wrapped(noted('N'), 7)).message, 'outer\nN');
  const deeper = wrapped(noted('N'), 8);
  assert.equal(common.outcomeWords.haltDisplay(deeper), deeper);
  const plain = new Error('plain');
  assert.equal(common.outcomeWords.haltDisplay(plain), plain);
});

test('a note or a cause that throws when read is passed over, never thrown', () => {
  const throwing = Object.assign(new Error('outer'), {});
  Object.defineProperty(throwing, 'formCaptionSharingNote', { get() { throw new Error('note'); } });
  throwing.cause = noted('N');
  assert.equal(common.outcomeWords.haltDisplay(throwing).message, 'outer\nN');
  const noCause = Object.defineProperty(new Error('outer'), 'cause', { get() { throw new Error('cause'); } });
  assert.equal(common.outcomeWords.haltDisplay(noCause), noCause);
});

// ------------------------------------------------------------------------------------------------------------------- the command line

test('a dashboard key is read from either spelling of --authorize, and must be given alone', () => {
  const { dashboardDecisionOf } = at('engine/contract/dashboard-reconcile.js');
  const key = `keep:dashboard-create:11111111-1111-4111-8111-111111111111/${'a'.repeat(32)}`;
  assert.equal(dashboardDecisionOf(['--env', 'x']), null);
  assert.equal(dashboardDecisionOf(['--authorize', 'tableFlags:t']), null);
  assert.deepEqual(dashboardDecisionOf(['--authorize', key]), dashboardDecisionOf([`--authorize=${key}`]));
  assert.equal(dashboardDecisionOf(['--authorize', key]).action, 'keep');
  assert.match(dashboardDecisionOf(['--authorize', key, '--authorize', 'tableFlags:t']).error, /given alone/);
});

test('the language reader takes its host\'s normalizer before it looks at the value, so a host without one is refused with no flag given', () => {
  const { languageReaderOver } = at('engine/support/stages.js');
  const reader = (host) => languageReaderOver(portsOnUse('reader', host, { normalizeLanguageCode: null }));
  assert.throws(() => reader({})(undefined), { code: 'PORT_MISSING' });
  assert.equal(reader({ normalizeLanguageCode: () => { throw new Error('called'); } })(undefined), undefined);
  assert.throws(() => reader({ normalizeLanguageCode: () => null })('de'), /positive integer LCID/);
});

test('localized lookups are listed first, each group in the declared order', () => {
  const { relationshipRules } = at('engine/contract/_graph.js');
  const rules = relationshipRules({ lookupLabelFor: (spec, rel) => ({ label: rel.label, source: rel.source }), localizedLabelLcids: (label) => (typeof label === 'object' ? Object.keys(label) : []) });
  const rel = (id, label, source) => ({ id, type: 'OneToMany', lookup: { schemaName: id }, label, source });
  const spec = { relationships: [rel('a', 'A', 'explicit'), rel('b', { 1033: 'B' }, 'table'), { id: 'c', type: 'ManyToMany' }, null, rel('d', { 1031: 'D' }, 'explicit')] };
  assert.deepEqual(rules.relationshipsInCreateOrder(spec).map((r) => r.id), ['b', 'd', 'a', 'c']);
  assert.deepEqual(rules.lookupsWithDefaultLabel(spec).map((r) => r.id), ['b']);
});

test('a command-state refusal loads the halt type only when one is made', () => {
  const { commandStateRulesOver } = at('engine/contract/command-state-contract.js');
  const { PHASES, STAGES } = at('engine/support/stages.js');
  let asked = 0;
  class Halt extends Error { constructor(message, facts) { super(message); Object.assign(this, facts); } }
  const rules = commandStateRulesOver({ PHASES, STAGES, halts: () => { asked += 1; return { BuildHalt: Halt, RETRY: { NEVER: 'never' } }; } });
  assert.equal(rules.commandStateSpecHalt({}), null);
  assert.deepEqual(rules.commandStateMode({ commandStates: [{}] }), { mode: 'plan' });
  assert.equal(asked, 0);
  const halt = rules.commandStateSpecHalt({ commandStates: null });
  assert.ok(halt instanceof Halt && halt.code === 'command-state-spec-invalid' && halt.retry === 'never');
  assert.equal(asked, 1);
});

// ------------------------------------------------------------------------------------------------------------------ files and folders

test('the approval record is written, read back with the fingerprint of its bytes and removed; with no workspace its rules are never loaded', () => {
  const { approvalFilesOver } = at('scripts/host/build-apply-ports.js');
  const { sha256 } = at('engine/support/hash.js');
  let loaded = 0;
  const files = approvalFilesOver({
    fs, path, sha256, assertSafeOutputDir: () => {}, writeFileSafe: (file, text) => fs.writeFileSync(file, text), normalizeApprovalRecord: (r) => (r.bad ? null : r),
    approvals: () => { loaded += 1; return { DESTRUCTIVE_APPROVAL_FILE: 'approval.json' }; },
  });
  assert.deepEqual(files.readApprovalRecord(undefined), { exists: false, file: null, record: null, fingerprint: null });
  assert.equal(files.writeApprovalRecord(undefined, {}, 'run'), null);
  assert.equal(loaded, 0);
  const dir = makeTempDir('approval-files-');
  assert.equal(files.approvalFingerprint(dir), null);
  const written = files.writeApprovalRecord(dir, { formRemovals: {} }, 'run');
  assert.equal(files.readApprovalRecord(dir).record.runId, 'run');
  assert.equal(files.approvalFingerprint(dir), written);
  fs.writeFileSync(path.join(dir, 'approval.json'), '{"bad":true}');
  assert.match(files.readApprovalRecord(dir).error.message, /unsupported shape/);
  files.deleteApprovalRecord(dir);
  files.deleteApprovalRecord(dir);
  assert.equal(files.readApprovalRecord(dir).exists, false);
});

function basesOver(initError, over = {}) {
  const log = [];
  const { buildBasesOver } = at('scripts/host/workspace-binding.js');
  const make = buildBasesOver({
    fs: { mkdirSync: (dir) => log.push(`mkdir ${dir}`) }, path: path.posix,
    makerPorts: { workspaceStorage: (dir) => `store ${dir}`, sdk: (o) => ({ initWorkspace: async () => { log.push(`init ${o.workspaceStorage}`); if (initError) throw initError; } }) },
    userAnswer: () => null, makeTempWorkspace: () => '/t', sdkWorkspace: () => ({ holdSdk: (sdk) => sdk, cleanup: (o) => log.push(`cleanup ${JSON.stringify(o)}`) }),
    workspaceBindingError: () => { log.push('binding?'); return null; }, usesConfiguration: () => false, callEntryOf: () => {}, assertWorkspaceDir: () => log.push('assert'),
    workspaceUpgrade: { get announcingStorage() { throw new Error('a plan announces no upgrade'); }, workspaceUpgradeError: at('scripts/host/app-operation-lease.js').workspaceUpgradeError }, ...over,
  });
  return { log, make: () => make({ env: 'https://contoso.crm.dynamics.com', spec: {}, workspaceDir: '/app', persistent: false }, {}) };
}

test('a plan\'s workspace that cannot be opened is judged as a binding first, then as an upgrade, then left as it is, and is always cleaned up', async () => {
  const corrupt = Object.assign(new Error('sdk'), { code: 'WORKSPACE_BASELINE_CORRUPT' });
  const upgrade = basesOver(corrupt);
  await assert.rejects(upgrade.make, (e) => e.code === 'WORKSPACE_BASELINE_CORRUPT' && e.cause === corrupt && e.transient === false);
  assert.deepEqual(upgrade.log, ['assert', 'mkdir /t/preview-workspace', 'init store /t/preview-workspace', 'binding?', 'cleanup {"quietly":true}']);
  const bound = new Error('bound');
  await assert.rejects(basesOver(corrupt, { workspaceBindingError: () => bound }).make, (e) => e === bound);
  const other = new Error('other');
  await assert.rejects(basesOver(other).make, (e) => e === other);
});

test('the throwaway workspace is made once Windows has said who the user is, where the command asked early, and at once where it did not', async () => {
  let answer;
  const order = [];
  const waiting = basesOver(null, { userAnswer: () => { order.push('waits'); return new Promise((resolve) => { answer = resolve; }); }, makeTempWorkspace: () => { order.push('made'); return '/t'; } });
  const made = waiting.make();
  await new Promise((resolve) => { setImmediate(resolve); });
  assert.deepEqual(order, ['waits']);
  answer();
  await made;
  assert.deepEqual(order, ['waits', 'made']);
  const unasked = [];
  const direct = basesOver(null, { makeTempWorkspace: () => { unasked.push('made'); return '/t'; } }).make();
  assert.deepEqual(unasked, ['made'], 'no turn of the event loop is taken');
  await direct;
});

test('a plan host whose folder probe fails ends its SDKs and then its session, and throws the probe\'s own error', async () => {
  const log = [];
  const { planBuildOver } = at('scripts/host/node-transport.js');
  const failure = new Error('probe');
  const make = planBuildOver({
    takeSocket: () => ({ agents: {} }), processSocket: () => ({}), auth: { dataverseOrigin: (t) => t }, evidencedEngineHttp: () => ({ port: {} }),
    createNodeClock: () => ({}), createNodeEntropy: () => ({}), createNodeUrl: () => ({}), createNodeCancel: () => ({ signal: {} }), UNREACHABLE_DEADLINE_MS: 1, LOCAL_MAX_BYTES: 1,
    SOCKET_READING: {}, createRunTransport: () => ({ openSession: () => ({ client: {}, close: () => log.push('close') }) }),
    makeBuildBases: async () => ({ sdk: {}, provisionSdk: {}, release: () => log.push('release') }), probeWorkspaceBindingNote: async () => { throw failure; },
    makerPorts: { sdk: () => {}, workspaceStorage: () => {} }, readOnlyHttpClient: () => {}, usesCommandStates: () => false, withoutRootOwned: (o) => o, report: () => {}, rules: {},
  });
  await assert.rejects(() => make({ env: 'https://contoso.crm.dynamics.com', spec: {}, seal: () => { log.push('seal'); }, run: () => {} }), (e) => e === failure);
  assert.deepEqual(log, ['release', 'close']);
});

test('the keys the root hands a build are left out of an attempt\'s options, one present but undefined included', () => {
  const { withoutRootOwned } = at('engine/build/entry-pair.js');
  assert.deepEqual(Object.keys(withoutRootOwned({ apply: false, sdk: undefined, creates: {}, phases: [] })), ['apply', 'phases']);
});
