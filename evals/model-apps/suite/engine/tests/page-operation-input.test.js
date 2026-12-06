'use strict'; // @test area=engine-core layer=unit kind=behaviour
// What page.upload and page.command take, over the in-memory ports (helpers/page-upload-memory.js):
//   - page.upload reads each switch as scripts/genpage-upload.js reads it — `true` or the text after its `=` — so `draft: 'false'`
//     publishes, `draft: 'true'` saves a draft, `addToSitemap: 'false'` places nothing, and a --draft word that is neither is refused
//     with nothing called;
//   - page.upload admits each switch only as a boolean or a string ({}, 42, [] and null are INVALID_INPUT with no call at all);
//   - page.command checks its verb's arguments (shape, required members, kinds) before any port is called: a malformed one is
//     INVALID_INPUT with no call at all, add-to-app / remove-from-app without an app are refused before the lease, and every app and
//     page id is held to the command line's GUID contract (a blank one is missing);
//   - a refusal before the upload's deploy is named by the rule: a fence the host could not open is managed-binding-store-unreadable,
//     an error with a code of its own keeps it, and any other is GENPAGE_APP_LEASE_UNRESOLVED.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEngine, CAPABILITIES } = require('../../../../../plugins/model-apps/engine/index.js');
const memory = require('./helpers/page-upload-memory.js');

const run = (ports, op, input) => createEngine(ports, { profile: 'local', capabilities: [...CAPABILITIES], diagnostics: 'full' }).run({ op, input });
const upload = (extra) => ({ env: memory.ENV, codeFile: memory.SOURCE_FILE, ...extra });
const G = '0f8fad5b-d9cb-469f-a165-70867728950e';
const called = (calls, member) => calls.filter(([, name]) => name === member);

test('page.upload reads --draft as the command line does: \'false\' publishes, \'true\' and true save a draft, any other word is refused', async () => {
  for (const [draft, isDraft] of [['false', false], [false, false], ['true', true], [true, true]]) {
    const { ports, calls } = memory.uploadWorld();
    const envelope = await run(ports, 'page.upload', upload({ draft }));
    assert.equal(envelope.ok, true, `draft ${JSON.stringify(draft)}: ${JSON.stringify(envelope.error)}`);
    const [create] = called(calls, 'create');
    assert.equal(create[2][0].publish === false, isDraft, `draft ${JSON.stringify(draft)}: the create asks for a draft only when it is one`);
  }
  const { ports, calls } = memory.uploadWorld();
  const envelope = await run(ports, 'page.upload', upload({ draft: 'yes' }));
  assert.equal(envelope.ok, false);
  assert.match(envelope.error.details.outcome.error, /^--draft takes no value \(got "yes"\)/);
  assert.deepEqual(calls.filter(([capability]) => capability === 'environment'), [], 'nothing is asked of the environment');
});

test('page.upload reads --add-to-sitemap, --clear-data-sources and --overwrite-deployed as on only for true or \'true\'', async () => {
  for (const [value, on] of [['false', false], ['true', true], [true, true], [false, false]]) {
    const { ports, calls } = memory.uploadWorld();
    const envelope = await run(ports, 'page.upload', upload({ appId: memory.APP, addToSitemap: value }));
    assert.equal(envelope.ok, true, `addToSitemap ${JSON.stringify(value)}: ${JSON.stringify(envelope.error)}`);
    assert.equal(called(calls, 'placeInApp').length, on ? 1 : 0, `addToSitemap ${JSON.stringify(value)}`);
  }
  // 'false' is not permission: a --clear-data-sources=false beside --data-sources is not the contradiction a clear would be.
  const { ports } = memory.uploadWorld();
  const kept = await run(ports, 'page.upload', upload({ dataSources: 'account', clearDataSources: 'false', overwriteDeployed: 'false' }));
  assert.equal(kept.ok, true, JSON.stringify(kept.error));
  const cleared = await run(memory.uploadWorld().ports, 'page.upload', upload({ dataSources: 'account', clearDataSources: 'true' }));
  assert.equal(cleared.ok, false, 'a clear beside the tables to keep is refused');
});

test('page.command refuses arguments that are not its verb\'s as INVALID_INPUT, before any port is called', async () => {
  const cases = [
    ['add-to-app', { pageId: G }, ['args', 'appId']],
    ['remove-from-app', { pageId: G, allowEmpty: false }, ['args', 'appId']],
    ['add-to-app', { appId: '', pageId: G }, ['args', 'appId']],
    ['download', { outputDirectory: 'pages' }, ['args', 'pageIds']],
    ['download', { pageIds: G, outputDirectory: 'pages' }, ['args', 'pageIds']],
    ['types', { dataSources: ['account'], outputFile: 'types.ts', detail: 'all' }, ['args', 'detail']],
    ['delete', { pageId: G, allowDestructive: 'yes' }, ['args', 'allowDestructive']],
    ['prepare-compiler-refresh', { pageId: G }, ['args', 'file']],
    ['list', { appId: G, includeUnpublished: false, extra: 1 }, ['args', 'extra']],
    ['list', [], ['args']],
  ];
  for (const [verb, args, path] of cases) {
    let leased = 0;
    const { ports, calls } = memory.commandWorld({ environment: { underLease: () => { leased += 1; } } });
    const envelope = await run(ports, 'page.command', { verb, args });
    assert.equal(envelope.ok, false, `${verb} ${JSON.stringify(args)}`);
    assert.equal(envelope.error.code, 'INVALID_INPUT', `${verb} ${JSON.stringify(args)}`);
    assert.equal(envelope.error.outcome, 'nothing');
    assert.ok(envelope.error.details.problems.some((p) => p.includes(path[path.length - 1])), `${verb}: ${JSON.stringify(envelope.error.details.problems)}`);
    assert.deepEqual(calls, [], `${verb}: no port is called`);
    assert.equal(leased, 0, `${verb}: nothing is leased`);
  }
});

const { SWITCHES, NOT_A_SWITCH, BAD_ID_ARGS: ID_CASES } = memory;

test('page.upload admits a switch only as a boolean or a string: any other value is INVALID_INPUT, with no port called', async () => {
  for (const name of SWITCHES) {
    for (const [what, value] of NOT_A_SWITCH) {
      const { ports, calls } = memory.uploadWorld();
      const envelope = await run(ports, 'page.upload', upload({ appId: memory.APP, [name]: value }));
      assert.equal(envelope.ok, false, `${name} ${what}`);
      assert.equal(envelope.error.code, 'INVALID_INPUT', `${name} ${what}`);
      assert.equal(envelope.error.outcome, 'nothing', `${name} ${what}`);
      assert.ok(envelope.error.details.problems.some((p) => p.startsWith(`'${name}' must be a boolean or string`)), `${name} ${what}: ${JSON.stringify(envelope.error.details.problems)}`);
      assert.deepEqual(calls, [], `${name} ${what}: no port is called`);
    }
  }
});

test('page.command holds every app and page id to the command line\'s GUID contract, a blank one missing, before any port is called', async () => {
  for (const [verb, args] of ID_CASES) {
    let leased = 0;
    const { ports, calls } = memory.commandWorld({ environment: { underLease: () => { leased += 1; } } });
    const envelope = await run(ports, 'page.command', { verb, args });
    const label = `${verb} ${JSON.stringify(args)}`;
    assert.equal(envelope.ok, false, label);
    assert.equal(envelope.error.code, 'INVALID_INPUT', label);
    assert.equal(envelope.error.outcome, 'nothing', label);
    assert.deepEqual(calls, [], `${label}: no port is called`);
    assert.equal(leased, 0, `${label}: nothing is leased`);
  }
  const { ports } = memory.commandWorld();
  const refused = await run(ports, 'page.command', { verb: 'add-to-app', args: { appId: 'not-an-id', pageId: G } });
  assert.deepEqual(refused.error.details.problems, ['args.appId \'not-an-id\' is not an id: expected a GUID such as 0f8fad5b-d9cb-469f-a165-70867728950e']);
  const blankApp = await run(memory.commandWorld().ports, 'page.command', { verb: 'remove-from-app', args: { appId: ' ', pageId: G } });
  assert.deepEqual(blankApp.error.details.problems, ['args.appId is required for remove-from-app']);
});

test('page.command runs the arguments its command line hands on, types with the --detail word alone', async () => {
  const { ports, calls } = memory.commandWorld();
  const envelope = await run(ports, 'page.command', { verb: 'types', args: { dataSources: ['account'], outputFile: 'types.ts', detail: 'colors' } });
  assert.equal(envelope.ok, true, JSON.stringify(envelope.error));
  assert.deepEqual(called(calls, 'runtimeTypes')[0][2], [['account'], { detail: 'ColorsDefaultsConstraints' }]);
  const placed = memory.commandWorld();
  const added = await run(placed.ports, 'page.command', { verb: 'add-to-app', args: { appId: G, pageId: G } });
  assert.equal(added.ok, true, JSON.stringify(added.error));
  assert.equal(called(placed.calls, 'underLease')[0][2][0], G, 'run under the app named');
});

test('a refusal before the upload\'s deploy is named by the rule, whatever the host threw', async () => {
  const cases = [
    [Object.assign(new Error('the store is unreadable'), { fenceUnopened: true }), 'managed-binding-store-unreadable'],
    [Object.assign(new Error('a build holds it'), { fenceUnopened: true, code: 'build-locked' }), 'build-locked'],
    [Object.assign(new Error('pages are locked'), { code: 'pages-locked' }), 'pages-locked'],
    [new Error('no unique name'), 'GENPAGE_APP_LEASE_UNRESOLVED'],
  ];
  for (const [thrown, code] of cases) {
    const { ports } = memory.uploadWorld({ environment: { underLease: () => { throw thrown; } } });
    const envelope = await run(ports, 'page.upload', upload({ appId: memory.APP }));
    assert.equal(envelope.ok, false);
    assert.deepEqual(envelope.error.details.outcome, { ok: false, appId: memory.APP, code, outcome: 'nothing', error: thrown.message });
  }
});

test('an update the page\'s own checks refuse before anything is written (no-base, deployed-unreadable) answers outcome \'nothing\', with the printed payload as it was', async () => {
  const update = upload({ appId: memory.APP, pageId: memory.PAGE });
  const inApp = { enumeratePages: () => ({ ok: true, pages: [{ pageId: memory.PAGE }] }) };
  const cases = [
    ['no-base', memory.uploadWorld({ environment: inApp, files: { compareWithMarker: () => ({ marker: 'absent' }) } })],
    ['deployed-unreadable', memory.uploadWorld({ environment: { ...inApp, read: () => { throw Object.assign(new Error('the page could not be read'), { status: 500 }); } } })],
  ];
  for (const [code, { ports, calls }] of cases) {
    const envelope = await run(ports, 'page.upload', update);
    assert.equal(envelope.ok, false, code);
    assert.equal(envelope.error.details.outcome.code, code);
    assert.equal('outcome' in envelope.error.details.outcome, false, `${code}: the printed payload carries no outcome of its own`);
    assert.equal(envelope.error.outcome, 'nothing', code);
    assert.deepEqual([...called(calls, 'update'), ...called(calls, 'create'), ...called(calls, 'writeText')], [], `${code}: nothing written`);
  }
});
