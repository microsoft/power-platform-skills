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
    const report = await verifySpec(spec, { queryRecords: async (entity, query) => (entity === 'workflow' ? named(query.filter) : []), findTable: async () => ({ logicalName: 'new_ticket' }), findColumns: async () => [], sitemapXml: async () => '' }, { managedManifest, ...more });
    let printed = '';
    // The rules alone: the reader has nothing else of the app.
    const checks = report.checks.filter((c) => c.kind === 'business-rule');
    const missing = report.missing.filter((c) => c.kind === 'business-rule');
    const { ok, result } = renderVerification({ report: { ...report, ok: !missing.length, checks, missing, unverified: [] }, warnings: [] }, (line) => { printed += line(); });
    return { ok, result, printed, notHere: report.environmentSkipped || [], red: missing.map((c) => c.name), why: missing.map((c) => c.detail) };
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

// The mark beside a record that could not be emptied (`<sha>.json.void`) can be left behind once the record itself can be written again.
test('a mark that cannot be removed makes nobody doubt a newer record: the build says so and names the file, and verify says of each rule what the build said', async (t) => {
  const w = workspace();
  const spec = specOf('Lock A');
  await w.build(spec);
  const snapshots = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot-store.js');
  const write = snapshots.writeFileAtomic;
  const inFolder = (file) => path.basename(path.dirname(String(file))) === DIRECTORY;
  const locked = t.mock.method(snapshots, 'writeFileAtomic', (file, ...rest) => {
    if (inFolder(file) && file.endsWith('.json')) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
    return write(file, ...rest);
  });
  assert.equal((await w.build(spec)).error.code, 'rule-record-not-writable');
  const mark = w.records().find((file) => file.endsWith('.void'));
  assert.ok(mark);
  assert.deepEqual((await w.verify(spec)).red, ['new_ticket.Lock A'], 'the old record counts for nothing');
  locked.mock.restore();
  const unlink = fs.unlinkSync;
  const kept = t.mock.method(fs, 'unlinkSync', (file, ...rest) => {
    if (String(file).endsWith('.void')) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
    return unlink(file, ...rest);
  });
  for (const run of ['the first', 'the second']) {
    w.warnings.length = 0;
    const { result, error } = await w.build(spec);
    assert.equal(error, undefined, run);
    assert.deepEqual(result.skipped.businessRules, ['new_ticket|Lock A'], run);
    const v = await w.verify(spec);
    assert.deepEqual([v.ok, v.notHere, v.red], [true, ['business-rule:new_ticket.Lock A'], []], `${run}: verify says what the build said`);
    const said = w.warnings.filter((m) => m.includes(path.join(w.workspaceDir, DIRECTORY, mark)));
    assert.equal(said.length, 1, `${run}: ${w.warnings}`);
    assert.match(said[0], /could not remove .*Delete that file/);
  }
  // The record locked once more, with the old mark still there: what it names is out of date again.
  const again = t.mock.method(snapshots, 'writeFileAtomic', (file, ...rest) => {
    if (inFolder(file) && file.endsWith('.json')) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
    return write(file, ...rest);
  });
  const { error } = await w.build(spec);
  assert.equal(error.code, 'rule-record-not-writable');
  assert.ok(error.message.includes(mark), `the mark is named: ${error.message}`);
  assert.deepEqual((await w.verify(spec)).red, ['new_ticket.Lock A']);
  again.mock.restore();
  kept.mock.restore();
  await w.build(spec, () => {});
  assert.equal((await w.verify(spec)).ok, true);
  assert.ok(w.records().every((file) => !file.endsWith('.void')));
});

// A record of an earlier build that nobody can empty now: every write under the folder, or only that of the record itself, is refused.
test('a rule that a record names which cannot be emptied is not created in that run: the build says why and ends incomplete, and a verify on its own does not pass for it', async (t) => {
  for (const [what, refusedWrite] of [['the record alone', (file) => file.endsWith('.json')], ['the whole folder', () => true]]) {
    const w = workspace();
    const spec = specOf('Lock A', 'Lock B');
    await w.build(specOf('Lock A'));
    const [name] = w.records();
    const snapshots = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot-store.js');
    const write = snapshots.writeFileAtomic;
    const locked = t.mock.method(snapshots, 'writeFileAtomic', (file, ...rest) => {
      if (path.dirname(file).endsWith(DIRECTORY) && refusedWrite(file)) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
      return write(file, ...rest);
    });
    const sent = [];
    // Its create would be answered 503, which leaves open whether it ran.
    const { error } = await w.build(spec, (rule) => { sent.push(rule.name); if (rule.name === 'Lock A') throw Object.assign(new Error('Service Unavailable'), { status: 503 }); });
    assert.deepEqual(sent, ['Lock B'], `${what}: only the rule the record does not name`);
    assert.ok(error, `${what}: the run does not end complete`);
    assert.deepEqual([error.code, error.retry], ['rule-record-not-writable', 'never']);
    assert.match(error.message, /business rule "Lock A" on new_ticket: it was not created, and nothing was sent for it\. .* Delete the file /);
    assert.match(error.message, what === 'the record alone' ? /\.json and its mark .*\.json\.void, or make them writable, then run the same command again/ : /\.json, or make it writable, then run the same command again/);
    assert.ok(error.message.includes(path.join(w.workspaceDir, DIRECTORY, name)), error.message);
    if (what === 'the record alone') {
      const v = await w.verify(spec);
      assert.deepEqual([v.ok, v.red, v.notHere], [false, ['new_ticket.Lock A'], []], what);
    }
    locked.mock.restore();
    // As the message says: the same command, once the file can be written.
    const { result } = await w.build(spec, () => {});
    assert.deepEqual([result && result.ok, (await w.verify(spec)).ok, w.rows.map((row) => row.name).sort()], [true, true, ['Lock A', 'Lock B']]);
    assert.ok(w.records().every((file) => !file.endsWith('.void')));
  }
});
