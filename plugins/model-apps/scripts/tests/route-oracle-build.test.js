'use strict'; // @test area=build layer=recorded kind=golden
// The route oracle of build, data and verify: the committed recordings under evals/model-apps/engine/recordings/route-oracle say
// what today's command lines send and write, and record-route-oracle.js --check replays and compares them. These tests prove
// each recording is well-formed, that --check passes on today's code, also where the recordings must still be read (a copy of
// the plugin with no git and no scenario module), and that the recordings reach the concerns they were made for.
// route-oracle-build-faults.test.js proves the same check fails on each planted fault.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const kit = require('./helpers/route-oracle-kit.js');
const reach = require('./helpers/build-reach.js');
const fold = require('./helpers/fold-switch.js');
const { readFixture } = require('./record-route-oracle.js');
const { recordingsSkip } = require('./helpers/recordings-dir.js');

const { ORACLE, tempDir, runner, copyPlugin, deniedAfterSwitch } = kit;
const OPERATIONS = ['build', 'data', 'verify'];
const skip = recordingsSkip('route-oracle');

// The build's identity and language reads and its configuration create bridge go to the port without the SDK client, so a
// send of these has no offer, whichever operation's recording runs the build. (The build's own URLs are as Node sent them, a space as %20.)
const OFFERLESS = {
  'scripts/build-model-app.js': [/^GET \S+\/v9\.2\/WhoAmI$/, /^GET \S+\/organizations\?\$select=languagecode&\$top=1$/, /^POST \S+\/environmentvariabledefinitions$/, /^POST \S+\/connectionreferences$/,
    // The declared dashboard's language read.
    /^GET \S+\/v9\.2\/RetrieveProvisionedLanguages$/,
    // The Power Apps service client's connectivity reads (the environment's platform row, its connections), sent outside the SDK's
    // Dataverse client.
    /^GET https:\/\/api\.bap\.microsoft\.com\//, /^GET https:\/\/unitedstates\.api\.powerapps\.com\//,
    // A declared duplicate rule goes through the same configuration create bridge: the rule, its condition, its publish.
    /^POST \S+\/duplicaterules$/, /^POST \S+\/duplicateruleconditions$/, /^POST \S+\/duplicaterules\([0-9a-f-]{36}\)\/Microsoft\.Dynamics\.CRM\.PublishDuplicateRule$/,
    // A Custom API on the default (non-protected) path goes through the same bridge: the root, then each child, flat.
    /^POST \S+\/(customapis|customapirequestparameters|customapiresponseproperties)$/,
    // The command-state step reads the app, its tables and the command row, and writes the row, on the port as well.
    /^GET \S+\/appmodules\?\$select=appmoduleid,uniquename&/, /^GET \S+\/appmodules\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)\?/,
    /^GET \S+\/appmodulecomponents\?\$select=objectid,componenttype&\$filter=_appmoduleidunique_value(%20| )eq(%20| )[0-9a-f-]{36}(%20| )and(%20| )componenttype(%20| )eq(%20| )1$/,
    /^GET \S+\/EntityDefinitions\(LogicalName='[a-z_]+'\)\?\$select=(MetadataId,EntitySetName|IsOptimisticConcurrencyEnabled)$/,
    /^(GET|PATCH) \S+\/appactions\([0-9a-f-]{36}\)(\?|$)/,
    // Verify's translation export (its caption check) is read on the port too.
    /^POST \S+\/solutions\/Microsoft\.Dynamics\.CRM\.ExportTranslation$/],
};

const linesOf = (op, name) => kit.linesOf(path.join(ORACLE, op), name);
const sendsOf = (op, name) => linesOf(op, name).filter((l) => l.ev === 'send');
const endOf = (op, name) => linesOf(op, name).find((l) => l.ev === 'end');
// `GET /workflows(…)?$select=…` style: the method and the path below the API root, so a check reads as the request it names.
const route = (s) => `${s.method} ${s.url.replace(/^https:\/\/contoso\.crm\.dynamics\.com\/api\/data\/v9\.\d/, '')}`;
const sent = (op, name, re) => sendsOf(op, name).filter((s) => re.test(route(s)));
// Each matching send (each attempt) with what came back: the status, `lost` (the answer was cut off after the send) or `none`
// (no answer at all: a cancel ended the run with the request in flight).
function exchanges(op, name, re) {
  const lines = linesOf(op, name);
  const answers = new Map(lines.filter((l) => l.ev === 'answer').map((l) => [`${l.op}#${l.call}#${l.attempt}`, l]));
  return lines.filter((l) => l.ev === 'send' && re.test(route(l))).map((s) => {
    const a = answers.get(`${s.op}#${s.call}#${s.attempt}`);
    return { send: s, call: s.call, attempt: s.attempt, outcome: !a ? 'none' : a.lost ? 'lost' : a.status };
  });
}
const outcomes = (op, name, re) => exchanges(op, name, re).map((x) => x.outcome);
const writesOf = (op, name) => sendsOf(op, name).filter((s) => !['GET', 'HEAD'].includes(s.method));
const stderrOf = (op, name) => linesOf(op, name).filter((l) => l.ev === 'stderr').map((l) => l.text).join('');
const ifMatch = (s) => s.headers.some(([k]) => k === 'If-Match');
const bare = (r) => r.replace(/[(?].*$/, '');

for (const op of OPERATIONS) {
  test(`every ${op} scenario has a recording, each one well-formed, within its size, and stating its scope`, { skip }, () => {
    kit.assertRecordingsWellFormed(op, { offerless: OFFERLESS });
  });
}

test('--check replays every build, data and verify recording identically', { skip }, (t) => {
  const work = tempDir(t, 'check-build');
  const { status, out } = runner(['--check', ...OPERATIONS.flatMap((op) => ['--operation', op])], { work });
  assert.equal(status, 0, out);
  let count = 0;
  for (const op of OPERATIONS) {
    for (const name of kit.fixtureNames(path.join(ORACLE, op))) {
      assert.match(out, new RegExp(`ok {3}${op}/${name}: identical`));
      count++;
    }
  }
  assert.match(out, new RegExp(`route oracle check: ${count} ok, 0 failed`));
});

test('--check passes for build, data and verify in a copy of the plugin with no git and no scenario module', { skip }, (t) => {
  const { root, copy, runnerPath } = copyPlugin(t);
  for (const op of OPERATIONS) assert.equal(fs.existsSync(path.join(copy, 'scripts', 'tests', 'fixtures', 'route-oracle', op, 'scenarios.js')), false);
  // One of each operation keeps this fast; the full set is replayed by the test above.
  // A recording that still needs a module the switched route deleted fails here (kit.deniedAfterSwitch; none until the switch).
  const deny = deniedAfterSwitch().flatMap((m) => ['--deny', m]);
  const { status, out } = runner(['--check', '--only', 'cold-representative', '--only', 'build-embedded', '--only', 'built-app', ...deny], { work: root, runnerPath });
  assert.equal(status, 0, out);
  assert.match(out, /ok {3}build\/cold-representative: identical/);
  assert.match(out, /ok {3}data\/build-embedded: identical/);
  assert.match(out, /ok {3}verify\/built-app: identical/);
  assert.match(out, /route oracle check: 3 ok, 0 failed/);
});

test('a slow disk does not move an answer: verify replays identically when each async write is held back', { skip }, (t) => {
  // The answers are released at joins of the run's own fs requests and Immediates, not after a count of turns, so a write
  // that takes long beside a read still completes before that read's answer; a turn budget let the answer overtake it.
  const work = tempDir(t, 'check-slow-disk');
  const preload = path.join(work, 'slow-disk.js');
  fs.writeFileSync(preload, kit.SLOW_DISK);
  const { status, out } = runner(['--check', '--operation', 'verify', '--preload', preload], { work });
  assert.equal(status, 0, out);
  assert.match(out, new RegExp(`route oracle check: ${kit.fixtureNames(path.join(ORACLE, 'verify')).length} ok, 0 failed`));
});

// A writer store whose method answers its first read and nothing after it (a host's store backed by a getter, or one that changes): the
// build takes its ports once, before it sends anything (engine/ports/writer.js takeWriterPorts), so the cold build replays identically and
// the method was read once. Before, the entry checked the store and the dashboards step read it again, 44 requests into the build.
// A run that read it other than once ends with another exit code, which the check sees (anything it wrote would be part of the run).
const ONCE_STORE = `'use strict';
const Module = require('node:module');
const load = Module._load;
Module._load = function onceStore(request, parent, ...rest) {
  const loaded = load.call(this, request, parent, ...rest);
  if (!/dashboard-creation-records\\.js$/.test(request) || !parent || !/[\\\\/]sdk-build\\.js$/.test(parent.filename)) return loaded;
  const store = { ...loaded };
  let reads = 0;
  process.on('exit', () => { if (reads !== 1) process.exitCode = 97; });
  Object.defineProperty(store, 'openDashboardCreations', { enumerable: true, get() {
    reads += 1;
    return reads === 1 ? loaded.openDashboardCreations : null;
  } });
  return Object.freeze(store);
};
`;
test('a writer store whose method answers only its first read builds identically: the build takes its ports once', { skip }, (t) => {
  const work = tempDir(t, 'check-once-store');
  const preload = path.join(work, 'once-store.js');
  fs.writeFileSync(preload, ONCE_STORE);
  const { status, out } = runner(['--check', '--only', 'cold-representative', '--preload', preload], { work });
  assert.equal(status, 0, out);
  assert.match(out, /ok {3}build\/cold-representative: identical/);
});

// Each concern a later route must keep is reached by a send in some recording — a recording that lost its send would still
// replay identically against itself, so this is what keeps a re-recording from quietly dropping a concern. Each concern is held
// to its physical evidence (the send, the answer it was recorded against) and to how the build ended, so a re-recording that
// stops short of the write, or reaches it with another answer, fails here.
test('the build recordings reach a themed build, workflow rules, managed creates, Custom APIs and configuration, each with its answers and its end', { skip }, () => {
  const end = (name) => endOf('build', name).status;
  // Themed build: the theme web resource, the app setting that points at it, and both published.
  assert.deepEqual(outcomes('build', 'theme-cold-publish', /^POST \/appsettings$/), [204, 204]);
  assert.ok(sent('build', 'theme-cold-publish', /^POST \/webresourceset$/).length >= 2, 'the icon and the theme web resource');
  assert.ok(sent('build', 'theme-cold-publish', /^POST \/PublishXml$/).length >= 4);
  assert.equal(end('theme-cold-publish'), 0);
  // Workflow rule, new: created through the process API, then activated against the etag it read.
  const CREATE_RULE = /^POST \/workflows\(00000000-0000-0000-0000-000000000000\)\/Microsoft\.Dynamics\.CRM\.CreateProcessWithWfomJson$/;
  const ACTIVATION = /^PATCH \/workflows\(/;
  assert.deepEqual(outcomes('build', 'workflow-rule-new', CREATE_RULE), [200]);
  assert.deepEqual(outcomes('build', 'workflow-rule-new', ACTIVATION), [204]);
  assert.ok(sent('build', 'workflow-rule-new', ACTIVATION).every(ifMatch), 'the activation is conditional');
  assert.equal(end('workflow-rule-new'), 0);
  // The activation refused 412 (the row changed under it): sent once, conditional, and the build ends failed.
  assert.deepEqual(outcomes('build', 'workflow-rule-activation-refused', ACTIVATION), [412]);
  assert.ok(sent('build', 'workflow-rule-activation-refused', ACTIVATION).every(ifMatch));
  assert.equal(end('workflow-rule-activation-refused'), 1);
  // Workflow rule, resumed after a lost activation: read back by id, never created again — and today never re-activated, the
  // build ending pending (an observation, recorded).
  assert.ok(sent('build', 'workflow-rule-resumed', /^GET \/workflows\(/).length > 0);
  assert.equal(sent('build', 'workflow-rule-resumed', /^(POST|PATCH) \/workflows/).length, 0);
  assert.equal(end('workflow-rule-resumed'), 1);
  // A stored activation the service never received: the rebuild sends it, conditional, once — applied (204), or refused 412 again.
  assert.deepEqual(outcomes('build', 'workflow-rule-unsent-resumed', ACTIVATION), [204]);
  assert.ok(sent('build', 'workflow-rule-unsent-resumed', ACTIVATION).every(ifMatch));
  assert.equal(sent('build', 'workflow-rule-unsent-resumed', /^POST \/workflows/).length, 0);
  assert.equal(end('workflow-rule-unsent-resumed'), 0);
  assert.deepEqual(outcomes('build', 'workflow-rule-unsent-refused-again', ACTIVATION), [412]);
  assert.equal(sent('build', 'workflow-rule-unsent-refused-again', /^POST \/workflows/).length, 0);
  assert.match(stderrOf('build', 'workflow-rule-unsent-refused-again'), /managed-settlement-pending/);
  assert.equal(end('workflow-rule-unsent-refused-again'), 1);
  // A business process flow: created Draft, then activated.
  assert.deepEqual(outcomes('build', 'bpf-new', /^POST \/workflows$/), [201]);
  assert.deepEqual(outcomes('build', 'bpf-new', ACTIVATION), [204]);
  assert.equal(end('bpf-new'), 0);
  // Managed creates: a draft view create lost and not sent again (it may have run), so the build stops before the chart; a lost
  // protected value sent again; a managed publish throttled and not sent again; a plain view create lost and adopted from one
  // read of its id, with no second create.
  const VIEW = /^POST \/savedqueries\?/;
  assert.deepEqual(exchanges('build', 'managed-create-retry', VIEW).map((x) => [x.call, x.attempt, x.outcome]), [[1, 1, 'lost']]);
  assert.deepEqual(outcomes('build', 'managed-create-retry', /^POST \/savedqueryvisualizations\?/), []);
  assert.equal(end('managed-create-retry'), 1);
  assert.deepEqual(outcomes('build', 'managed-value-retry', /^POST \/environmentvariablevalues\?/), [201]);
  assert.equal(end('managed-value-retry'), 0);
  // The protected value is ONE request: the publication barrier's pin screen passes it before its single send, answered 201. It
  // carries no solution header — a value is not a solution component — while the control, the same definition created on the
  // configuration route (configuration-reads-retried), carries MSCRM.SolutionUniqueName. The product route records no verdict of
  // the managed create gate (handle, dispatching, answered) or of the workflow effect screen: that a managed create leaves once,
  // sealed and acknowledged, is scripts/tests/gate-managed-create.test.js ("a send handle seals once", and its witness "the real
  // value producer … sends its row sealed and acknowledged"); that every write is screened against the operation's own workflow
  // effect store is scripts/tests/write-root.test.js ("a write connection is screened against …", "… is never made without …").
  const onRequest = (name, re) => linesOf('build', name).filter((l) => ['gate', 'send', 'answer'].includes(l.ev) && re.test(l.op || ''))
    .map((l) => (l.ev === 'gate' ? `${l.gate}:${l.verdict || l.handle}` : l.ev === 'answer' ? `answer:${l.status}` : 'send'));
  const solutionHeader = (x) => x.send.headers.filter(([k]) => k === 'MSCRM.SolutionUniqueName').map(([, , v]) => v);
  assert.deepEqual(onRequest('managed-value-retry', /^POST \S+\/environmentvariablevalues\?\$select=environmentvariablevalueid$/),
    ['pin:pass', 'pin:pass', 'send', 'answer:201']);
  assert.deepEqual(exchanges('build', 'managed-value-retry', /^POST \/environmentvariablevalues\?/).map(solutionHeader), [[]], 'the value bypasses the solution header');
  assert.deepEqual(onRequest('configuration-reads-retried', /^POST \S+\/environmentvariabledefinitions$/), ['pin:pass', 'pin:pass', 'send', 'answer:204']);
  assert.deepEqual(exchanges('build', 'configuration-reads-retried', /^POST \/environmentvariabledefinitions$/).map(solutionHeader), [['ContosoOracleBuild']], 'control: the definition create is solution-bearing');
  assert.deepEqual(outcomes('build', 'managed-publish-throttled', /^POST \/PublishXml$/), [429]);
  assert.equal(end('managed-publish-throttled'), 1);
  assert.deepEqual(exchanges('build', 'view-create-lost-adopted', VIEW).map((x) => [x.attempt, x.outcome]), [[1, 'lost']]);
  assert.match(stderrOf('build', 'view-create-lost-adopted'), /so it was adopted/);
  assert.equal(end('view-create-lost-adopted'), 0);
  // Custom API: created whole as one set; its create lost or throttled stops the build; a rebuild after a lost create (carried
  // out or not) reads the set and stops before any write.
  const CUSTOM_API = /^POST \/customapis\?/;
  assert.deepEqual(outcomes('build', 'custom-api-new', CUSTOM_API), [201]);
  assert.equal(end('custom-api-new'), 0);
  assert.deepEqual(outcomes('build', 'custom-api-lost', CUSTOM_API), ['lost']);
  assert.equal(end('custom-api-lost'), 1);
  assert.deepEqual(outcomes('build', 'custom-api-throttled', CUSTOM_API), [429]);
  assert.equal(end('custom-api-throttled'), 1);
  for (const name of ['custom-api-lost-rerun', 'custom-api-lost-applied-rerun']) {
    assert.ok(sent('build', name, /^GET \/customapis/).length > 0, name);
    assert.deepEqual(writesOf('build', name).map(route), [], name);
    assert.match(stderrOf('build', name), /customApi contoso_calc: .*is not complete/, name);
    assert.equal(end(name), 1, name);
  }
  // Configuration creates: the definition and the connection reference, and a refused definition create sent once, then stopped.
  assert.deepEqual(outcomes('build', 'configuration-reads-retried', /^POST \/environmentvariabledefinitions$/), [204]);
  assert.deepEqual(outcomes('build', 'configuration-reads-retried', /^POST \/connectionreferences$/), [204]);
  assert.equal(end('configuration-reads-retried'), 0);
  for (const status of [401, 429, 500, 503]) {
    const name = `configuration-create-${status}`;
    assert.deepEqual(outcomes('build', name, /^POST \/environmentvariabledefinitions$/), [status], name);
    assert.equal(end(name), 1, name);
  }
  // Configuration updated (the solution version and a definition) and adopted (an existing definition added to the solution).
  assert.deepEqual(outcomes('build', 'configuration-version-update', /^PATCH \/solutions\(/), [204]);
  assert.deepEqual(outcomes('build', 'configuration-version-update', /^PATCH \/environmentvariabledefinitions\(/), [200]);
  assert.equal(end('configuration-version-update'), 0);
  assert.equal(sent('build', 'configuration-adopt-membership', /^POST \/environmentvariabledefinitions/).length, 0);
  const adopted = sent('build', 'configuration-adopt-membership', /^GET \/environmentvariabledefinitions\(/)[0].url.match(/\(([0-9a-f-]{36})\)/)[1];
  assert.ok(exchanges('build', 'configuration-adopt-membership', /^POST \/AddSolutionComponent$/).some((x) => JSON.stringify(x.send.body).includes(adopted) && x.outcome === 200), 'the definition read is added to the solution');
  assert.equal(end('configuration-adopt-membership'), 0);
  // Publication: the final PublishXml throttled, then sent again as the second attempt of the same call.
  const publish = exchanges('build', 'publish-throttled', /^POST \/PublishXml$/);
  const throttled = publish.find((x) => x.outcome === 429);
  assert.ok(throttled);
  assert.deepEqual(publish.filter((x) => x.call === throttled.call).map((x) => [x.attempt, x.outcome]), [[1, 429], [2, 204]]);
  assert.equal(end('publish-throttled'), 0);
});

// The producers no earlier recording reached, each through the build's real entry: a duplicate rule (created with its condition
// and published; an unchanged rerun; a create whose answer was lost), a command-state write on appactions (approval first,
// conditional on the version read, refused 412), a declared web resource (created, reread, and its changed content written
// only under reconcile "declared" with the adoption approval) and a protected Custom API edited in place (a new child, a new
// description) through the managed create set.
test('the build recordings reach duplicate rules, command states, web resource updates, theme edits and protected Custom API edits (root, flat child, child label)', { skip }, () => {
  const end = (name) => endOf('build', name).status;
  // Duplicate rule, new: the rule (created in the solution), then its condition naming it (joined to the solution, component
  // type 4416), then the rule published — in that order.
  const RULE = /^POST \/duplicaterules$/;
  const CONDITION = /^POST \/duplicateruleconditions$/;
  const PUBLISH_RULE = /^POST \/duplicaterules\([0-9a-f-]{36}\)\/Microsoft\.Dynamics\.CRM\.PublishDuplicateRule$/;
  assert.deepEqual(outcomes('build', 'duplicate-rule-new', RULE), [204]);
  assert.deepEqual(outcomes('build', 'duplicate-rule-new', CONDITION), [204]);
  assert.deepEqual(outcomes('build', 'duplicate-rule-new', PUBLISH_RULE), [200]);
  const ruleSteps = writesOf('build', 'duplicate-rule-new').map(route).filter((r) => /duplicaterule/i.test(r)).map(bare);
  assert.deepEqual(ruleSteps, ['POST /duplicaterules', 'POST /duplicateruleconditions', 'POST /duplicaterules']);
  const ruleId = sent('build', 'duplicate-rule-new', PUBLISH_RULE)[0].url.match(/\(([0-9a-f-]{36})\)/)[1];
  assert.ok(JSON.stringify(sent('build', 'duplicate-rule-new', CONDITION)[0].body).includes(ruleId), 'the condition names the rule it was created for');
  assert.ok(sent('build', 'duplicate-rule-new', RULE)[0].headers.some(([k, , v]) => k === 'MSCRM.SolutionUniqueName' && v === 'ContosoOracleBuild'), 'the rule is created in the solution');
  const conditionId = JSON.parse(sent('build', 'duplicate-rule-new', CONDITION)[0].body.text).duplicateruleconditionid;
  assert.ok(exchanges('build', 'duplicate-rule-new', /^POST \/AddSolutionComponent$/).some((x) => x.send.body.text.includes(conditionId) && x.send.body.text.includes('"ComponentType":4416') && x.outcome === 200), 'its condition joins the solution');
  assert.equal(end('duplicate-rule-new'), 0);
  // Unchanged rerun: read, nothing of the rule sent again.
  assert.equal(sent('build', 'duplicate-rule-rerun', /^GET \/duplicaterules/).length > 0, true);
  assert.deepEqual(writesOf('build', 'duplicate-rule-rerun').map(route).filter((r) => /duplicaterule/i.test(r)), []);
  assert.equal(end('duplicate-rule-rerun'), 0);
  // The rule create's answer lost (each read back at the rule's stable id, never a second row):
  //   carried out -> read present, adopted, and the build goes on: the create sent once, then its condition and its publish;
  //   not carried out -> read absent twice, a pause apart, and sent once more;
  //   carried out, the first read lagging -> the second read finds it, and the create is not sent again;
  //   carried out, its read refused -> nothing tells, so the build stops with the unit pending, nothing more sent.
  const LOST_READ = /^GET \/duplicaterules\([0-9a-f-]{36}\)\?\$select=duplicateruleid,name,[^&]*$/;
  assert.deepEqual(outcomes('build', 'duplicate-rule-lost', RULE), ['lost']);
  assert.deepEqual(outcomes('build', 'duplicate-rule-lost', LOST_READ).slice(0, 1), [200]);
  assert.deepEqual(outcomes('build', 'duplicate-rule-lost', CONDITION), [204]);
  assert.deepEqual(outcomes('build', 'duplicate-rule-lost', PUBLISH_RULE), [200]);
  assert.equal(end('duplicate-rule-lost'), 0);
  assert.deepEqual(outcomes('build', 'duplicate-rule-lost-unapplied', RULE), ['lost', 204]);
  assert.deepEqual(outcomes('build', 'duplicate-rule-lost-unapplied', LOST_READ).slice(0, 2), [404, 404]);
  assert.deepEqual(outcomes('build', 'duplicate-rule-lost-unapplied', CONDITION), [204]);
  assert.equal(end('duplicate-rule-lost-unapplied'), 0);
  assert.deepEqual(outcomes('build', 'duplicate-rule-lost-lagging', RULE), ['lost']);
  assert.deepEqual(outcomes('build', 'duplicate-rule-lost-lagging', LOST_READ).slice(0, 2), [404, 200]);
  assert.deepEqual(outcomes('build', 'duplicate-rule-lost-lagging', CONDITION), [204]);
  assert.equal(end('duplicate-rule-lost-lagging'), 0);
  assert.deepEqual(outcomes('build', 'duplicate-rule-lost-unreadable', RULE), ['lost']);
  assert.deepEqual(outcomes('build', 'duplicate-rule-lost-unreadable', LOST_READ), [403]);
  assert.equal(sent('build', 'duplicate-rule-lost-unreadable', CONDITION).length + sent('build', 'duplicate-rule-lost-unreadable', PUBLISH_RULE).length, 0);
  assert.match(stderrOf('build', 'duplicate-rule-lost-unreadable'), /configuration-create-pending/);
  assert.equal(end('duplicate-rule-lost-unreadable'), 1);
  assert.deepEqual(writesOf('build', 'duplicate-rule-lost-rerun').map(route).filter((r) => /duplicaterule/i.test(r)), []);
  assert.equal(end('duplicate-rule-lost-rerun'), 0);
  // Command state: without its approval nothing is written; approved, one PATCH conditional on the version read, then published;
  // unchanged, no PATCH; the row changed after the read (412), sent once and the build ends failed.
  const COMMAND = /^PATCH \/appactions\([0-9a-f-]{36}\)$/;
  assert.deepEqual(writesOf('build', 'command-state-approval-required').map(route), []);
  assert.match(stderrOf('build', 'command-state-approval-required'), /commandStates: 2 approvals needed/);
  assert.equal(end('command-state-approval-required'), 1);
  assert.deepEqual(outcomes('build', 'command-state-new', COMMAND), [204]);
  assert.ok(sent('build', 'command-state-new', COMMAND).every(ifMatch), 'the command-state write is conditional');
  assert.deepEqual(JSON.parse(sent('build', 'command-state-new', COMMAND)[0].body.text), { hidden: true });
  assert.equal(end('command-state-new'), 0);
  assert.equal(sent('build', 'command-state-unchanged', COMMAND).length, 0);
  assert.equal(end('command-state-unchanged'), 0);
  assert.deepEqual(outcomes('build', 'command-state-conflict', COMMAND), [412]);
  assert.ok(sent('build', 'command-state-conflict', COMMAND).every(ifMatch));
  assert.match(stderrOf('build', 'command-state-conflict'), /command-state-version-conflict/);
  assert.equal(end('command-state-conflict'), 1);
  // Declared web resources: created cold (the icon and the script), reused on a rerun with no write; a changed content is left
  // as it is without reconcile "declared"; with it, the dependents read and, approved, the content PATCHed, published, read back.
  const WEB_CREATE = /^POST \/webresourceset$/;
  const WEB_UPDATE = /^PATCH \/webresourceset\([0-9a-f-]{36}\)$/;
  for (const name of ['web-resource-new', 'web-resource-declared-new']) {
    assert.deepEqual(outcomes('build', name, WEB_CREATE), [204, 204], name);
    assert.ok(sent('build', name, WEB_CREATE).some((s) => s.body.text.includes('"name":"contoso_project.js"')), name);
    assert.equal(end(name), 0, name);
  }
  for (const name of ['web-resource-rerun', 'web-resource-changed-unwritten', 'web-resource-declared-rerun']) {
    assert.equal(sent('build', name, /^(POST|PATCH) \/webresourceset/).length, 0, name);
    assert.equal(end(name), 0, name);
  }
  assert.match(stderrOf('build', 'web-resource-changed-unwritten'), /contoso_project\.js: its deployed content differs from the spec's and is left as it is/);
  assert.ok(sent('build', 'web-resource-declared-rerun', /^GET \/RetrieveDependentComponents\(/).length > 0, 'a declared rerun reads the dependents');
  // A saved change nobody published halts the declared update after its saved-layer read, before any content read or write.
  const SAVED_READ = /^GET \/webresourceset\([0-9a-f-]{36}\)\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublished\(\)\?\$select=webresourceid,name,webresourcetype$/;
  assert.equal(sent('build', 'web-resource-declared-pending', SAVED_READ).length, 1);
  for (const name of ['web-resource-declared-rerun', 'web-resource-declared-update']) assert.equal(sent('build', name, SAVED_READ).length, 1, name);
  assert.equal(sent('build', 'web-resource-declared-pending', /^(GET \/webresourceset\([0-9a-f-]{36}\)\?\$select=webresourceid,content|PATCH \/webresourceset|POST \/webresourceset|POST \/PublishXml)/).length, 0);
  assert.equal(end('web-resource-declared-pending'), 1);
  assert.match(stderrOf('build', 'web-resource-declared-pending'), /web-resource-saved-change-pending/);
  // The content write of ONE row, by its id, in order: PATCH (no If-Match — an OBSERVED LIMITATION recorded as today's
  // route sends it, not behaviour a new route must keep) answered 204 → PublishXml naming that id → that id's content read
  // back. `writeChain` returns the line index of each step so the caller can order what follows.
  const writeChain = (name) => {
    const lines = linesOf('build', name);
    const step = (from, re, test) => {
      const i = lines.findIndex((l, k) => k > from && l.ev === 'send' && re.test(route(l)) && (!test || test(l)));
      assert.ok(i > from, `${name}: ${re} after line ${from}`);
      return i;
    };
    const patch = step(0, WEB_UPDATE);
    const id = /webresourceset\(([0-9a-f-]{36})\)/.exec(lines[patch].url)[1];
    assert.equal(ifMatch(lines[patch]), false, `${name}: the PATCH is unconditional (observed limitation)`);
    assert.match(lines[patch].body.text, /^\{"content":"[A-Za-z0-9+/=]+"\}$/, `${name}: the PATCH body is the content alone`);
    assert.deepEqual(outcomes('build', name, WEB_UPDATE), [204], name);
    const publish = step(patch, /^POST \/PublishXml$/, (l) => l.body.text.includes(`<webresource>${id}</webresource>`));
    const readBack = step(publish, new RegExp(`^GET /webresourceset\\(${id}\\)\\?\\$select=content$`));
    const answered = (i) => lines.find((l) => l.ev === 'answer' && l.op === lines[i].op && l.call === lines[i].call && l.attempt === lines[i].attempt).status;
    assert.deepEqual([answered(publish), answered(readBack)], [204, 200], `${name}: published and read back`);
    // Nothing else is written to the web resource between the PATCH and its read-back.
    assert.equal(lines.slice(patch + 1, readBack).filter((l) => l.ev === 'send' && /webresourceset/.test(l.url) && l.method !== 'GET').length, 0);
    return { lines, id, patch, publish, readBack };
  };
  const declared = writeChain('web-resource-declared-update');
  assert.ok(declared.lines.findIndex((l) => l.ev === 'send' && /^GET \/RetrieveDependentComponents\(/.test(route(l))) < declared.patch, 'the dependents are read before the write');
  // An ordinary web resource whose first write was sent but whose publication was refused keeps a durable receipt of the row's
  // id; the rebuild (content changed in the spec) rewrites THAT id — never a second create — and clears the receipt once the
  // published content reads back and the row is in the solution.
  const RECEIPT = /\/\.maker-workspace\/web-resource-unconfirmed\.[0-9a-f]{64}\.json$/;
  const receiptIn = linesOf('build', 'web-resource-receipt-rewrite')[0].inputs.files.find((x) => RECEIPT.test(x.path));
  assert.ok(receiptIn, 'the rerun starts from the durable receipt');
  const recordedId = JSON.parse(receiptIn.text).webResources['contoso_project.js'];
  const rewrite = writeChain('web-resource-receipt-rewrite');
  assert.equal(rewrite.id, recordedId, 'the PATCH names the recorded id');
  const nameCheck = rewrite.lines.findIndex((l) => l.ev === 'send' && l.method === 'GET' && l.url.includes(`/webresourceset(${recordedId})?$select=name`));
  assert.ok(nameCheck >= 0 && nameCheck < rewrite.patch, 'the recorded row is read by id before it is written');
  const member = rewrite.lines.findIndex((l, k) => k > rewrite.readBack && l.ev === 'send' && /^POST \/AddSolutionComponent$/.test(route(l)) && l.body.text.includes(`"ComponentId":"${recordedId}","ComponentType":61`));
  const cleared = rewrite.lines.findIndex((l) => l.ev === 'mark' && l.op === 'unlinkSync' && RECEIPT.test(l.path));
  assert.ok(member > rewrite.readBack && cleared > member, 'read back < joined to the solution < receipt cleared');
  assert.equal(sent('build', 'web-resource-receipt-rewrite', WEB_CREATE).filter((x) => x.body.text.includes('"name":"contoso_project.js"')).length, 0, 'no second create');
  assert.equal(end('web-resource-receipt-rewrite'), 0);
  assert.equal(end('web-resource-declared-update'), 0);
  // A protected Custom API edited in place, each change ONE request the publication barrier's pin screen passes before its single
  // send: a new request parameter created and joined to the solution; a new description PATCHed, conditional on the version read.
  // The managed create gate's own verdicts (handle, dispatching, answered) are not events of the product route; that such a change
  // leaves once, sealed and acknowledged, is scripts/tests/gate-managed-create.test.js ("a send handle seals once").
  const screened = (name, re) => linesOf('build', name).filter((l) => ['gate', 'send', 'answer'].includes(l.ev) && re.test(route({ method: (l.op || '').split(' ')[0], url: (l.op || '').replace(/^\S+ /, '') })))
    .map((l) => (l.ev === 'gate' ? `${l.gate}:${l.verdict}` : l.ev === 'answer' ? `answer:${l.status}` : 'send'));
  const CHILD = /^POST \/customapirequestparameters\?/;
  assert.deepEqual(outcomes('build', 'custom-api-child-added', CHILD), [201]);
  assert.match(sent('build', 'custom-api-child-added', CHILD)[0].body.text, /"uniquename":"B"/);
  assert.equal(sent('build', 'custom-api-child-added', /^POST \/(customapis|\$batch)/).length, 0, 'the API itself is not created again');
  assert.deepEqual(screened('custom-api-child-added', CHILD), ['pin:pass', 'pin:pass', 'send', 'answer:201']);
  assert.equal(end('custom-api-child-added'), 0);
  const DESCRIBED = /^PATCH \/customapis\([0-9a-f-]{36}\)\?/;
  assert.deepEqual(outcomes('build', 'custom-api-described', DESCRIBED), [200]);
  assert.ok(sent('build', 'custom-api-described', DESCRIBED).every(ifMatch));
  assert.match(sent('build', 'custom-api-described', DESCRIBED)[0].body.text, /Calculates R from A/);
  assert.deepEqual(screened('custom-api-described', DESCRIBED), ['pin:pass', 'pin:pass', 'send', 'answer:200']);
  assert.equal(end('custom-api-described'), 0);
  // A new response property, created alone (flat, bound to the API) and joined; a request parameter's label alone PATCHed,
  // conditional on that child's version — neither sent as a change set.
  const RESPONSE = /^POST \/customapiresponseproperties\?/;
  assert.deepEqual(outcomes('build', 'custom-api-response-added', RESPONSE), [201]);
  assert.match(sent('build', 'custom-api-response-added', RESPONSE)[0].body.text, /"CustomAPIId@odata\.bind":"\/customapis\([0-9a-f-]{36}\)"/);
  assert.deepEqual(screened('custom-api-response-added', RESPONSE), ['pin:pass', 'pin:pass', 'send', 'answer:201']);
  const responseId = JSON.parse(sent('build', 'custom-api-response-added', RESPONSE)[0].body.text).customapiresponsepropertyid;
  assert.ok(exchanges('build', 'custom-api-response-added', /^POST \/AddSolutionComponent$/).some((x) => x.send.body.text.includes(responseId) && x.outcome === 200), 'the new response property joins the solution');
  assert.equal(end('custom-api-response-added'), 0);
  const LABEL = /^PATCH \/customapirequestparameters\([0-9a-f-]{36}\)\?/;
  assert.deepEqual(outcomes('build', 'custom-api-child-described', LABEL), [200]);
  assert.ok(sent('build', 'custom-api-child-described', LABEL).every(ifMatch));
  assert.deepEqual(Object.keys(JSON.parse(sent('build', 'custom-api-child-described', LABEL)[0].body.text)), ['description']);
  assert.equal(sent('build', 'custom-api-child-described', /^(PATCH|POST) \/(customapis|\$batch|customapiresponseproperties)/).length, 0, 'the child label alone');
  assert.deepEqual(screened('custom-api-child-described', LABEL), ['pin:pass', 'pin:pass', 'send', 'answer:200']);
  assert.equal(end('custom-api-child-described'), 0);
  // The app theme changed: the new theme's version web resource created and published, then the app's setting row rewritten,
  // conditional on the version read; removed: only that row deleted, conditionally; the rewrite refused 412: sent once, the
  // app's publication not handed over, and the build ends failed.
  const SETTING = /^(PATCH|DELETE) \/appsettings\([0-9a-f-]{36}\)$/;
  const themeSteps = writesOf('build', 'theme-changed').map((s) => bare(route(s)));
  assert.deepEqual(themeSteps.slice(0, 4), ['POST /PublishXml', 'POST /webresourceset', 'POST /PublishXml', 'PATCH /appsettings']);
  assert.deepEqual(outcomes('build', 'theme-changed', SETTING), [204]);
  assert.ok(sent('build', 'theme-changed', SETTING).every(ifMatch), 'the theme rewrite is conditional');
  assert.equal(end('theme-changed'), 0);
  assert.deepEqual(sent('build', 'theme-removed', SETTING).map((s) => s.method), ['DELETE']);
  assert.ok(sent('build', 'theme-removed', SETTING).every(ifMatch), 'the theme removal is conditional');
  assert.equal(sent('build', 'theme-removed', /^POST \/webresourceset$/).length, 0);
  assert.equal(end('theme-removed'), 0);
  assert.deepEqual(outcomes('build', 'theme-change-refused', SETTING), [412]);
  assert.equal(sent('build', 'theme-change-refused', /^POST \/AddAppComponents$/).length, 0);
  assert.match(stderrOf('build', 'theme-change-refused'), /app\.theme: the app theme was not completed \(VERSION_CONFLICT\)/);
  assert.equal(end('theme-change-refused'), 1);
});

// Reach markers: which producer branch a recording reached. One id scheme with the unit-level pins (build-reach.js:
// `<family>.<operation>[.<branch>]`). A marker is proved by ONE causal exchange in its recording (build-reach.js `exchangeOf`):
// a typed witness — the producer scope the send went out in, or the send's own frames, or, for a refusal, the scope's halt and
// quarantine — paired with the exact send and its answer; the producer's file:line must be the witness's file and its source
// line must match `code`, so a compiler, classifier, constant or wrapper cannot stand in for the sender. A `wire` marker names
// no producer: its send is a push the engine route dispatches through the run's own transport, whose frames and scopes name no
// producer file, so it is the one send on the wire that matches, with its answer and outcome. Who may send it at all is the
// engine's rule that a write with no ticket of the run is refused unsent (build-root-shared-workspace.test.js, "unbound and
// frozen") and the engine's layer and
// import ratchets; that a managed create is sent once, sealed and acknowledged, is the managed create gate's own suite
// (scripts/tests/gate-managed-create.test.js). `ifMatch` adds the send's header, `absent` routes never sent.
// What the data stage never sends, though its spec declares an app theme: no app, site map, theme setting, web resource or publish.
const DATA_STAGE_ABSENT = [/^POST \/appmodules/, /^(POST|PATCH) \/sitemaps/, /^(POST|PATCH|DELETE) \/appsettings/, /^(POST|PATCH) \/webresourceset/, /^POST \/PublishXml$/, /^POST \/AddAppComponents$/, /^(POST|PATCH) \/systemforms/];
const RULE_PUBLISH = /^POST \/duplicaterules\([0-9a-f-]{36}\)\/Microsoft\.Dynamics\.CRM\.PublishDuplicateRule$/;
// The views phase's existence read of the declared view, the read whose 503s halt the first attempt of whole-build-retry. The
// product route keys a send by the href its URL parse handed Node, which percent-encodes the apostrophes of a raw `$filter`.
const VIEW_LOOKUP = /^GET \/savedqueries\?\$select=savedqueryid&\$filter=returnedtypecode%20eq%20%27contoso_project%27%20and%20name%20eq%20/;
const REACH = [
  { id: 'configuration.writer.rule-create', scenario: 'build/duplicate-rule-new', witness: { wire: true }, send: /^POST \/duplicaterules$/, outcome: 204, absent: [/^POST \/\$batch$/] },
  { id: 'configuration.writer.condition-create', scenario: 'build/duplicate-rule-new', witness: { wire: true }, send: /^POST \/duplicateruleconditions$/, outcome: 204 },
  { id: 'configuration.writer.rule-publication', scenario: 'build/duplicate-rule-new', witness: { wire: true }, send: RULE_PUBLISH, outcome: 200, body: /^\{\}$/ },
  { id: 'configuration.protected.rule-deep-insert', scenario: 'build/duplicate-rule-protected-new', witness: { wire: true }, send: /^POST \/duplicaterules$/, outcome: 204, body: /"DuplicateRule_DuplicateRuleConditions":\[\{/, absent: [/^POST \/duplicateruleconditions$/] },
  { id: 'configuration.protected.rule-publication', scenario: 'build/duplicate-rule-protected-new', witness: { wire: true }, send: RULE_PUBLISH, outcome: 200 },
  { id: 'configuration.protected.value-retry', scenario: 'build/managed-value-retry', witness: { wire: true }, send: /^POST \/environmentvariablevalues\?\$select=environmentvariablevalueid$/, outcome: 201, absent: [/^POST \/environmentvariabledefinitions(?:\?|$)/] },
  { id: 'configuration.writer.api-create', scenario: 'build/custom-api-flat-new', witness: { wire: true }, send: /^POST \/customapis$/, outcome: 204 },
  { id: 'configuration.writer.api-request-child', scenario: 'build/custom-api-flat-new', witness: { wire: true }, send: /^POST \/customapirequestparameters$/, outcome: 204, body: /"CustomAPIId@odata\.bind":"\/customapis\(/ },
  { id: 'configuration.writer.api-response-child', scenario: 'build/custom-api-flat-new', witness: { wire: true }, send: /^POST \/customapiresponseproperties$/, outcome: 204, body: /"CustomAPIId@odata\.bind":"\/customapis\(/ },
  { id: 'configuration.protected.api-edit', scenario: 'build/custom-api-described', witness: { wire: true }, send: /^PATCH \/customapis\([0-9a-f-]{36}\)\?/, outcome: 200, ifMatch: true, absent: [/^POST \/\$batch$/] },
  { id: 'configuration.protected.child-label-edit', scenario: 'build/custom-api-child-described', witness: { wire: true }, send: /^PATCH \/customapirequestparameters\([0-9a-f-]{36}\)\?/, outcome: 200, ifMatch: true, body: /^\{"description":"The first operand"\}$/, absent: [/^POST \/\$batch$/, /^PATCH \/customapis\(/] },
  { id: 'configuration.protected.child-request-add', scenario: 'build/custom-api-child-added', witness: { wire: true }, send: /^POST \/customapirequestparameters\?/, outcome: 201, absent: [/^POST \/\$batch$/] },
  { id: 'configuration.protected.child-response-add', scenario: 'build/custom-api-response-added', witness: { wire: true }, send: /^POST \/customapiresponseproperties\?/, outcome: 201, absent: [/^POST \/\$batch$/] },
  { id: 'configuration.protected.bound-batch', scenario: 'build/custom-api-edited-widened', witness: { wire: true }, send: /^POST \/\$batch$/, outcome: 200, body: /PATCH https:\/\/contoso\.crm\.dynamics\.com\/api\/data\/v9\.0\/customapis\([0-9a-f-]{36}\)\?\$select=customapiid HTTP\/1\.1\r\n[^]*?If-Match: W\/"\d+"\r\n[^]*?POST https:\/\/contoso\.crm\.dynamics\.com\/api\/data\/v9\.0\/customapirequestparameters\?\$select=customapirequestparameterid HTTP\/1\.1\r\n[^]*?"CustomAPIId@odata\.bind":"\/customapis\(/, absent: [/^PATCH \/customapis\(/, /^POST \/customapirequestparameters/] },
  { id: 'configuration.protected.bound-batch-membership', scenario: 'build/custom-api-edited-widened', witness: { wire: true }, send: /^POST \/AddSolutionComponent$/, outcome: 200, body: /"ComponentType":10134,"SolutionUniqueName":"ContosoOracleBuild"/ },
  { id: 'configuration.protected.membership', scenario: 'build/custom-api-response-added', witness: { wire: true }, send: /^POST \/AddSolutionComponent$/, outcome: 200, body: /"ComponentType":\d+,"SolutionUniqueName":"ContosoOracleBuild"/ },
  { id: 'command-state.patch.applied', scenario: 'build/command-state-new', witness: { wire: true }, send: /^PATCH \/appactions\([0-9a-f-]{36}\)$/, outcome: 204, ifMatch: true },
  { id: 'command-state.patch.version-conflict', scenario: 'build/command-state-conflict', witness: { wire: true }, send: /^PATCH \/appactions\([0-9a-f-]{36}\)$/, outcome: 412, ifMatch: true },
  { id: 'theme.apply.setting-patch', producer: 'engine/features/app/app-theme.js:349', code: /sdk\.setAppTheme\(appId, plan\.theme/, scenario: 'build/theme-changed', witness: { scope: { at: 'sdk.setAppTheme', by: ['engine/features/app/app-theme.js#', 'engine/features/app/app-theme.js#applyAppTheme'] } }, send: /^PATCH \/appsettings\([0-9a-f-]{36}\)$/, outcome: 204, ifMatch: true },
  { id: 'theme.apply.setting-delete', producer: 'engine/features/app/app-theme.js:353', code: /sdk\.setAppTheme\(appId, null/, scenario: 'build/theme-removed', witness: { scope: { at: 'sdk.setAppTheme', by: ['engine/features/app/app-theme.js#', 'engine/features/app/app-theme.js#applyAppTheme'] } }, send: /^DELETE \/appsettings\([0-9a-f-]{36}\)$/, outcome: 204, ifMatch: true, absent: [/^POST \/webresourceset$/] },
  { id: 'theme.apply.version-conflict', producer: 'engine/features/app/app-theme.js:349', code: /sdk\.setAppTheme\(appId, plan\.theme/, scenario: 'build/theme-change-refused', witness: { scope: { at: 'sdk.setAppTheme', by: ['engine/features/app/app-theme.js#', 'engine/features/app/app-theme.js#applyAppTheme'], threw: 'VERSION_CONFLICT' } }, send: /^PATCH \/appsettings\([0-9a-f-]{36}\)$/, outcome: 412, ifMatch: true, absent: [/^POST \/AddAppComponents$/] },
  { id: 'web-resource.declared.create', producer: 'engine/features/web-resources/web-resource-reconcile.js:502', code: /sdk\.createWebResource\(/, scenario: 'build/web-resource-declared-new', witness: { scope: { at: 'sdk.createWebResource', by: ['engine/features/web-resources/web-resource-reconcile.js#'] } }, send: /^POST \/webresourceset$/, outcome: 204 },
  { id: 'web-resource.declared.update', producer: 'engine/features/web-resources/web-resource-reconcile.js:472', code: /sdk\.updateWebResource\(plan\.id/, scenario: 'build/web-resource-declared-update', witness: { scope: { at: 'sdk.updateWebResource', by: ['engine/features/web-resources/web-resource-reconcile.js#applyWebResourceUpdate'] } }, send: /^PATCH \/webresourceset\([0-9a-f-]{36}\)$/, outcome: 204, body: /^\{"content":"/, ifMatch: false },
  { id: 'web-resource.ordinary.create', producer: 'engine/build/writer/web-resource-writes.js:108', code: /provision\.createWebResource\(options\)/, scenario: 'build/web-resource-new', witness: { scope: { at: 'sdk.createWebResource', by: ['engine/build/writer/web-resource-writes.js#writeOwnedWebResource', 'engine/build/writer/web-resources.js#webResourcesPhase'] } }, send: /^POST \/webresourceset$/, outcome: 204 },
  { id: 'web-resource.ordinary.receipt-update', producer: 'engine/build/writer/web-resource-writes.js:90', code: /provision\.updateWebResource\(recordedId/, scenario: 'build/web-resource-receipt-rewrite', witness: { scope: { at: 'sdk.updateWebResource', by: ['engine/build/writer/web-resource-writes.js#writeOwnedWebResource', 'engine/build/writer/web-resources.js#webResourcesPhase'] } }, send: /^PATCH \/webresourceset\([0-9a-f-]{36}\)$/, outcome: 204, body: /^\{"content":"/, ifMatch: false },
  { id: 'dashboard.settle.receipted-create', scenario: 'build/dashboard-declared-published', witness: { wire: true }, send: /^POST \/systemforms\?/, outcome: 201 },
  { id: 'dashboard.settle.unsent-copy-refused', producer: 'engine/features/dashboards/dashboard-reconcile.js:1021', code: /throw stop\('create-completion-required'/, scenario: 'build/dashboard-declared-unacknowledged-rerun', witness: { halt: 'create-completion-required', scope: { at: 'scripts/host/dashboard-reconcile.js#settleDeclaredDashboard' } }, absent: [/^POST \/systemforms/, /^PATCH \/systemforms/] },
  { id: 'publish.managed-scope.table', producer: 'engine/managed/managed-scope-publisher.js:122', code: /publishTablesXml\(client, \[table\]/, scenario: 'build/form-declared-published', witness: { scope: { at: 'engine/managed/managed-scope-publisher.js#createManagedTablePublisher.flush' } }, send: /^POST \/PublishXml$/, count: 2, outcome: 204, body: /<entities><entity>contoso_project<\/entity><\/entities>/ },
  { id: 'form.declared.layout-edit', producer: 'engine/features/forms/form-layout-reconcile.js:1928', code: /return pushChecked\(sdk, ARTIFACT, formId\)/, scenario: 'build/form-declared-edited', witness: { scope: { at: 'sdk.pushArtifact', by: ['engine/features/forms/form-layout-reconcile.js#sendUpdate', 'engine/features/forms/form-layout-reconcile.js#reconcileDeclaredForm'] } }, send: /^PATCH \/systemforms\([0-9a-f-]{36}\)\?/, outcome: 200, ifMatch: true, body: /datafieldname=\\"contoso_note\\"/, absent: [/^POST \/systemforms/] },
  { id: 'configuration.data-stage.definition-create', scenario: 'data/stage-protected-configuration', witness: { wire: true }, send: /^POST \/environmentvariabledefinitions\?/, outcome: 201 },
  { id: 'configuration.data-stage.value-create', scenario: 'data/stage-protected-configuration', witness: { wire: true }, send: /^POST \/environmentvariablevalues\?/, outcome: 201, body: /"value":"https:\/\/value\.contoso\.example"/, absent: DATA_STAGE_ABSENT },
  { id: 'page.backend.create', producer: 'engine/features/app/genpage-backend.js:986', code: /^      async create\(args = \{\}\) \{$/, scenario: 'build/page-new', witness: { scope: { at: 'engine/features/app/genpage-backend.js#makeGenpageSdk.create', by: ['engine/build/writer/pages-create.js#createPage', 'engine/build/writer/pages.js#pagesPhase'] } }, send: /^POST \/\$batch$/, outcome: 200, body: /^POST https:\/\/contoso\.crm\.dynamics\.com\/api\/data\/v9\.0\/uxagentprojects /m },
  { id: 'page.backend.create-publish', producer: 'engine/features/app/genpage-backend.js:986', code: /^      async create\(args = \{\}\) \{$/, scenario: 'build/page-new', witness: { scope: { at: 'engine/features/app/genpage-backend.js#makeGenpageSdk.create', by: ['engine/build/writer/pages-create.js#createPage', 'engine/build/writer/pages.js#pagesPhase'] } }, send: /^POST \/PublishXml$/, outcome: 204, body: /<uxagentprojects><uxagentproject>dec0de00-/ },
  { id: 'page.backend.update', producer: 'engine/features/app/genpage-backend.js:1195', code: /^      async update\(pageId, args = \{\}\) \{$/, scenario: 'build/page-changed', witness: { scope: { at: 'engine/features/app/genpage-backend.js#makeGenpageSdk.update', by: ['engine/features/tables/entity-provision.js#run', 'engine/build/writer/pages.js#pagesPhase'] } }, send: /^POST \/\$batch$/, outcome: 200, body: /Overview, edited/, absent: [/^POST \/appmodules/] },
  { id: 'page.backend.update-unchanged', producer: 'engine/features/app/genpage-backend.js:1195', code: /^      async update\(pageId, args = \{\}\) \{$/, scenario: 'build/page-unchanged', witness: { scope: { at: 'engine/features/app/genpage-backend.js#makeGenpageSdk.update', by: ['engine/features/tables/entity-provision.js#run', 'engine/build/writer/pages.js#pagesPhase'] } }, send: /^GET \/uxagentprojects\([0-9a-f-]{36}\)\?/, outcome: 200, absent: [/^POST \/\$batch$/, /^POST \/appmodules/] },
  { id: 'page.verify.implicit-existence', producer: 'engine/features/app/genpage-backend.js:910', code: /^      enumerateEnv\(\) \{$/, scenario: 'build/page-new', witness: { scope: { at: 'engine/features/app/genpage-backend.js#makeGenpageSdk.enumerateEnv', by: ['engine/verify/verify-reader.js#existenceIds', 'scripts/host/verify-spec.js#'] } }, send: /^GET \/uxagentprojects\?\$select=uxagentprojectid%2Cname/, outcome: 200 },
  { id: 'verify.data-stage.deployed-table', producer: 'engine/verify/verify-reader.js:132', code: /findColumns: async \(logical\) => sdk\.findColumns\(logical\)/, scenario: 'data/stage-verify',
    witness: { scope: { at: 'sdk.findColumns', by: ['engine/verify/verify-reader.js#findColumns', 'scripts/host/verify-spec.js#'] } },
    send: /^GET \/EntityDefinitions\(LogicalName='contoso_project'\)\/Attributes\b/, outcome: 200 },
  { id: 'verify.translation.inline', scenario: 'verify/build-captions-inline', witness: { wire: true }, send: /^POST \/solutions\/Microsoft\.Dynamics\.CRM\.ExportTranslation$/, outcome: 200, body: /^\{"SolutionName":"ContosoOracleBuild"\}$/ },
  { id: 'verify.translation.export', producer: 'engine/verify/translation-labels.js:386', code: /client\.post\(EXPORT_ACTION, \{ SolutionName: name \}\)/, scenario: 'verify/captions-exported', witness: { frames: ['engine/verify/translation-labels.js#readTranslationLabels', 'engine/verify/verify-reader.js#translationLabels'] }, send: /^POST \/solutions\/Microsoft\.Dynamics\.CRM\.ExportTranslation$/, outcome: 200, body: /^\{"SolutionName":"ContosoOracleBuild"\}$/ },
  // Producers whose one trace is their own words. The whole-build retry prints and waits, then runs every phase again and
  // re-sends the read that failed; an unproved workflow effect whose declaration is gone stops the build with nothing read or
  // written for the rule, and a legacy (unreconciled) rule over that effect is skipped by the phase before any request.
  { id: 'build.attempt.transient-retry', producer: 'engine/build/apply-body.js:371', code: /retrying \(attempt \$\{retriesUsed\}\/\$\{maxRetries\}\)/, scenario: 'build/whole-build-retry', witness: { printed: { words: ' — retrying (attempt ', text: /^\n⟳ transient error in views — retrying \(attempt 1\/3\) after \d+ms/, cause: VIEW_LOOKUP, causeOutcome: 503 } }, send: VIEW_LOOKUP, outcome: 200 },
  { id: 'workflow.undeclared.pending-stop', producer: 'engine/build/writer/run-artifacts.js:419', code: /is still waiting to be proved, and the spec no longer declares it/, scenario: 'build/workflow-rule-undeclared-pending', witness: { printed: { words: 'is still waiting to be proved, and the spec no longer declares it, so this run did not finish it', text: /declared business rule "contoso_project\/Hide notes when closed"/ } }, absent: [/^\w+ \/workflows/] },
  { id: 'workflow.legacy.fenced-skip', producer: 'engine/build/writer/business-rules.js:409', code: /runner\.skip\('business-rules'/, scenario: 'build/workflow-rule-legacy-fenced', witness: { printed: { words: '(not read, created or changed: declared rule "', text: /business rule "Hide notes when closed" on contoso_project \(not read, created or changed: declared rule "contoso_project\/Hide notes when closed"/ } }, absent: [/^\w+ \/workflows/] },
];
const PLUGIN = path.join(__dirname, '..', '..');
const sourceOf = (file) => fs.readFileSync(path.join(PLUGIN, file), 'utf8');

// The marker's exchange, plus its header and absent routes; throws on the first that does not hold.
function proveMarker(m) {
  const [op, name] = m.scenario.split('/');
  const lines = linesOf(op, name);
  const xs = reach.exchangeOf(lines, m, { source: sourceOf });
  if (m.witness.halt) {
    for (const re of m.absent || []) assert.equal(sent(op, name, re).length, 0, `${m.id}: ${re} never sent`);
    return xs;
  }
  for (const x of xs) {
    if (m.ifMatch !== undefined) assert.equal(ifMatch(x.send), m.ifMatch, `${m.id}: If-Match ${m.ifMatch}`);
  }
  for (const re of m.absent || []) assert.equal(sent(op, name, re).length, 0, `${m.id}: ${re} never sent`);
  return xs;
}

test('every reach marker is one causal exchange of its producer in its recording', { skip }, () => {
  assert.equal(new Set(REACH.map((m) => m.id)).size, REACH.length, 'marker ids are unique');
  for (const m of REACH) proveMarker(m);
});

// Negative controls: the marker test must go red when a marker names the wrong producer, seam, scenario or count. A wire marker
// names no producer (its sender is the run's own transport), so one that names one fails, and its exchange is still exactly one
// send of its route, answered as declared.
test('a reach marker that names the wrong producer or witness fails', { skip }, () => {
  const marker = (id) => REACH.find((m) => m.id === id);
  const publication = marker('configuration.protected.rule-publication');
  assert.throws(() => proveMarker({ ...publication, producer: 'scripts/sdk-build.js:1', code: /./ }), /a wire witness names no producer/);
  assert.throws(() => proveMarker({ ...publication, outcome: 204 }), /answered 200, not 204/);
  assert.throws(() => proveMarker({ ...marker('configuration.protected.child-request-add'), count: 2 }), /1 witnessed sends/);
  // The refusal is witnessed by its halt, not by a read that follows it.
  assert.throws(() => proveMarker({ ...marker('dashboard.settle.unsent-copy-refused'), witness: { halt: 'dashboard-rejected', scope: { at: 'scripts/host/dashboard-reconcile.js#settleDeclaredDashboard' } } }), /did not throw dashboard-rejected/);
  // The ordinary receipt rewrite is not the declared update, and the icon's create is not the declared create.
  assert.throws(() => proveMarker({ ...marker('web-resource.ordinary.receipt-update'), scenario: 'build/web-resource-declared-update' }), /0 witnessed sends/);
  assert.throws(() => proveMarker({ ...marker('web-resource.declared.create'), count: 2 }), /1 witnessed sends/);
  // An anonymous frame is matched by its file, never by its empty name alone: the create's stack holds anonymous frames of other
  // files (engine/managed/create.js, engine/contract/declared-reconcile.js), but none of web-resource-content.js, so naming that
  // file's anonymous frame after the producer's witnesses nothing. Another file's anonymous frame in the producer's place is refused
  // before any send is counted.
  const declaredCreate = marker('web-resource.declared.create');
  const anonymousBy = (by) => ({ ...declaredCreate, witness: { scope: { ...declaredCreate.witness.scope, by } } });
  assert.throws(() => proveMarker(anonymousBy([declaredCreate.witness.scope.by[0], 'engine/features/web-resources/web-resource-content.js#'])), /0 witnessed sends/);
  assert.throws(() => proveMarker(anonymousBy(['engine/build/writer/web-resource-writes.js#'])), /the witness is in engine\/build\/writer\/web-resource-writes\.js, not the producer/);
  // The form edit is the update branch, not the create.
  const formEdit = marker('form.declared.layout-edit');
  assert.throws(() => proveMarker({ ...formEdit, witness: { scope: { ...formEdit.witness.scope, by: ['engine/features/forms/form-layout-reconcile.js#sendCreate'] } } }), /0 witnessed sends/);
  // The change set's membership is the new child's, not the API's: an edit with no new child adds no member.
  assert.throws(() => proveMarker({ ...marker('configuration.protected.bound-batch-membership'), scenario: 'build/custom-api-described' }), /0 witnessed sends/);
  // A part moved out of a split (engine/verify/translation-labels.js, cut from host/translation-labels.js) matches its folded frame by
  // its function, not by its file alone.
  const exported = marker('verify.translation.export');
  assert.throws(() => proveMarker({ ...exported, witness: { frames: ['engine/verify/translation-labels.js#parseTranslationWorkbook', exported.witness.frames[1]] } }), /0 witnessed sends/);
  assert.throws(() => reach.reachId('C.configuration-create-writer.flat-rule-and-condition'), /is not <family>/);
  // A changed page is the backend's update, not a second create; the build's own page list is not the verify's existence read.
  assert.throws(() => proveMarker({ ...marker('page.backend.create'), scenario: 'build/page-changed' }), /0 witnessed sends/);
  // While folding, a split module's halves read alike in a recording ('<split:scripts/host/genpage-sdk.js>'): the scope's function
  // still tells the create from the update, and the producer's own source line tells the half that holds it from the other.
  const pageCreate = marker('page.backend.create');
  assert.throws(() => proveMarker({ ...pageCreate, witness: { scope: { ...pageCreate.witness.scope, at: 'engine/features/app/genpage-backend.js#makeGenpageSdk.update' } } }), /0 witnessed sends/);
  assert.throws(() => proveMarker({ ...pageCreate, producer: 'engine/features/app/genpage-sdk.js:974', witness: { scope: { ...pageCreate.witness.scope, at: 'engine/features/app/genpage-sdk.js#makeGenpageSdk.create' } } }), /is not/);
  // While folding, a recorded frame of the facade the writer was cut out of matches a part's frame by the function's name: the part the
  // marker names must declare that function itself, so a frame naming the wrong part fails.
  assert.throws(() => proveMarker({ ...pageCreate, witness: { scope: { ...pageCreate.witness.scope, by: ['engine/build/writer/views.js#createPage', 'engine/build/writer/dashboards.js#pagesPhase'] } } }), /0 witnessed sends/);
  assert.throws(() => proveMarker({ ...marker('page.verify.implicit-existence'), witness: { scope: { at: 'engine/features/app/genpage-backend.js#makeGenpageSdk.enumerateEnv', by: ['engine/verify/verify-reader.js#existenceIds', 'engine/build/writer/pages.js#pagesPhase'] } } }), /0 witnessed sends/);
  // A printed witness is the producer's own words: the retry line is not the per-request retry of the HTTP client, the retry is
  // caused by the view read's last 503 (not a write's), the undeclared stop is not the legacy phase's skip, and the legacy skip
  // is the rule's, not the flow's.
  const retry = marker('build.attempt.transient-retry');
  assert.throws(() => proveMarker({ ...retry, producer: 'engine/build/apply-body.js:370', code: /./ }), /does not print/);
  assert.throws(() => proveMarker({ ...retry, witness: { printed: { ...retry.witness.printed, cause: /^POST \/savedqueries/ } } }), /last answer before it is not of/);
  assert.throws(() => proveMarker({ ...retry, witness: { printed: { ...retry.witness.printed, causeOutcome: 500 } } }), /answered 503, not 500/);
  assert.throws(() => proveMarker({ ...retry, scenario: 'build/cold-representative' }), /0 stderr writes hold/);
  assert.throws(() => proveMarker({ ...marker('workflow.undeclared.pending-stop'), producer: 'engine/build/writer/business-rules.js:409', code: /runner\.skip\('business-rules'/ }), /does not print/);
  assert.throws(() => proveMarker({ ...marker('workflow.legacy.fenced-skip'), scenario: 'build/workflow-rule-undeclared-pending' }), /0 stderr writes hold/);
  assert.throws(() => proveMarker({ ...marker('workflow.legacy.fenced-skip'), producer: 'engine/build/writer/business-process-flows.js:258', code: /runner\.skip\('business-process-flows'/ }), /does not print/);
});

// A page-only app through the build's real entry, three runs over one organisation: the cold build takes the page-first route (the
// page is created and published before the app that shows it), the rerun over unchanged source sends no page write, and the rerun
// over an edited source updates the same page. None passes `--verify`: every run's verify is the one the build owes a page it
// applied, and it reads the environment's pages (page.verify.implicit-existence) and passes.
test('a page build creates, keeps and updates its page through the page backend, and verifies it without --verify', { skip }, () => {
  for (const name of ['page-new', 'page-unchanged', 'page-changed']) {
    assert.ok(!linesOf('build', name)[0].inputs.argv.includes('--verify'), `${name}: no --verify`);
    assert.match(stderrOf('build', name), /✓ verify PASS \(2\/2 present\)/);
    assert.equal(endOf('build', name).status, 0);
  }
  const marker = (id) => REACH.find((m) => m.id === id);
  const [create] = proveMarker(marker('page.backend.create'));
  const [publish] = proveMarker(marker('page.backend.create-publish'));
  const [verified] = proveMarker(marker('page.verify.implicit-existence'));
  const newLines = linesOf('build', 'page-new');
  const appCreate = newLines.findIndex((l) => l.ev === 'send' && route(l) === 'POST /appmodules');
  assert.ok(create.at < publish.at && publish.at < appCreate && appCreate < verified.at, 'page created, then published, then the app, then the verify');
  // The unchanged rerun reads the page and writes no page: what it writes is the site map (its content unchanged — the same
  // redundant write full-reapply-unchanged records, observed, not a behaviour a later route must keep) and its publish.
  proveMarker(marker('page.backend.update-unchanged'));
  assert.deepEqual([...new Set(writesOf('build', 'page-unchanged').map((s) => bare(route(s))))], ['PATCH /sitemaps', 'POST /PublishXml']);
  const [update] = proveMarker(marker('page.backend.update'));
  const changed = linesOf('build', 'page-changed');
  const pageId = /uxagentprojects\((dec0de00-[0-9a-f-]{27})\)/.exec(create.send.body.text) || /"uxagentprojectid":"(dec0de00-[0-9a-f-]{27})"/.exec(create.send.body.text);
  assert.ok(pageId && update.send.body.text.includes(pageId[1]), 'the update is of the page the cold build created');
  assert.ok(changed.findIndex((l) => l.ev === 'send' && route(l).startsWith('PATCH /sitemaps')) > update.at, 'the site map follows the page update');
});

// The declared form's layout edit is paid by the managed table publisher's flush (publish.managed-scope.table), after the edit
// and in a scope of its own; the per-table form publication helper is never what sends it (below).
test('the declared form edit is published by the table publisher after the edit', { skip }, () => {
  const lines = linesOf('build', 'form-declared-edited');
  const [edit] = proveMarker(REACH.find((m) => m.id === 'form.declared.layout-edit'));
  // While folding, the recording names the flush by its split ('<split:scripts/host/managed-scope-publisher.js>#...'), so fold the engine path alike.
  const flushAt = `${fold.foldPath('engine/managed/managed-scope-publisher.js')}#createManagedTablePublisher.flush`;
  const flush = [...new Map(lines.filter((l) => l.ev === 'reach' && l.at === flushAt).map((l) => [l.n, l])).keys()];
  const published = lines.filter((l, i) => i > edit.at && l.ev === 'send' && route(l) === 'POST /PublishXml' && (l.reach || []).some((n) => flush.includes(n)));
  assert.ok(published.length > 0 && published.every((l) => /<entity>contoso_project<\/entity>/.test(l.body.text)), 'the table is published after its form edit');
  assert.match(stderrOf('build', 'form-declared-edited'), /✓ declared form "contoso_project\/main\/project"/);
  assert.equal(endOf('build', 'form-declared-edited').status, 0);
});

// Producers no command line reaches today, closed as unreachable and pinned so a change that makes one reachable fails here: the
// workflow conditional edit switch (a declared rule's and a business process flow's conditional body edits, and the body-write half
// of an absent declaration's settlement) and the per-table form publication helper. No paired driver stands in for them. A unit
// that turns `workflowConditionalEdits` on, or adds a caller of `publishDeclaredFormTable`, must first record that producer
// through the build's real entry (a route-oracle scenario with its reach marker) — this test failing is the reminder.
test('the producers no command reaches stay unreachable — a unit that turns workflowConditionalEdits on or calls publishDeclaredFormTable must record it first', () => {
  const files = [];
  const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const f = path.join(dir, e.name); if (e.isDirectory()) { if (!['tests', 'node_modules'].includes(e.name)) walk(f); } else if (e.name.endsWith('.js')) files.push(f); } };
  for (const dir of ['scripts', 'engine', 'hooks']) walk(path.join(PLUGIN, dir));
  const lines = (re) => files.flatMap((f) => fs.readFileSync(f, 'utf8').split(/\r?\n/).map((text, i) => ({ at: `${path.relative(PLUGIN, f).replace(/\\/g, '/')}:${i + 1}`, text })).filter((l) => re.test(l.text) && !/^\s*(\/\/|\*)/.test(l.text)));
  // Settlement reads the switch only as opts.workflowConditionalEdits === true, and its only callers pass `opts: {}`.
  assert.deepEqual(lines(/opts\.workflowConditionalEdits/).map((l) => l.at.replace(/:\d+$/, '')), ['engine/features/process-flows/bpf-settlement.js', 'engine/features/process-flows/rule-settlement.js']);
  assert.equal(lines(/workflowConditionalEdits\s*(:\s*true|=[^=])/).length, 0, 'nothing turns the switch on');
  const callers = lines(/await settleDeclared(Rule|Bpf)\(\{/);
  // The two callers are the build writer's rules and flows phases (lib/build-writer/), each read in its own file.
  assert.deepEqual(callers.map((l) => l.at.replace(/:\d+$/, '')), ['engine/build/writer/business-process-flows.js', 'engine/build/writer/business-rules.js']);
  for (const c of callers) {
    const build = sourceOf(c.at.split(':')[0]).split(/\r?\n/);
    const at = Number(c.at.split(':')[1]);
    assert.ok(build.slice(at, at + 12).some((l) => /^\s*opts: \{\},$/.test(l)), `${c.at} passes the switch off`);
  }
  assert.equal(lines(/(workflow|conditional)-edits?\b/i).filter((l) => /--/.test(l.text)).length, 0, 'no command flag names the switch');
  // publishDeclaredFormTable is defined, bound to the handed-in contract by its factory, taken and exported by the Node binding,
  // and nothing calls it.
  assert.deepEqual(lines(/publishDeclaredFormTable\b/).map((l) => l.text.trim()), [
    'const { reconcileDeclaredForm, publishDeclaredFormTable } = createFormLayoutSettlement({ runManagedFeature, publishManagedScope });',
    'publishDeclaredFormTable,',
    'async function publishDeclaredFormTable({ store, barrier, sdk, table, keys = [], settle } = {}, publishManagedScope) {',
    'publishDeclaredFormTable: (args = {}) => publishDeclaredFormTable(args, publishManagedScope),',
  ]);
});

// The whole-build retry (build-model-app.js's attempt loop): the first attempt's view existence read is answered 503 on every
// try of the HTTP client, the views phase halts as transient, and the loop prints, waits (its jitter from the recorder's seeded
// Math.random, so the bytes repeat) and runs every phase again. What the second attempt rebuilds and what it reuses is what the
// attempt-loop cut-over is judged against: it reads the solution, table and columns again and creates nothing it made (no second
// solution, table or column create), and the view, never created by the first attempt, is created once. Nothing is in flight
// when the line prints (build.attempt.transient-retry checks it), so the "late answer to an old attempt's send" leg is not
// reachable from a command: across every build recording no write is ever outstanding together with another send — the phases
// write one request at a time and only reads overlap — no write is open at any retry edge, and with the clock frozen there is
// no client deadline to abandon a send. That leg's before-image is the paired in-process test (route-oracle-paired.test.js).
test('a transient halt runs every phase again in the same process, re-reading what it made and creating only what was missing', { skip }, () => {
  const lines = linesOf('build', 'whole-build-retry');
  const [again] = proveMarker(REACH.find((m) => m.id === 'build.attempt.transient-retry'));
  const printedAt = lines.findIndex((l) => l.ev === 'stderr' && l.text.includes('⟳'));
  const first = lines.slice(0, printedAt).filter((l) => l.ev === 'send');
  const second = lines.slice(printedAt).filter((l) => l.ev === 'send');
  assert.equal(again.send.call, 2, 'the failed read is sent again as a new call');
  assert.deepEqual(outcomes('build', 'whole-build-retry', VIEW_LOOKUP), [503, 503, 503, 503, 503, 503, 200]);
  const creates = (sends) => sends.filter((s) => s.method === 'POST' && /^\/(solutions|EntityDefinitions|savedqueries)(\?|$|\()/.test(route(s).slice(5))).map((s) => bare(route(s)));
  assert.ok(creates(first).includes('POST /solutions') && creates(first).includes('POST /EntityDefinitions'), 'the first attempt made the solution and table');
  assert.ok(!creates(first).includes('POST /savedqueries'), 'and halted before the view');
  assert.deepEqual(creates(second), ['POST /savedqueries'], 'the second attempt creates only the view');
  for (const read of [/^GET \/solutions\?/, /^GET \/EntityDefinitions\(LogicalName='contoso_project'\)/]) {
    assert.ok(first.some((s) => read.test(route(s))) && second.some((s) => read.test(route(s))), `both attempts read ${read}`);
  }
  assert.match(stderrOf('build', 'whole-build-retry'), /\n▶ solution\n[\s\S]*⟳[\s\S]*\n▶ solution\n/);
  assert.doesNotMatch(stderrOf('build', 'whole-build-retry'), /could not enumerate/);
  assert.equal(endOf('build', 'whole-build-retry').status, 0);
  // No build recording ever has a write outstanding with another send in flight, and none has a write open at a retry edge:
  // the attempt loop's ⟳ line (a whole-build retry) and every resend of the HTTP client (a send whose call or attempt is past
  // the first) find every earlier write answered. A retry line printed while a write is open would be the held/late-answer leg,
  // which no command reaches today; its in-process before-image is route-oracle-paired.test.js (a paired test, not a recording).
  const dir = path.join(ORACLE, 'build');
  let edges = 0;
  for (const name of kit.fixtureNames(dir)) {
    const open = new Map();
    const openWrites = () => [...open.values()].filter((s) => !['GET', 'HEAD'].includes(s.method)).map(route);
    for (const l of linesOf('build', name)) {
      const key = `${l.op}#${l.call}#${l.attempt}`;
      if (l.ev === 'stderr' && l.text.includes('⟳')) {
        edges += 1;
        assert.deepEqual(openWrites(), [], `${name}: a retry line printed while a write was open`);
      }
      if (l.ev === 'send') {
        if (l.call > 1 || l.attempt > 1) assert.deepEqual(openWrites(), [], `${name}: ${route(l)} resent while a write was open`);
        const write = !['GET', 'HEAD'].includes(l.method) || openWrites().length > 0;
        assert.ok(!(write && open.size), `${name}: ${route(l)} sent while ${[...open.values()].map(route).join(', ')} was in flight`);
        open.set(key, l);
      } else if (l.ev === 'answer') open.delete(key);
    }
  }
  assert.ok(edges >= 1, 'the whole-build retry line is among the edges checked');
});

// An unproved workflow effect whose declaration is gone. The prior run (the same command line through the recorder's setup
// entry, chained in the same workspace, not itself a recording) declared a business rule and lost the answer to its
// activation, which the organisation did not carry out (`unapplied: true`); the rerun's spec no longer declares the rule.
// What the two reruns pin, and only this:
//   - workflow-rule-undeclared-pending: the pending stop of engine/build/writer/run-artifacts.js (~:422, `managed-not-settled`, "still waiting to be
//     proved, and the spec no longer declares it") — nothing reads or writes the rule, and the build ends 1 naming it
//     (workflow.undeclared.pending-stop). The product route records no verdict of the workflow effect screen; that a build whose
//     store holds such an effect binds the latched store and sends nothing for it is workflow-engine-build.test.js ("an engine
//     build whose store holds an unproved workflow effect …"), and that every write is screened against that store is
//     scripts/tests/write-root.test.js ("a write connection is screened against the operation's own workflow effect store …");
//   - workflow-rule-legacy-fenced: the business-rules phase fence (~:8342, `runner.skip` "not read, created or changed")
//     skips the legacy rule before any request (workflow.legacy.fenced-skip), and the same stop ends the build.
// They do NOT pin the gate's own legacy refusal of a send over an unproved effect (workflow-effect-gate.js ~:281–284, a screen
// with no declared context): the phase's fence is what a command meets first, and a real conflicting write to the organisation
// between the runs changes nothing either run observes, because the rerun never reads the rule. That gate leg's before-image is
// the paired in-process test in route-oracle-paired.test.js (NOT a command-line recording). gate-pairs.test.js
// covers a different variant: a legacy write whose row became uncertain during its own backoff, in the same run.
test('an unproved workflow effect whose declaration is gone stops the build with nothing read or written for the rule', { skip }, () => {
  const RULE_ROW = '93353558-8c29-5b40-8d93-4ef9ed410c68';
  proveMarker(REACH.find((m) => m.id === 'workflow.undeclared.pending-stop'));
  proveMarker(REACH.find((m) => m.id === 'workflow.legacy.fenced-skip'));
  for (const name of ['workflow-rule-undeclared-pending', 'workflow-rule-legacy-fenced']) {
    const lines = linesOf('build', name);
    // The run starts over the prior's workspace: its bindings hold the rule's attempt, stopped with its state change unproved.
    const bindings = lines[0].inputs.files.find((f) => /\/managed-bindings\.[0-9a-f]{64}\.json$/.test(f.path));
    const attempt = JSON.parse(bindings.text).attempts.find((a) => a.family === 'rule');
    assert.deepEqual([attempt.key, attempt.phase], ['contoso_project/Hide notes when closed', 'state-pending'], `${name}: the prior left the rule's activation unproved`);
    assert.deepEqual(JSON.parse(bindings.text).workflowEffects.map((e) => [e.effect, e.state, e.rowId]), [['create', 'confirmed', RULE_ROW], ['state', 'unconfirmed', RULE_ROW]], `${name}: the activation's outcome persisted as unconfirmed`);
    assert.equal(sent('build', name, /\/workflows/).length, 0, `${name}: nothing reads or writes the rule`);
    assert.equal(endOf('build', name).status, 1);
  }
});

// The theme write refused after it was counted and before it was handed to the transport (app-theme-reads.js's counted writer,
// a refusal between the count and the send) is not reachable from a command, so no recording carries it. Every refuser a
// command could meet there passes a theme write: the gates screen it and let it go in every theme recording (none records a
// no-send of it); the publication barrier's create pins apply to materialised drafts, and the theme row's id is minted by the
// server; the workflow gate screens only workflow rows; the token is the fake az's one answer under a frozen clock; and a
// cancellation is not a refuser — the recorder's SIGINT has no listener, and the process ends at once (the interrupted dashboard
// recording: cancel, then end). A unit that adds a refuser of theme writes before the transport must record the row first.
// What the recordings can and cannot pin: a recording is made by the real command line, so a refusal between the count and
// the send can only appear in one as a `no-send` line, which carries no more than its offer's number (`o`). The pin therefore
// joins every `no-send` to its offer (the offer line carries the request's method and URL) and requires that no build
// recording holds a no-send of a write to /appsettings or /webresourceset, and that the four theme scenarios hand every theme
// write to the transport exactly once, with the exact answers below. The producer's own handling of such a refusal (unknown,
// `afterWrite`, nothing handed off) is pinned in process by route-oracle-paired.test.js — a paired test, NOT a command-line
// recording.
const THEME_WRITES = {
  'theme-cold-publish': ['POST /webresourceset 204', 'POST /appsettings 204', 'POST /webresourceset 204', 'POST /appsettings 204'],
  'theme-changed': ['POST /webresourceset 204', 'PATCH /appsettings(f0e00000-0000-4000-8000-0000000008e2) 204'],
  'theme-change-refused': ['POST /webresourceset 204', 'PATCH /appsettings(f0e00000-0000-4000-8000-0000000008e2) 412'],
  'theme-removed': ['DELETE /appsettings(f0e00000-0000-4000-8000-0000000008e2) 204'],
};
const THEME_TARGET = /^\/(appsettings|webresourceset)(\(|\?|$)/;
const pathOf = (url) => url.replace(/^https:\/\/contoso\.crm\.dynamics\.com\/api\/data\/v9\.\d/, '');
test('a theme write refused before its handoff stays unreachable — a unit adding a pre-transport refuser of theme writes must record it first', { skip }, () => {
  const kinds = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'engine', 'contract', 'create-kinds.json'), 'utf8'));
  const theme = kinds.kinds.find((k) => k.kind === 'appTheme');
  assert.equal(theme.idSource, 'server-minted');
  const dir = path.join(ORACLE, 'build');
  const names = kit.fixtureNames(dir);
  // Every no-send, in every build recording, joined through its offer number to the request it refused.
  for (const name of names) {
    const lines = linesOf('build', name);
    const offers = new Map(lines.filter((l) => l.ev === 'offer').map((l) => [l.o, l]));
    for (const l of lines.filter((x) => x.ev === 'no-send')) {
      const offer = offers.get(l.o);
      assert.ok(offer, `${name}: no-send o${l.o} has no offer`);
      const refused = `${String(offer.call).toUpperCase()} ${pathOf(offer.url)}`;
      assert.ok(offer.call === 'get' || !THEME_TARGET.test(pathOf(offer.url)), `${name}: ${refused} (o${l.o}) was refused before its handoff`);
    }
  }
  // The theme scenarios, by name: each theme write offered is sent once (its send carries the offer's number) and answered as pinned.
  for (const [name, expected] of Object.entries(THEME_WRITES)) {
    assert.ok(names.includes(name), name);
    const lines = linesOf('build', name);
    const answers = new Map(lines.filter((l) => l.ev === 'answer').map((l) => [`${l.op}#${l.call}#${l.attempt}`, l]));
    const writes = lines.filter((l) => l.ev === 'offer' && l.call !== 'get' && THEME_TARGET.test(pathOf(l.url))).map((offer) => {
      const sends = lines.filter((l) => l.ev === 'send' && l.offer === offer.o);
      assert.equal(sends.length, 1, `${name}: o${offer.o} ${offer.call} ${pathOf(offer.url)} is handed to the transport once`);
      const verdicts = lines.filter((l) => l.ev === 'gate' && l.op === sends[0].op).map((l) => `${l.gate}:${l.verdict}`);
      assert.deepEqual(verdicts.filter((v) => !v.endsWith(':pass')), [], `${name}: ${route(sends[0])} passes every gate`);
      const answer = answers.get(`${sends[0].op}#${sends[0].call}#${sends[0].attempt}`);
      return `${String(offer.call).toUpperCase()} ${pathOf(offer.url).replace(/\?.*$/, '')} ${answer ? answer.status : 'none'}`;
    });
    assert.deepEqual(writes, expected, name);
    assert.equal(lines.filter((l) => l.ev === 'no-send').length, 0, `${name}: nothing was refused before its handoff`);
  }
  const interrupted = linesOf('build', 'dashboard-declared-acknowledged-interrupted');
  const cancel = interrupted.findIndex((l) => l.ev === 'cancel');
  assert.equal(interrupted[cancel].handled, false);
  assert.equal(interrupted[cancel + 1].ev, 'end');
  assert.equal(interrupted[cancel + 1].cancelled, 'SIGINT');
  const send = sourceOf('engine/transport/send-hooks.js');
  assert.match(send, /workflowEffectGate \? workflowEffectGate\.screen\(/);
});

// The dashboard rerun tells a committed create from an unsent one. Its probe (the oracle's own read, which the build never
// makes, sent straight to the fake service: the product route's client refuses a request with no ticket of the run) finds the
// interrupted create's id in the saved layer — 200, because the predecessor's
// cancelled create was committed by the organisation (route-oracle-org replayChain asserts that commit) — and only then the
// build halts on the workspace copy (create-completion-required), quarantined, with nothing written or published. With the
// predecessor NOT committed the same probe answers 404 (route-oracle-build-faults.test.js, the uncommitted-chain case), so the bytes would differ.
test('the dashboard rerun halts over a create the organisation committed, proved by a same-id saved-layer read', { skip }, () => {
  const name = 'dashboard-declared-unacknowledged-rerun';
  const lines = linesOf('build', name);
  const id = 'f0574737-90b1-5ab1-b02e-cfe5fcd2e663';
  const probe = lines.findIndex((l) => l.ev === 'send' && l.method === 'GET' && l.url.includes(`/systemforms(${id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()`));
  assert.ok(probe > 0 && lines.slice(0, probe).some((l) => l.ev === 'probe'), 'the saved-layer read is the probe');
  assert.equal(lines.find((l) => l.ev === 'answer' && l.op === lines[probe].op).status, 200, 'the interrupted create was committed');
  const halt = proveMarker(REACH.find((m) => m.id === 'dashboard.settle.unsent-copy-refused'));
  assert.ok(probe < halt.at, 'the probe reads before the build halts');
  assert.match(halt.quarantine.label, /declared dashboard "status board" \(create-completion-required\)/);
  assert.equal(writesOf('build', name).length, 0, 'nothing is written or published');
  assert.equal(endOf('build', name).status, 1);
});

// A bound Custom API's root edit and a new child in one build: the SDK push of the protected edit sends ONE
// mixed change set — the root PATCH conditional on the version read, the child POST bound to the root — and the service answers
// each part with its representation (the fake's opt-in serviceRepresentation, as the service writes it: 200 for the PATCH, 201
// for the POST). Only then is the new child read back by its own id and added to the solution; neither half goes out alone.
test('a bound Custom API edit and its new child go out as one change set, answered per part, then read back and added', { skip }, () => {
  const name = 'custom-api-edited-widened';
  const lines = linesOf('build', name);
  const [batch] = proveMarker(REACH.find((m) => m.id === 'configuration.protected.bound-batch'));
  const [member] = proveMarker(REACH.find((m) => m.id === 'configuration.protected.bound-batch-membership'));
  assert.deepEqual(batch.answer.parts, ['1 HTTP/1.1 200 OK', '2 HTTP/1.1 201 Created'], 'the root part answered 200, the child part 201');
  const text = batch.send.body.text;
  assert.ok(text.indexOf('PATCH ') < text.indexOf('POST '), 'the root edit is the first part, the new child the second');
  assert.equal((text.match(/Prefer: return=representation/g) || []).length, 2, 'each part asks for its representation');
  const child = /"customapirequestparameterid":"([0-9a-f-]{36})"/.exec(text)[1];
  const reads = lines.map((l, i) => [l, i]).filter(([l]) => l.ev === 'send' && route(l).startsWith(`GET /customapirequestparameters(${child})`));
  const readBack = reads.find(([, i]) => i > batch.at);
  assert.ok(readBack, 'the new child is read back after the change set');
  assert.equal(lines.slice(readBack[1]).find((l) => l.ev === 'answer' && l.op === readBack[0].op && l.call === readBack[0].call).status, 200);
  assert.ok(readBack[1] < member.at, 'the read-back comes before the membership');
  assert.match(member.send.body.text, new RegExp(`"ComponentId":"${child}"`));
  assert.equal(endOf('build', name).status, 0);
});

// The interrupt after a dashboard create's durable acknowledge: the receipt has
// noted the service's answer in the binding store and the SDK was never handed it, so nothing of the workspace copy moved.
const RETAINED = 'f0574737-90b1-5ab1-b02e-cfe5fcd2e663';
const MAKER_COPY = [`<run>/app/.maker-workspace/dashboards/${RETAINED}.json`, `<run>/app/.maker-workspace/.metadata/dashboards/${RETAINED}.meta.json`];
// The settle and the publication are wrapped at the library binding; read through the fold, a split module's path is
// '<split:source>' (helpers/fold-switch.js foldPath), as the recording's own `at` is.
const DASHBOARD_SETTLE = `${fold.foldPath('scripts/host/dashboard-reconcile.js')}#settleDeclaredDashboard`;
const DASHBOARD_PUBLISH = `${fold.foldPath('scripts/host/dashboard-reconcile.js')}#publishDeclaredDashboard`;
const endFile = (lines, p) => (lines.find((l) => l.ev === 'file' && l.path === p) || {}).text;
const bindingsOf = (lines) => JSON.parse(lines.find((l) => l.ev === 'file' && /\/managed-bindings\.[0-9a-f]+\.json$/.test(l.path)).text);

// The rerun over that stop keeps the maker's copy exactly as the stop left it and settles in an isolated workspace: the isolated
// folder made inside the settle before its first read, no create sent, the same id committed, nothing written to the maker's copy.
// Throws on the first that does not hold, so the refusal over an unacknowledged create (the control below) fails it.
function retainedDraftIsolated(name, before) {
  const lines = linesOf('build', name);
  const settle = lines.find((l) => l.ev === 'reach' && l.at === DASHBOARD_SETTLE);
  const settled = lines.find((l) => l.ev === 'reach-end' && l.n === settle.n);
  assert.equal(settled.outcome, 'returned', `${name}: the settle returned`);
  const [from, to] = [lines.indexOf(settle), lines.indexOf(settled)];
  const isolated = lines.findIndex((l, i) => i > from && i < to && l.ev === 'mark' && l.op === 'mkdtempSync' && /^<private-temp>\/dashboard-recover-/.test(l.path));
  const firstRead = lines.findIndex((l, i) => i > from && l.ev === 'send' && route(l).startsWith(`GET /systemforms(${RETAINED})`));
  assert.ok(isolated > 0 && isolated < firstRead, `${name}: the isolated workspace is made before the settle's first read`);
  assert.ok(lines.some((l, i) => i > isolated && i < to && l.ev === 'mark' && l.op === 'promises.rename' && l.path.startsWith('<private-temp>/dashboard-recover-') && l.path.endsWith(`/dashboards/${RETAINED}.json`)), `${name}: the settle reads into the isolated copy`);
  assert.deepEqual(lines.filter((l) => l.ev === 'mark' && MAKER_COPY.includes(l.path)).map((l) => l.op), [], `${name}: nothing written to the maker's copy`);
  for (const p of MAKER_COPY) assert.equal(endFile(lines, p), endFile(before, p), `${name}: ${p} as the stop left it`);
  assert.equal(sent('build', name, /^(POST|PATCH) \/systemforms/).length, 0, `${name}: no create and no edit of the dashboard`);
  const store = bindingsOf(lines);
  assert.deepEqual(store.attempts, [], `${name}: the acknowledged attempt is settled`);
  assert.equal(store.groups.find((g) => g.family === 'dashboard').root.id, RETAINED, `${name}: the same dashboard id is committed`);
  return { lines, settle, settled };
}

test('an interrupt after the dashboard create\'s durable acknowledge leaves the unsynced draft; the rerun isolates it and commits the same id with no new create', { skip }, () => {
  const before = linesOf('build', 'dashboard-declared-acknowledged-interrupted');
  const answer = before.findIndex((l) => l.ev === 'answer' && /\/systemforms\?\$select=formid$/.test(l.op));
  // The acknowledge is the binding store's note of the create's answer. The product route records no receipt act: that the answer
  // is noted after the reply and before the reply is delivered to the SDK is scripts/tests/decided-dispatch.test.js ("a dashboard
  // create receipt … its answer after the reply") and scripts/tests/combined-seven.test.js ("the wait at the receipt's answer
  // note: the answer is noted before the reply is delivered …").
  const acknowledge = before.findIndex((l) => l.ev === 'store-note' && l.note === 'noteDashboardCreateAnswer');
  assert.ok(answer > 0 && acknowledge > answer && before[answer].status === 201, 'the create was answered, then acknowledged');
  assert.ok(before.slice(answer, acknowledge).some((l) => l.ev === 'mark' && l.op === 'renameSync' && /\/managed-bindings\.[0-9a-f]+\.json$/.test(l.path)), 'the acknowledge is durable: the binding store was written first');
  assert.deepEqual(before[acknowledge + 1], { ev: 'cancel', signal: 'SIGINT', handled: false, after: 'acknowledge' });
  assert.deepEqual(before.slice(acknowledge + 1, before.findIndex((l) => l.ev === 'end') + 1).map((l) => l.ev), ['cancel', 'end'], 'nothing ran after the acknowledge: the SDK was never handed the answer');
  assert.equal(before.filter((l, i) => i > answer && l.ev === 'mark' && MAKER_COPY.includes(l.path)).length, 0, 'the SDK never synced its copy');
  assert.deepEqual(endOf('build', 'dashboard-declared-acknowledged-interrupted'), { ev: 'end', cancelled: 'SIGINT' });
  assert.equal(bindingsOf(before).attempts.length, 1, 'the attempt is left pending with its acknowledge');

  const name = 'dashboard-declared-acknowledged-rerun';
  const { lines, settle, settled } = retainedDraftIsolated(name, before);
  // Its publication is the declared dashboard's own path: the doubles' modelled window leaves the created captions blank in the
  // published layer, so it publishes the dashboard and reads it back equal (publication state confirmed), as the cold published
  // apply does (dashboard-declared-published).
  const publish = lines.find((l) => l.ev === 'reach' && l.at === DASHBOARD_PUBLISH);
  assert.ok(publish && lines.indexOf(publish) > lines.indexOf(settled), 'the same dashboard goes on to its publication');
  assert.equal(lines.find((l) => l.ev === 'reach-end' && l.n === publish.n).outcome, 'returned');
  assert.equal(bindingsOf(lines).groups.find((g) => g.family === 'dashboard').publication.state, 'confirmed');
  assert.ok(lines.some((l, i) => i > lines.indexOf(settle) && l.ev === 'barrier' && l.act === 'release' && l.released === true), 'the dashboard hold is released');
  assert.match(stderrOf('build', name), /✓ declared dashboard "status board"/);
  assert.equal(endOf('build', name).status, 0);
  // Control: over an interrupt BEFORE the answer (no acknowledge), the same copy is refused as unsent edits, so the isolation
  // above is the acknowledge's doing and not the rerun's default.
  assert.throws(() => retainedDraftIsolated('dashboard-declared-unacknowledged-rerun', linesOf('build', 'dashboard-declared-interrupted')), /the settle returned/);
});

// The gate boundary as the build records it (barrier acts, the publication barrier's pin and publish screens, and the binding
// store's notes) where the build declares what it holds: a declared business rule held around its create and activation, each
// noted dispatched and screened before its one send; a refused activation noted as never started; a resumed rule's stored effect
// quarantined; a managed create pinned, held and released under a permit that dispatched; a declared dashboard's create noted
// drafted and dispatched before it is sent and its answer noted after. Each screen comes before the send it is on.
// The workflow effect gate's bind, its attempt windows and verdicts, the managed create gate's verdicts and the dashboard
// receipt's delivery are not events of this route. Each is covered in process: the bind and the window's order by
// workflow-engine-build.test.js ("… mark, window, apply, close, durable commit, end, in order", "… binds the latched store
// through the port and sends nothing for it"); the screen of every write by scripts/tests/write-root.test.js ("a write connection
// is screened against the operation's own workflow effect store …"); the attempt window's notes by
// scripts/tests/decided-dispatch.test.js ("an attempt window … the window is noted, the write leaves once …") and
// scripts/tests/gate-dispatch.test.js ("a not-started answer's notes are joined before the reply is delivered", "a window is
// asked when its mark's turn comes"); the managed create gate by scripts/tests/gate-managed-create.test.js ("a send handle seals
// once"); the receipt's delivery by scripts/tests/combined-seven.test.js ("the wait at the receipt's answer note …").
test('the build recordings carry the gate boundary: screens before sends, pins, holds, permits and attempt notes', { skip }, () => {
  const acts = (name) => linesOf('build', name).filter((l) => l.ev === 'barrier').map((l) => l.act);
  const lastBefore = (lines, at, pred) => { for (let i = at - 1; i >= 0; i -= 1) if (pred(lines[i])) return i; return -1; };
  const pinPass = (op) => (l) => l.ev === 'gate' && l.gate === 'pin' && l.verdict === 'pass' && l.op === op;
  // Workflow rule, new: held as a declared business rule; its create and its activation each noted dispatched, screened, sent
  // once and answered, all inside the hold, which is released after.
  const lines = linesOf('build', 'workflow-rule-new');
  const hold = lines.findIndex((l) => l.ev === 'barrier' && l.act === 'hold' && /^declared business rule "Hide notes when closed"/.test(l.label));
  const release = lines.findIndex((l) => l.ev === 'barrier' && l.act === 'release' && l.token === lines[hold].token && l.released === true);
  for (const re of [/^POST \S+\/workflows\(0{8}-0{4}-0{4}-0{4}-0{12}\)\/Microsoft\.Dynamics\.CRM\.CreateProcessWithWfomJson$/, /^PATCH \S+\/workflows\([0-9a-f-]{36}\)$/]) {
    const sends = lines.map((l, i) => [l, i]).filter(([l]) => l.ev === 'send' && re.test(l.op));
    assert.equal(sends.length, 1, `${re}: sent once`);
    const [send, at] = sends[0];
    const note = lastBefore(lines, at, (l) => l.ev === 'store-note' && l.note === 'noteAttemptDispatch');
    const pin = lastBefore(lines, at, pinPass(send.op));
    const answer = lines.findIndex((l, i) => i > at && l.ev === 'answer' && l.op === send.op);
    assert.ok(hold >= 0 && hold < note && note < pin && pin < at && answer > at && release > answer, `${re}: hold < noted < screened < send < answer < release`);
  }
  // Activation refused: its attempt is noted as never started once the refusal is answered.
  const refused = linesOf('build', 'workflow-rule-activation-refused');
  const refusal = refused.findIndex((l) => l.ev === 'answer' && /^PATCH \S+\/workflows\(/.test(l.op) && l.status === 412);
  assert.ok(refusal > 0 && refused.some((l, i) => i > refusal && l.ev === 'store-note' && l.note === 'noteAttemptNotStarted'), 'the refused activation is noted as not started');
  // Workflow rule, resumed: the stored effect is quarantined behind the barrier.
  assert.ok(acts('workflow-rule-resumed').includes('quarantine'));
  // Managed creates: pinned and unpinned, held and released, sent under a permit that dispatched. A managed create whose answer
  // is lost is held and never released or permitted again: its attempt stays pending, so no second create can be sent.
  for (const act of ['pin', 'unpin', 'hold', 'release', 'permit', 'permit-dispatch']) assert.ok(acts('managed-create-resumed').includes(act), act);
  assert.deepEqual([...new Set(acts('managed-create-retry'))].filter((a) => a !== 'allowTables').sort(), ['hold', 'pin', 'unpin']);
  // A declared dashboard's create: its draft and its dispatch noted, then screened and sent once, answered 201, and its answer
  // noted after the reply.
  const dash = linesOf('build', 'dashboard-declared-new');
  const note = (n) => dash.findIndex((l) => l.ev === 'store-note' && l.note === n);
  const form = (ev) => dash.findIndex((l) => l.ev === ev && /^POST \S+\/systemforms\?/.test(l.op || ''));
  const steps = [note('noteDashboardCreateDraft'), note('noteDashboardCreateDispatch'), lastBefore(dash, form('send'), pinPass(dash[form('send')].op)), form('send'), form('answer'), note('noteDashboardCreateAnswer')];
  assert.ok(steps.every((i) => i >= 0), JSON.stringify(steps));
  assert.deepEqual(steps, [...steps].sort((a, b) => a - b), 'drafted < dispatched < screened < send < answer < answer noted');
  assert.equal(dash[form('answer')].status, 201);
  assert.equal(dash.filter((l) => l.ev === 'send' && /^POST \S+\/systemforms\?/.test(l.op)).length, 1, 'the dashboard is created once');
  // Every send of another method, at every attempt, is screened first by the publication barrier: a pin pass for that same
  // method and target (the gate line's `op` is the send's `op`) since its previous send, and a PublishXml also a publish pass.
  // A pass for another request gives no credit. The run has one publication authority: the page backend's change set and publish
  // are screened like every other write. No pass is left over at the end: no publish pass in any recording, and no pin pass but
  // one in managed-publish-throttled. There the PublishXml answered 429 is retried inside the engine: the retry's handoff screens
  // the pin first (gates/gate-run.js), and only then the publish permit, already dispatched, short-circuits it with the engine's
  // own 409 publication-withheld (gates/dispatch-facets.js) — no publish screen, no second send. That pin pass is the internal
  // screen of a retry that never leaves, so it is the one pass no send consumes.
  const LEFT_OVER = { 'managed-publish-throttled': ['POST https://contoso.crm.dynamics.com/api/data/v9.0/PublishXml'] };
  let paired = 0;
  for (const name of kit.fixtureNames(path.join(ORACLE, 'build'))) {
    let pins = [];
    let publishes = [];
    for (const l of linesOf('build', name)) {
      if (l.ev === 'gate' && l.verdict === 'pass') (l.gate === 'pin' ? pins : publishes).push(l.op);
      if (l.ev === 'send' && !['GET', 'HEAD'].includes(l.method)) {
        assert.ok(pins.includes(l.op), `${name}: ${l.op} sent with no pin pass for it`);
        if (/\/PublishXml$/.test(l.op)) assert.ok(publishes.includes(l.op), `${name}: ${l.op} sent with no publish pass for it`);
        pins = pins.filter((op) => op !== l.op);
        publishes = publishes.filter((op) => op !== l.op);
        paired += 1;
      }
    }
    assert.deepEqual(publishes, [], `${name}: a publish pass no send consumed`);
    assert.deepEqual(pins, LEFT_OVER[name] || [], `${name}: a pin pass no send consumed`);
  }
  assert.ok(paired >= 700, `${paired} writes paired with their own screen`);
});

test('the build recordings reach a cold build, unchanged rebuilds in full and changed-only, a refused write, and interrupted builds and their reruns', { skip }, () => {
  const end = (name) => endOf('build', name).status;
  assert.deepEqual(outcomes('build', 'cold-representative', /^POST \/EntityDefinitions$/), [204]);
  assert.equal(end('cold-representative'), 0);
  // A full reapply of an unchanged app creates nothing, and today writes again: the two default views, the form, the sitemap,
  // the app's components and three publishes (pinned as it is).
  assert.equal(sent('build', 'full-reapply-unchanged', /^POST \/(publishers|solutions|EntityDefinitions|savedqueries|systemforms|appmodules|sitemaps)\b/).length, 0);
  assert.deepEqual(writesOf('build', 'full-reapply-unchanged').map((s) => bare(route(s))).sort(),
    ['PATCH /savedqueries', 'PATCH /savedqueries', 'PATCH /sitemaps', 'PATCH /systemforms', 'POST /AddAppComponents', 'POST /PublishXml', 'POST /PublishXml', 'POST /PublishXml']);
  assert.equal(end('full-reapply-unchanged'), 0);
  // --changed-only: a cold run records an eligible baseline; the next, the spec unchanged, reads and writes nothing.
  assert.match(stderrOf('build', 'changed-only-cold'), /baseline snapshot ELIGIBLE/);
  assert.equal(end('changed-only-cold'), 0);
  assert.ok(sendsOf('build', 'changed-only-unchanged').length > 0);
  assert.deepEqual(writesOf('build', 'changed-only-unchanged').map(route), []);
  assert.match(stderrOf('build', 'changed-only-unchanged'), /changed-only: NOOP/);
  assert.equal(end('changed-only-unchanged'), 0);
  // A view create refused 403: sent once, and the build ends failed.
  assert.deepEqual(outcomes('build', 'refused-write', /^POST \/savedqueries\?/), [403]);
  assert.equal(end('refused-write'), 1);
  // Interrupted: the view create in flight when SIGINT ends the run, never answered.
  const VIEW = /^POST \/savedqueries\?/;
  for (const name of ['interrupted', 'interrupted-visible', 'managed-create-interrupted']) {
    assert.deepEqual(endOf('build', name), { ev: 'end', cancelled: 'SIGINT' }, name);
    assert.equal(linesOf('build', name).filter((l) => l.ev === 'cancel').length, 1, name);
    assert.deepEqual(outcomes('build', name, VIEW), ['none'], name);
  }
  // Its rerun takes the lock over from the build that ended, then sends the same create again — the same row under a new id, as a new
  // process mints one (the SDK refuses a minted id its workspace already holds): the service never received the first (201); or it
  // carried it out, and the rerun, whose plain reads do not show a view never published, creates the view a second time (201, pinned
  // as it is: the interrupted run keeps no record of the id it sent). The rerun whose plain reads show the view reconciles it as an
  // existing row (412, adopted) and sends that create with its first id.
  const create = (name) => sent('build', name, VIEW)[0].body;
  const minted = (body) => ({ ...body, text: body.text.replace(/dec0de00-0000-4000-8000-[0-9a-f]{12}/g, '<minted>'), sha256: undefined });
  for (const [name, first, outcome] of [['interrupted-rerun-unsent', 'interrupted', 201], ['interrupted-rerun-applied', 'interrupted', 201], ['interrupted-visible-rerun-applied', 'interrupted-visible', 412]]) {
    assert.match(stderrOf('build', name), /released the build lock .* is no longer running/, name);
    assert.deepEqual(outcomes('build', name, VIEW), [outcome], name);
    if (outcome === 412) assert.deepEqual(create(name), create(first), `${name} sends ${first}'s create again`);
    else {
      assert.notEqual(create(name).text, create(first).text, `${name} mints a new id`);
      assert.deepEqual(minted(create(name)), minted(create(first)), `${name} sends ${first}'s row again`);
    }
    // The SDK's typed answer says only "adopted", so the build claims no creator.
    if (outcome === 412) assert.match(stderrOf('build', name), /an existing row at that id was adopted as it stands/, name);
    assert.equal(end(name), 0, name);
  }
  // A managed create interrupted: its rerun refuses the local create the service never acknowledged and writes nothing; once
  // the maker discards the local copy, the rerun creates the view and the chart.
  assert.deepEqual(writesOf('build', 'managed-create-killed-rerun').map(route), []);
  assert.match(stderrOf('build', 'managed-create-killed-rerun'), /create-completion-required/);
  assert.equal(end('managed-create-killed-rerun'), 1);
  assert.deepEqual(outcomes('build', 'managed-create-resumed', VIEW), [201]);
  assert.deepEqual(outcomes('build', 'managed-create-resumed', /^POST \/savedqueryvisualizations\?/), [201]);
  assert.equal(end('managed-create-resumed'), 0);
});

test('the data recordings reach a cold and a warm stage, samples off, a refused stage, and the stage inside a build', { skip }, () => {
  const rows = /^POST \/contoso_projects\/Microsoft\.Dynamics\.CRM\.CreateMultiple$/;
  assert.deepEqual(outcomes('data', 'stage-cold', rows), [200]);
  assert.equal(endOf('data', 'stage-cold').status, 0);
  assert.deepEqual(outcomes('data', 'build-embedded', rows), [200]);
  assert.equal(sent('data', 'stage-cold-no-samples', rows).length, 0);
  assert.equal(endOf('data', 'stage-cold-no-samples').status, 0);
  // Warm: the rows read by name and none sent again — and reported as found, not created.
  assert.ok(sent('data', 'stage-warm', /^GET \/contoso_projects\?/).length > 0);
  assert.deepEqual(writesOf('data', 'stage-warm').map(route), []);
  assert.match(stderrOf('data', 'stage-warm'), /2 record\(s\) -> contoso_project \(exists — reuse\)[\s\S]*0 created, 5 skipped/);
  assert.equal(endOf('data', 'stage-warm').status, 0);
  assert.deepEqual(outcomes('data', 'stage-refused', /^POST \/EntityDefinitions$/), [403]);
  assert.equal(endOf('data', 'stage-refused').status, 1);
  // The stage run alone and the build that embeds it start the same: every request the stage sends, the build sends first, in
  // the same order, with the same headers, body and policy.
  const wire = (s) => ({ method: s.method, url: s.url, headers: s.headers, body: s.body, policy: s.policy });
  const stage = sendsOf('data', 'stage-cold').map(wire);
  // 19: each table's set name is asked once for the SDK's lifetime (20 when the stage asked one of them again).
  assert.ok(stage.length >= 19);
  assert.deepEqual(sendsOf('data', 'build-embedded').slice(0, stage.length).map(wire), stage);
  // The stage over protected configuration: its writes are the solution, the table and the variable's definition and value
  // (the configuration markers above prove the managed create route of the last two); the declared theme is not even read.
  assert.deepEqual(writesOf('data', 'stage-protected-configuration').map(route).map(bare), ['POST /publishers', 'POST /solutions', 'POST /EntityDefinitions', 'POST /$batch', 'POST /environmentvariabledefinitions', 'POST /environmentvariablevalues']);
  assert.equal(sent('data', 'stage-protected-configuration', /^GET \/RetrieveSetting\(SettingName='CustomThemeDefinition'/).length, 0);
  assert.equal(endOf('data', 'stage-protected-configuration').status, 0);
  // The stage with --verify: verify reads what the stage deployed and, spec-complete by design (verify-spec.js: only business
  // rules, commands and web resources are phase-skipped), reports the app's site map entry and table component missing.
  assert.deepEqual(outcomes('data', 'stage-verify', rows), [200]);
  const stageVerify = JSON.parse(linesOf('data', 'stage-verify').filter((l) => l.ev === 'stdout').map((l) => l.text).join('')).verify;
  assert.equal(stageVerify.ok, false);
  assert.deepEqual(stageVerify.missing.map((m) => m.replace(/ .*$/, '')), ['subarea:contoso_project', 'app-table-component:app']);
  assert.ok(sent('data', 'stage-verify', /^GET \/EntityDefinitions\(LogicalName='contoso_project'\)/).length > 0, 'verify reads the deployed table');
  assert.equal(endOf('data', 'stage-verify').status, 1);
});

test('the verify recordings read without writing, pass a built and a themed app, fail a missing view, check captions against the exported translations, and verify inside a build', { skip }, () => {
  const reads = (name) => new Set(sendsOf('verify', name).filter((s) => s.method === 'GET').map((s) => route(s).replace(/\?.*$/, '')));
  for (const name of ['built-app', 'themed-app', 'missing-view']) {
    assert.deepEqual(writesOf('verify', name).map(route), [], `${name} only reads`);
  }
  // What each verify must read to say what it says: the app's views, forms, app module and sitemap; a themed app's theme setting,
  // the web resource it names and the app's settings.
  for (const name of ['built-app', 'missing-view']) {
    for (const r of ['GET /savedqueries', 'GET /systemforms', 'GET /appmodules', 'GET /appmodulecomponents', 'GET /sitemaps']) assert.ok(reads(name).has(r), `${name}: ${r}`);
  }
  const THEME_READS = ["GET /RetrieveSetting(SettingName='CustomThemeDefinition',AppUniqueName='contoso_oraclebuild')", 'GET /appsettings', 'GET /webresourceset'];
  for (const r of THEME_READS) assert.ok(reads('themed-app').has(r), `themed-app: ${r}`);
  assert.ok(reads('build-themed-inline').has(THEME_READS[0]), 'the build verifies its theme');
  assert.equal(endOf('verify', 'built-app').status, 0);
  assert.equal(endOf('verify', 'themed-app').status, 0);
  assert.equal(endOf('verify', 'missing-view').status, 1);
  // Captions in another language: verify exports the solution's translations once (an action, its only send that is not a
  // read) and compares the deployed labels — the same, a pass; one stale, a difference it names.
  const EXPORT = /^POST \/solutions\/Microsoft\.Dynamics\.CRM\.ExportTranslation$/;
  for (const name of ['captions-exported', 'captions-exported-stale']) {
    assert.deepEqual(writesOf('verify', name).map(route), ['POST /solutions/Microsoft.Dynamics.CRM.ExportTranslation'], name);
    assert.deepEqual(outcomes('verify', name, EXPORT), [200], name);
    assert.deepEqual(JSON.parse(sent('verify', name, EXPORT)[0].body.text), { SolutionName: 'ContosoOracleBuild' }, name);
  }
  assert.equal(endOf('verify', 'captions-exported').status, 0);
  // The pass compared the captions: the export carried the form's rows (its table is in the solution with its subcomponents),
  // so no label is left unverified.
  assert.equal(JSON.parse(linesOf('verify', 'captions-exported').filter((l) => l.ev === 'stdout').map((l) => l.text).join('')).unverified, undefined);
  assert.match(linesOf('verify', 'captions-exported-stale').filter((l) => l.ev === 'stdout').map((l) => l.text).join(''), /deployed with label \\"Antiguo\\" in language 3082/);
  assert.equal(endOf('verify', 'captions-exported-stale').status, 1);
  const inline = linesOf('verify', 'build-themed-inline');
  assert.equal(inline[0].source.entry, 'scripts/build-model-app.js');
  assert.equal(endOf('verify', 'build-themed-inline').status, 0);
  // The build's own verify in a second language: the build reads the provisioned languages, writes and publishes, and only
  // then its verify exports the translations once and compares the Spanish captions — a pass with nothing unverified.
  const spanish = linesOf('verify', 'build-captions-inline');
  assert.equal(spanish[0].source.entry, 'scripts/build-model-app.js');
  assert.ok(sent('verify', 'build-captions-inline', /^GET \/RetrieveProvisionedLanguages$/).length > 0);
  const exportAt = spanish.findIndex((l) => l.ev === 'send' && EXPORT.test(route(l)));
  const lastPublish = spanish.map((l, i) => (l.ev === 'send' && route(l) === 'POST /PublishXml' ? i : -1)).filter((i) => i >= 0).pop();
  assert.ok(lastPublish > 0 && exportAt > lastPublish, 'the export follows the build\'s last publish');
  assert.equal(writesOf('verify', 'build-captions-inline').filter((l) => EXPORT.test(route(l))).length, 1);
  const spanishVerify = JSON.parse(spanish.filter((l) => l.ev === 'stdout').map((l) => l.text).join('')).verify;
  assert.deepEqual([spanishVerify.ok, spanishVerify.unverified], [true, undefined]);
  assert.equal(endOf('verify', 'build-captions-inline').status, 0);
});

// Recording is reproducible to the byte, and today's code still records what is committed: a scenario of each concern is
// recorded twice, stamped with the commit its own recording names, and both runs must equal the committed file, header
// included. The picks need not name one commit: a later change re-records only the runs it moved, so each pick is grouped by
// its own header's commit. Verify answers on the settled turn because its throwaway workspace races its first reads, so
// built-app is the one that proves that turn holds.
test('recording twice gives the committed bytes', { skip }, (t) => {
  const picks = { build: ['theme-cold-publish', 'workflow-rule-new', 'managed-create-retry'], data: ['stage-cold'], verify: ['built-app'] };
  const bySha = new Map();
  for (const [op, names] of Object.entries(picks)) {
    for (const name of names) {
      const sha = linesOf(op, name)[0].source.sha;
      assert.match(sha, /^[0-9a-f]{40}$/, `${op}/${name} names a whole commit`);
      if (!bySha.has(sha)) bySha.set(sha, []);
      bySha.get(sha).push([op, name]);
    }
  }
  const work = tempDir(t, 'record-build');
  for (const [sha, group] of bySha) {
    const ops = [...new Set(group.map(([op]) => op))].flatMap((op) => ['--operation', op]);
    const only = group.flatMap(([, name]) => ['--only', name]);
    for (const run of ['first', 'second']) {
      const { status, out } = runner([...ops, ...only, '--source-sha', sha, '--out-dir', path.join(work, sha, run)], { work });
      assert.equal(status, 0, out);
    }
    for (const [op, name] of group) {
      const committed = readFixture(path.join(ORACLE, op, `${name}.jsonl`));
      for (const run of ['first', 'second']) {
        assert.ok(readFixture(path.join(work, sha, run, op, `${name}.jsonl`)) === committed, `${op}/${name}: the ${run} recording differs from the committed one`);
      }
    }
  }
});

// The recorder runs the build command line only on the product's own selection: no recording, new or committed, is given a build route
// of its own. buildRoutePreloads refuses any other route for the build entry and any route at all for another entry, and sourceOf refuses
// to record from a scenario module that does not name the product route, before anything runs — without it the header would carry no
// source.route, buildRouteOf would answer undefined, and the recording could not be replayed.
test('the recorder hands every committed recording the product\'s own route and refuses any other', { skip }, () => {
  const { buildRoutePreloads } = require('./helpers/route-oracle-recorder.js');
  const { buildRouteOf } = require('./record-route-oracle.js');
  const BUILD = 'scripts/build-model-app.js';
  const root = require('./helpers/recordings-dir.js').recordingsDir('route-oracle');
  const count = { product: 0, none: 0 };
  for (const operation of fs.readdirSync(root).filter((name) => fs.statSync(path.join(root, name)).isDirectory())) {
    for (const file of fs.readdirSync(path.join(root, operation)).filter((name) => name.endsWith('.jsonl'))) {
      const text = fs.readFileSync(path.join(root, operation, file), 'utf8');
      const header = JSON.parse(text.slice(0, text.indexOf('\n')));
      const { entry } = header.source;
      assert.deepEqual(buildRoutePreloads(entry, buildRouteOf(header)), [], `${operation}/${file} (${entry}): replayed with nothing injected`);
      count[entry === BUILD ? 'product' : 'none'] += 1;
      if (entry !== BUILD) assert.throws(() => buildRoutePreloads(entry, null), /chooses no build host/, `${operation}/${file}: no route is named for it`);
    }
  }
  // At least the 120 recordings (103 of the build command line: build, data, inline-verify and plan; 17 others) there were when the old
  // route's seam was removed: a recording deleted without a replacement shows here.
  assert.ok(count.product >= 103 && count.product + count.none >= 120, JSON.stringify(count));
  assert.deepEqual(buildRoutePreloads(BUILD, null), [], 'null: the product\'s own choice, nothing injected');
  for (const value of [undefined, 'engine', 'seam', 'ambient', '', true]) {
    assert.throws(() => buildRoutePreloads(BUILD, value), /a build runs only on the product's own selection/, JSON.stringify(value));
  }
  assert.deepEqual(buildRoutePreloads('scripts/verify-model-app.js', undefined), [], 'another entry, named no route: nothing');
});

test('a new recording is made only on the product route: a scenario module that does not name it is refused before anything runs', () => {
  const { sourceOf, SCENARIOS } = require('./record-route-oracle.js');
  for (const mod of [{ entry: 'scripts/build-model-app.js' }, { entry: 'scripts/build-model-app.js', route: 'ambient' }, { entry: 'scripts/verify-model-app.js', route: '' }]) {
    assert.throws(() => sourceOf(mod, {}, 'x'), /records only on the product route/, JSON.stringify(mod));
  }
  let scenarios = 0;
  for (const operation of fs.readdirSync(SCENARIOS).filter((name) => fs.existsSync(path.join(SCENARIOS, name, 'scenarios.js')))) {
    const mod = require(path.join(SCENARIOS, operation, 'scenarios.js'));
    for (const scenario of Object.values(mod.scenarios)) {
      assert.equal(sourceOf(mod, scenario, 'x').route, 'product', operation);
      scenarios += 1;
    }
  }
  assert.ok(scenarios >= 120, `${scenarios} committed scenarios record on the product route`);
});
