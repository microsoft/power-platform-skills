'use strict'; // @test area=features layer=root kind=behaviour
// What the build and a later `verify-model-app.js` say of the same business rules in an environment that cannot host them (engine/state/unavailable-rules.js). The
// build leaves such a rule out with a warning and passes its own verify; the command, which only reads, called the same rule missing and failed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { inOwnFolder } = require('../helpers/own-app-folder.js');
const { makeSimpleMockSdk } = require('../helpers/mock-sdk.js');
const { runSdkBuild } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { verifySpec } = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');
const { renderVerification } = require('../../../../../../plugins/model-apps/engine/verify/verify-console.js');
const { appUniqueName } = require('../../../../../../plugins/model-apps/engine/contract/app-unique-name.js');
const { DIRECTORY } = require('../../../../../../plugins/model-apps/engine/state/unavailable-rules.js');
const command = require('../../../../../../plugins/model-apps/scripts/verify-model-app.js');
const { commandVerifyEnvironment } = require('../../../../../../plugins/model-apps/scripts/host/verify-node.js');

const runBuild = inOwnFolder(runSdkBuild);
const ENV = 'https://contoso.crm.dynamics.com';
const rule = (name) => ({ name, entity: 'new_ticket', conditions: [{ field: 'new_owner', operator: 'Equals', value: 'x', dataType: 'String' }], actions: [{ type: 'SetVisibility', field: 'new_notes', visible: false }] });
const specOf = (...names) => ({
  solution: { uniqueName: 'Contoso', publisherPrefix: 'new' }, app: { name: 'Tickets' },
  entities: [{ schemaName: 'new_ticket', displayName: 'Ticket', primaryAttribute: { schemaName: 'new_name' }, columns: [] }],
  businessRules: names.map(rule),
});
const COLUMNS = [{ LogicalName: 'new_owner', AttributeType: 'String' }, { LogicalName: 'new_status', AttributeType: 'Picklist' }];
const REFUSED = Object.assign(new Error('This environment does not expose CreateProcessWithWfomJson'), { code: 'BUSINESS_RULE_API_UNAVAILABLE' });

// One workspace and one environment that holds the rules in `rows`. `create`: what the create of a rule is answered.
function workspace() {
  const workspaceDir = makeTempDir('unavailable-rules-');
  const rows = [];
  const named = (filter) => rows.filter((row) => String(filter).includes(`'${row.name}'`));
  const warnings = [];
  const build = async (spec, create = () => { throw REFUSED; }, options = {}) => {
    let made = null;
    const provision = {
      // the types of the columns of its rules: no rule is made without them (engine/features/process-flows/rule-column-types.js)
      dataverse: { get: async (url) => ({ status: 200, body: { value: COLUMNS.filter((c) => decodeURIComponent(url).includes(`'${c.LogicalName}'`)) } }) },
      queryRecords: async (entity, query) => (entity === 'workflow' ? named(query.filter) : entity === 'solution' ? [] : [{ publisherid: 'pub-1' }]),
      updateRecord: async () => undefined, deleteRecord: async () => undefined, addSolutionComponent: async () => undefined, updateElement: async () => undefined,
      createArtifact: (kind, def) => { made = def; return { id: 'br-new' }; },
      pushArtifact: async () => { create(made); rows.push({ name: made.name, workflowid: `00000000-0000-4000-8000-00000000000${rows.length}`, statecode: 1 }); return { saved: true, shipped: true, id: rows.at(-1).workflowid, type: 'businessRule', publish: { kind: 'notRequested' } }; },
    };
    const { sdk } = makeSimpleMockSdk();
    return runBuild(spec, { sdk, provisionSdk: provision, apply: true, phases: ['business-rules'], warn: (m) => warnings.push(m), env: ENV, workspaceDir, ...options }).then((result) => ({ result }), (error) => ({ error }));
  };
  // As the command does it: its own reader of the workspace, the comparison, and what it prints.
  const verify = async (spec, { environment = ENV, app = appUniqueName(spec), dir = workspaceDir, more = {} } = {}) => {
    const managedManifest = commandVerifyEnvironment(command).readVerifyManifest({ workspaceDir: dir, environment, appUniqueName: app, solutionUniqueName: 'Contoso' });
    const report = await verifySpec(spec, { queryRecords: async (entity, query) => (entity === 'workflow' ? named(query.filter) : []), findTable: async () => ({ logicalName: 'new_ticket' }), findColumns: async () => COLUMNS, sitemapXml: async () => '' }, { managedManifest, ...more });
    let printed = '';
    // The rules alone: the reader has nothing else of the app.
    const checks = report.checks.filter((c) => c.kind === 'business-rule');
    const missing = report.missing.filter((c) => c.kind === 'business-rule');
    const { ok, result } = renderVerification({ report: { ...report, ok: !missing.length, checks, missing, unverified: [] }, warnings: [] }, (line) => { printed += line(); });
    return { ok, result, printed, notHere: report.environmentSkipped || [], open: report.unverified || [], red: missing.map((c) => c.name), why: missing.map((c) => c.detail) };
  };
  return { workspaceDir, rows, warnings, build, verify, records: () => (fs.existsSync(path.join(workspaceDir, DIRECTORY)) ? fs.readdirSync(path.join(workspaceDir, DIRECTORY)) : []) };
}

test('verify after a build that left the rules out lists them as not available here, and passes as the build did', async () => {
  const w = workspace();
  const spec = specOf('Lock A', 'Lock B');
  const { result } = await w.build(spec);
  assert.deepEqual(result.skipped.businessRules, ['new_ticket|Lock A', 'new_ticket|Lock B']);
  const v = await w.verify(spec);
  assert.equal(v.ok, true, v.printed);
  assert.deepEqual(v.notHere, ['business-rule:new_ticket.Lock A', 'business-rule:new_ticket.Lock B']);
  assert.match(v.printed, /2 not available here .* cannot host business rules \(run the build again if that has changed\):\n {2}. business-rule:new_ticket\.Lock A\n/);
  assert.deepEqual(v.result.environmentSkipped, v.notHere);
});

test('a rule the record does not name is missing, whatever else it names', async () => {
  const w = workspace();
  await w.build(specOf('Lock A'));
  const v = await w.verify(specOf('Lock A', 'Lock B'));
  assert.deepEqual([v.ok, v.red, v.notHere], [false, ['new_ticket.Lock B'], ['business-rule:new_ticket.Lock A']]);
});

test('a rule whose value no build can write is left out for that reason, whichever comes first, and is not listed as not available here', async () => {
  const bad = { ...rule('Too late'), conditions: [{ field: 'new_status', operator: 'IsGreaterThan', value: '100000000' }] };
  for (const order of [['Lock A', bad], [bad, 'Lock A']]) {
    const w = workspace();
    const spec = { ...specOf(), entities: [{ ...specOf().entities[0], columns: [{ schemaName: 'new_status', displayName: 'Status', type: 'Choice', options: [{ label: 'Open', value: 100000000 }] }] }], businessRules: order.map((one) => (typeof one === 'string' ? rule(one) : one)) };
    const { result } = await w.build(spec);
    assert.deepEqual([result.skipped.businessRules, (result.skipped.rulesLeftOut || []).map((x) => x.rule)], [['new_ticket|Lock A'], ['new_ticket|Too late']]);
    const v = await w.verify(spec);
    assert.deepEqual([v.red, v.notHere], [[], ['business-rule:new_ticket.Lock A']], v.printed);
    assert.deepEqual(v.open.filter((line) => line.startsWith('business-rule:')).map((line) => /^business-rule:new_ticket\.Too late \(is not there, and this version leaves such a rule out because .*does not work on a choice/.test(line)), [true], JSON.stringify(v.open));
  }
});

test('without a record of its own environment, app and workspace a missing rule stays red, with the reason', async () => {
  const w = workspace();
  const spec = specOf('Lock A');
  await w.build(spec);
  for (const other of [{ environment: 'https://fabrikam.crm.dynamics.com' }, { app: 'new_other' }, { dir: makeTempDir('unavailable-rules-other-') }]) {
    const v = await w.verify(spec, other);
    assert.deepEqual([v.ok, v.red, v.notHere], [false, ['new_ticket.Lock A'], []], JSON.stringify(other));
    assert.match(v.why[0], /this workspace has no record of a build that left this rule out for it \(each maker's workspace has its own\), so the rule counts as missing$/);
  }
  const inBuild = await w.verify(spec, { app: 'new_other', more: { insideBuild: true } });
  assert.doesNotMatch(inBuild.why[0], /no record/);
  const [name] = w.records();
  for (const text of ['{', '{"version":1,"rules":["new_ticket|Lock A"]}', '[]']) {
    fs.writeFileSync(path.join(w.workspaceDir, DIRECTORY, name), text);
    assert.deepEqual((await w.verify(spec)).red, ['new_ticket.Lock A'], text);
  }
});

test('a build that makes the rule drops the record: the same rule deleted later is missing', async () => {
  const w = workspace();
  const spec = specOf('Lock A');
  await w.build(spec);
  const { result } = await w.build(spec, () => {});
  assert.deepEqual(result.skipped.businessRules || [], []);
  assert.deepEqual([(await w.verify(spec)).ok, w.rows.length], [true, 1]);
  w.rows.length = 0;
  const v = await w.verify(spec);
  assert.deepEqual([v.ok, v.red, v.notHere], [false, ['new_ticket.Lock A'], []]);
});

test('a rule that is there is judged as it is, whatever the record says', async () => {
  const w = workspace();
  const spec = specOf('Lock A');
  await w.build(spec);
  w.rows.push({ name: 'Lock A', workflowid: '00000000-0000-4000-8000-0000000000aa', statecode: 0 });
  const v = await w.verify(spec);
  assert.deepEqual([v.ok, v.red, v.notHere], [false, ['new_ticket.Lock A'], []]);
  assert.match(v.why[0], /deployed but DRAFT/);
});

test('a build that fails on a rule for another reason leaves no record of it; one without the phase keeps what was found', async () => {
  const w = workspace();
  const spec = specOf('Lock A');
  await w.build(spec);
  await w.build(spec, undefined, { phases: ['solution'] });
  assert.equal((await w.verify(spec)).ok, true, 'the phase did not run');
  const { error } = await w.build(spec, () => { throw Object.assign(new Error('Service Unavailable'), { status: 503 }); });
  assert.ok(error);
  assert.deepEqual((await w.verify(spec)).red, ['new_ticket.Lock A']);
});

test('an app without business rules, and one whose rules are made, leaves no record', async () => {
  const w = workspace();
  await w.build(specOf());
  await w.build(specOf('Lock A'), () => {});
  assert.deepEqual(w.records(), []);
});

test('a build that names no environment keeps no record, and a record that cannot be emptied is said', async () => {
  const w = workspace();
  const spec = specOf('Lock A');
  await w.build(spec, undefined, { env: undefined });
  await w.build(spec, undefined, { env: undefined });
  assert.deepEqual([w.records(), w.warnings.filter((m) => /could not empty/.test(m))], [[], []]);
  fs.writeFileSync(path.join(w.workspaceDir, DIRECTORY), 'a file in the place of the folder');
  const { result } = await w.build(spec);
  assert.equal(result.ok, true);
  assert.equal(w.warnings.filter((m) => /could not empty this workspace's record .* Delete the folder unavailable-business-rules in the workspace/.test(m)).length, 1);
  assert.deepEqual((await w.verify(spec)).red, ['new_ticket.Lock A']);
});

test('a declared rule is the one of its managed key: another key, or a rule that is not declared, is another rule of the same table and name', async () => {
  const declared = (key) => ({ ...specOf('Lock A'), businessRules: [{ ...rule('Lock A'), reconcile: 'declared', ...(key ? { key } : {}) }] });
  // The record as a build keeps it: the phase hands each rule it leaves out to the record's own helper.
  const recorded = async (spec) => {
    const w = workspace();
    const { openUnavailableRules, keepLeftOut } = require('../../../../../../plugins/model-apps/engine/state/unavailable-rules.js');
    const { nodePorts } = require('../../../../../../plugins/model-apps/scripts/host/node/ports.js');
    const ports = { unavailableRules: { open: (options) => openUnavailableRules(nodePorts(), options) }, leases: { workspaceOf: () => w.workspaceDir } };
    keepLeftOut(ports, { spec, opts: { env: ENV }, sol: { uniqueName: 'Contoso' }, skipped: [] })(spec.businessRules[0]);
    return w;
  };
  const first = await recorded(declared('lock-a'));
  assert.deepEqual((await first.verify(declared('lock-a'))).notHere, ['business-rule:new_ticket.Lock A']);
  for (const other of [declared('lock-a-2'), declared(), specOf('Lock A')]) assert.deepEqual([(await first.verify(other)).red, (await first.verify(other)).notHere], [['new_ticket.Lock A'], []], JSON.stringify(other.businessRules));
  const plain = await recorded(specOf('Lock A'));
  assert.deepEqual((await plain.verify(specOf('Lock A'))).notHere, ['business-rule:new_ticket.Lock A']);
  assert.deepEqual((await plain.verify(declared('lock-a'))).red, ['new_ticket.Lock A']);
});

test('a build of a spec that has no rules any more drops the record', async () => {
  const w = workspace();
  await w.build(specOf('Lock A'));
  await w.build(specOf());
  assert.deepEqual((await w.verify(specOf('Lock A'))).red, ['new_ticket.Lock A']);
});
