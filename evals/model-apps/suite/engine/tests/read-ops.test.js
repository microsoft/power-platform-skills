'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The read operations the read scripts run (scripts/ai-preflight.js, …) on the engine's one pipeline, over in-memory ports:
//   - the regenerated catalogue registers each, and both profiles list it on (hosting with its cell opened, below);
//   - a host with no port, or a port without one of the pinned methods, is refused CAPABILITY_UNAVAILABLE naming the port, under
//     the safe envelope too, before any call (the in-memory port records every call, and records none);
//   - each answers what its script prints, from the port calls its script made.
// The HTTP a host sends for the same input, compared with the command line's pins, is the bare-V8 proof in write-ops-bare-v8.test.js;
// page.sharedCheck's, whose scan is its port, is proven there at the port.
const test = require('node:test');
const assert = require('node:assert/strict');
const { registeredEngine, commandLineEntry } = require('./helpers/registered-engine.js');

const { parseUrlFacts } = require('../../../../../plugins/model-apps/scripts/host/contract-host.js');

// The registered hosting profile has these cells 'later' or 'off' (engine/tests/hosted-scope.test.js); the engine here opens them
// (helpers/registered-engine.js hostingOn), so the hosted path a later change enables stays proved: safe diagnostics, the same ports.
const { engine: E, engineDir } = registeredEngine({
  hostingOn: ['ai.preflight', 'page.sharedCheck', 'table.lookupMetadata', 'app.commandStates', 'connector.describe', 'connection.list', 'customApi.list', 'language.list', 'table.list', 'solution.inspect'],
});
// Every engine here has the url service (Node's parser, what the command line hands), so an operation that parses a URL is refused for
// its missing port, not for the service.
const engineOver = (profile, port, entry = E) => entry.createEngine(port ? { environment: port } : {}, {
  profile, capabilities: port ? ['environment'] : [], diagnostics: profile === 'local' ? 'full' : 'safe', services: { url: { parse: parseUrlFacts } },
});
// What the COMMAND LINE is answered for a failure: its host reads its own engine's answers (helpers/registered-engine.js
// commandLineEntry), so the thrown value itself is the failure's cause. The tests that pin that ask for that engine by name. A host
// that embeds the engine (`engineOver`, the public entry) is not handed what was thrown: the last test here holds that.
const commandLine = (port) => engineOver('local', port, commandLineEntry(engineDir));

/** An in-memory port with exactly `methods`, each answered by `answer(method, ...args)`; every call recorded as plain data. */
function memoryPort(methods, answer) {
  const calls = [];
  const port = {};
  for (const method of methods) {
    port[method] = async (...args) => {
      calls.push([method, ...JSON.parse(JSON.stringify(args))]);
      return answer(method, ...args);
    };
  }
  return { port, calls };
}

const PAGE = '0f8fad5b-d9cb-469f-a165-70867728950e';
const APP = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const READ_OPS = [
  ['ai.preflight', {}, ['getAiReadiness', 'queryRecords']],
  ['page.sharedCheck', { pageId: PAGE, appId: APP, confirmed: [] }, ['pageSharedWith']],
  ['table.lookupMetadata', { tables: ['opportunity'] }, ['lookupMetadata']],
  ['app.commandStates', { app: 'contoso_Support' }, ['commandStateGet', 'apiUrl']],
  ['connector.describe', { form: 'operations', connector: 'shared_office365users', connectionId: 'shared-office365users-0f8fad5b' }, ['connectorAnswer']],
  ['connection.list', {}, ['compareNames', 'connectionReferences', 'connections']],
  ['customApi.list', { entities: ['account'] }, ['compareNames', 'customApiQuery', 'origin']],
  ['language.list', {}, ['environmentLanguages', 'languageName']],
  ['table.list', { terms: ['account'] }, ['findTables']],
  ['solution.inspect', { solution: 'ContosoCore' }, ['makeSdk', 'sdkHttpClient']],
];

test('each read operation is registered, and both profiles list it on', () => {
  for (const profile of ['local', 'hosting']) {
    const ids = engineOver(profile, memoryPort([]).port).describe().operations.map((o) => o.id);
    for (const [id] of READ_OPS) assert.ok(ids.includes(id), `${profile} lists ${id}`);
  }
});

test('a read operation with no environment port, or one missing a method, is refused naming the port before any call', async () => {
  for (const [id, input, methods] of READ_OPS) {
    for (const profile of ['local', 'hosting']) {
      const none = await engineOver(profile, null).run({ op: id, input });
      assert.equal(none.error.code, 'CAPABILITY_UNAVAILABLE', `${id} ${profile}`);
      assert.equal(none.error.details.capability, 'environment', `${id} ${profile}`);
      // Each pinned method left out in turn: the others are there, and none of them is called.
      for (const left of methods) {
        const { port, calls } = memoryPort(methods.filter((m) => m !== left), () => { throw new Error('called'); });
        const answer = await engineOver(profile, port).run({ op: id, input });
        assert.equal(answer.ok, false, `${id} ${profile} without ${left}`);
        assert.equal(answer.error.code, 'CAPABILITY_UNAVAILABLE', `${id} ${profile} without ${left}`);
        assert.match(JSON.stringify(answer.error), /environment/, `${id} ${profile} without ${left}`);
        assert.deepEqual(calls, [], `${id} ${profile} without ${left}`);
      }
    }
  }
});

// ai.preflight: the readiness gates, then per feature the effective setting through queryRecords — here the form-fill toolbar is on
// at environment scope though its gate reads off, so it is in effect and gets no admin action.
const READINESS = {
  formFill: { enabled: false, setting: 'FormFillBarUXEnabled', value: '0' },
  nlSearch: { enabled: true, setting: 'EnableNLGridSearch', value: 'true' },
};
function settingsAnswer(method, table, options) {
  if (method === 'getAiReadiness') return READINESS;
  if (table === 'appmodule') return [];
  if (table === 'settingdefinition') {
    return /FormFillBarUXEnabled/.test(options.filter) ? [{ settingdefinitionid: '5e770000-0000-4000-8000-000000000001', defaultvalue: '0' }] : [];
  }
  if (table === 'organizationsetting') return [{ value: '2' }];
  return [];
}

test('ai.preflight answers the report the script prints, from the reads the script made', async () => {
  const { port, calls } = memoryPort(['getAiReadiness', 'queryRecords'], settingsAnswer);
  const answer = await engineOver('local', port).run({ op: 'ai.preflight', input: {} });
  assert.equal(answer.ok, true, JSON.stringify(answer.error));
  assert.equal(answer.result.appError, undefined);
  assert.deepEqual(answer.result.features[0], { feature: 'formFill', enabled: false, setting: 'FormFillBarUXEnabled', effectiveValue: '2', effectiveScope: 'environment', inEffect: true });
  assert.deepEqual(answer.result.adminActions, []);
  assert.deepEqual(calls[0], ['getAiReadiness', {}]);
  assert.ok(calls.slice(1).every(([method]) => method === 'queryRecords'), JSON.stringify(calls));
});

test('ai.preflight names the app to the gates and, when the app cannot be resolved, says why and reads no setting', async () => {
  const { port, calls } = memoryPort(['getAiReadiness', 'queryRecords'], settingsAnswer);
  const answer = await engineOver('local', port).run({ op: 'ai.preflight', input: { app: 'contoso_app' } });
  assert.equal(answer.ok, true, JSON.stringify(answer.error));
  assert.equal(typeof answer.result.appError, 'string');
  assert.deepEqual(calls.map(([method, table]) => (method === 'queryRecords' ? table : method)), ['getAiReadiness', 'appmodule']);
  assert.deepEqual(calls[0], ['getAiReadiness', { appUniqueName: 'contoso_app' }]);
  // Under the safe envelope the environment's words are marked present, the engine's kept.
  const safe = await engineOver('hosting', memoryPort(['getAiReadiness', 'queryRecords'], settingsAnswer).port).run({ op: 'ai.preflight', input: { app: 'contoso_app' } });
  assert.equal(safe.ok, true, JSON.stringify(safe.error));
  assert.deepEqual(safe.result, { features: [{ feature: 'formFill', enabled: false, setting: true }, { feature: 'nlSearch', enabled: true, setting: true }], adminActions: 1, appError: true });
});

test('ai.preflight: a failed readiness read is OPERATION_FAILED carrying the thrown error whole under full diagnostics', async () => {
  const thrown = Object.assign(new Error('refused'), { code: 'CONNECTION_ERROR' });
  const { port } = memoryPort(['getAiReadiness', 'queryRecords'], () => { throw thrown; });
  const answer = await commandLine(port).run({ op: 'ai.preflight', input: {} });
  assert.equal(answer.error.code, 'OPERATION_FAILED');
  assert.equal(answer.error.cause, thrown);
});

// page.sharedCheck: the page backend's scan is the port; the operation judges what it found against the confirmed names.
const OPS_APP = { uniqueName: 'contoso_ops', name: 'Operations', appId: '11111111-0000-4000-8000-000000000001', savedOnly: false };
const HR_APP = { uniqueName: 'contoso_hr', name: '', appId: '11111111-0000-4000-8000-000000000002', savedOnly: true };
const scanOf = (apps) => (method, pageId, appId) => ({ pageId, appId, apps });

test('page.sharedCheck: no other app, every app confirmed (any letter case), and some not confirmed', async () => {
  const run = (apps, confirmed) => {
    const { port, calls } = memoryPort(['pageSharedWith'], scanOf(apps));
    return engineOver('local', port).run({ op: 'page.sharedCheck', input: { pageId: PAGE, appId: APP, confirmed } }).then((answer) => ({ answer, calls }));
  };
  const alone = await run([], []);
  assert.deepEqual(alone.answer.result, { shared: false, pageId: PAGE, appId: APP, apps: [] });
  assert.deepEqual(alone.calls, [['pageSharedWith', PAGE, APP]]);
  const covered = await run([OPS_APP, HR_APP], ['CONTOSO_OPS', 'contoso_hr']);
  assert.deepEqual(covered.answer.result, { shared: true, confirmed: true, pageId: PAGE, appId: APP, apps: [OPS_APP, HR_APP] });
  const partly = await run([OPS_APP, HR_APP], ['contoso_ops']);
  assert.equal(partly.answer.ok, true);
  assert.equal(partly.answer.result.confirmed, false);
  assert.deepEqual(partly.answer.result.unconfirmed, ['contoso_hr']);
  assert.match(partly.answer.result.message, /^this change also affects "Operations" \(contoso_ops\) and contoso_hr \[saved, not published\]: .*Not yet confirmed: contoso_hr\. /);
  // Under the safe envelope the apps are counted and the question marked present: neither names an app.
  const safe = await engineOver('hosting', memoryPort(['pageSharedWith'], scanOf([OPS_APP, HR_APP])).port).run({ op: 'page.sharedCheck', input: { pageId: PAGE, appId: APP, confirmed: [] } });
  assert.equal(safe.ok, true, JSON.stringify(safe.error));
  assert.doesNotMatch(JSON.stringify(safe.result), /contoso|Operations/);
});

test('page.sharedCheck refuses an id that is not a GUID or an empty confirmed name, naming the field, before the scan', async () => {
  for (const [input, field] of [
    [{ pageId: 'page', appId: APP, confirmed: [] }, 'pageId'],
    [{ pageId: PAGE, appId: `{${APP}}`, confirmed: [] }, 'appId'],
    [{ pageId: PAGE, appId: APP, confirmed: ['contoso_ops', ''] }, 'confirmed'],
    [{ pageId: PAGE, appId: APP, confirmed: [7] }, 'confirmed'],
  ]) {
    for (const profile of ['local', 'hosting']) {
      const { port, calls } = memoryPort(['pageSharedWith'], scanOf([]));
      const answer = await engineOver(profile, port).run({ op: 'page.sharedCheck', input });
      assert.equal(answer.error.code, 'INVALID_INPUT', `${profile} ${JSON.stringify(input)}`);
      // The full envelope names the field in its details; the safe one keeps only the findings, which name it too.
      const named = profile === 'local' ? answer.error.details.field : answer.error.details.findings.map((f) => f.path[0]).join();
      assert.equal(named, field, `${profile} ${JSON.stringify(input)}`);
      assert.deepEqual(calls, [], `${profile} ${JSON.stringify(input)}`);
    }
  }
});

test('page.sharedCheck: a failed scan is OPERATION_FAILED carrying the thrown error, with the apps it could not read, whole under full diagnostics', async () => {
  const thrown = Object.assign(new Error('an app could not be read'), { code: 'GENPAGE_APPS_UNREADABLE', unreadableApps: ['contoso_hr'] });
  const { port } = memoryPort(['pageSharedWith'], () => { throw thrown; });
  const answer = await commandLine(port).run({ op: 'page.sharedCheck', input: { pageId: PAGE, appId: APP, confirmed: [] } });
  assert.equal(answer.error.code, 'OPERATION_FAILED');
  assert.equal(answer.error.cause, thrown);
});
// page.baseCheck: the local file and its marker through the files port (an in-memory tree here), the deployed page through the
// environment port. Local only: hosting has it off.
function memoryFiles(tree) {
  const calls = [];
  const plain = { isFile: () => true, isSymbolicLink: () => false, nlink: 1 };
  const record = (name, fn) => (...args) => { calls.push([name, ...args]); return fn(...args); };
  const files = {
    resolve: record('resolve', (p) => (p.startsWith('/') ? p : `/work/${p}`)),
    join: record('join', (...parts) => parts.join('/')),
    dirname: record('dirname', (p) => p.slice(0, p.lastIndexOf('/')) || '.'),
    basename: record('basename', (p) => p.slice(p.lastIndexOf('/') + 1)),
    lstat: record('lstat', (p) => { if (!(p in tree)) throw Object.assign(new Error(`ENOENT: no such file, lstat '${p}'`), { code: 'ENOENT' }); return plain; }),
    readText: record('readText', (p) => tree[p]),
    // Never handed to the operation: a read operation cannot reach a write.
    writeSafe: () => { throw new Error('a read operation wrote'); },
  };
  return { files, calls };
}
const baseEngine = (profile, ports) => E.createEngine(ports, { profile, capabilities: Object.keys(ports), diagnostics: profile === 'local' ? 'full' : 'safe' });
const BASE_INPUT = { pageId: PAGE, appId: APP, file: '/work/page.tsx' };
const { pageHash } = require('../../../../../plugins/model-apps/engine/state/genpage-base.js');
const markerOf = (deployed, local) => JSON.stringify({ version: 1, pageId: PAGE, appId: APP, deployedSha256: pageHash(deployed), localSha256: pageHash(local), source: 'download' });

test('page.baseCheck is on locally and off for hosting; without its files or environment port it is refused naming the port before any read', async () => {
  const { files, calls } = memoryFiles({});
  const reads = [];
  const environment = { pageRead: async (id) => { reads.push(id); return { source: '' }; } };
  const hosted = await baseEngine('hosting', { files, environment }).run({ op: 'page.baseCheck', input: BASE_INPUT });
  assert.equal(hosted.ok, false);
  assert.notEqual(hosted.error.code, 'CAPABILITY_UNAVAILABLE', 'refused by the profile, whatever the host binds');
  for (const [ports, missing] of [[{ environment }, 'files'], [{ files }, 'environment']]) {
    const answer = await baseEngine('local', ports).run({ op: 'page.baseCheck', input: BASE_INPUT });
    assert.equal(answer.error.code, 'CAPABILITY_UNAVAILABLE', missing);
    assert.equal(answer.error.details.capability, missing);
  }
  const noRead = await baseEngine('local', { files: { ...files, readText: undefined }, environment }).run({ op: 'page.baseCheck', input: BASE_INPUT });
  assert.equal(noRead.error.code, 'CAPABILITY_UNAVAILABLE');
  assert.deepEqual([calls, reads], [[], []]);
});

test('page.baseCheck compares the local file, the deployed page and the marker, and hands back the copy to write only when they differ', async () => {
  const local = 'export default 1;\n';
  for (const [deployed, marker, expected] of [
    [local, null, { comparison: { marker: 'absent', deployed: 'unknown', local: 'no-base' }, contentSame: true, lines: { added: 0, removed: 0 } }],
    ['\uFEFFexport default 2;\r\n', markerOf('export default 2;', local), { comparison: { marker: 'present', deployed: 'unchanged', local: 'unchanged' }, contentSame: false, lines: { added: 1, removed: 1 } }],
  ]) {
    const tree = { '/work/page.tsx': local, ...(marker ? { '/work/.page.tsx.genpage-base.json': marker } : {}) };
    const { files } = memoryFiles(tree);
    const reads = [];
    const answer = await baseEngine('local', { files, environment: { pageRead: async (id) => { reads.push(id); return { source: deployed }; } } }).run({ op: 'page.baseCheck', input: BASE_INPUT });
    assert.equal(answer.ok, true, JSON.stringify(answer.error));
    assert.deepEqual(reads, [PAGE]);
    assert.deepEqual(answer.result.comparison, expected.comparison);
    assert.equal(answer.result.contentSame, expected.contentSame);
    assert.deepEqual(answer.result.lines, expected.lines);
    assert.equal(answer.result.localSha256, pageHash(local));
    assert.deepEqual([answer.result.deployedText, answer.result.deployedCopyPath], expected.contentSame ? [undefined, undefined] : [deployed, '/work/page.tsx.deployed.tsx']);
  }
});

test('page.baseCheck: an unreadable local file is INVALID_INPUT naming file before the page is read; an unreadable page is reported, not thrown', async () => {
  const { files } = memoryFiles({});
  const reads = [];
  const environment = { pageRead: async (id) => { reads.push(id); throw new Error('the page could not be read'); } };
  const missing = await baseEngine('local', { files, environment }).run({ op: 'page.baseCheck', input: BASE_INPUT });
  assert.equal(missing.error.code, 'INVALID_INPUT');
  assert.equal(missing.error.details.field, 'file');
  assert.match(missing.error.message, /^could not read \/work\/page\.tsx: ENOENT/);
  assert.deepEqual(reads, []);
  const present = await baseEngine('local', { files: memoryFiles({ '/work/page.tsx': 'x' }).files, environment }).run({ op: 'page.baseCheck', input: BASE_INPUT });
  assert.equal(present.ok, true, JSON.stringify(present.error));
  assert.deepEqual(present.result, { comparison: { marker: 'absent', deployed: 'unknown', local: 'no-base' }, deployedSha256: null, localSha256: pageHash('x'), contentSame: false, downloadError: 'the page could not be read' });
});
test('page.sharedCheck and page.baseCheck refuse a blank id, file or confirmed name, naming the field, before any read', async () => {
  // The command line refuses each of these with its own words before it runs the operation; a direct caller gets the typed refusal.
  for (const [input, field] of [
    [{ pageId: PAGE, appId: APP, confirmed: ['contoso_ops', '  '] }, 'confirmed'],
    [{ pageId: PAGE, appId: APP, confirmed: ['\t'] }, 'confirmed'],
  ]) {
    const { port, calls } = memoryPort(['pageSharedWith'], scanOf([]));
    const answer = await engineOver('local', port).run({ op: 'page.sharedCheck', input });
    assert.equal(answer.ok, false, JSON.stringify(input));
    assert.deepEqual([answer.error.code, answer.error.details.field, calls], ['INVALID_INPUT', field, []], JSON.stringify(input));
  }
  for (const [input, field] of [
    [{ ...BASE_INPUT, pageId: '' }, 'pageId'],
    [{ ...BASE_INPUT, appId: '   ' }, 'appId'],
    [{ ...BASE_INPUT, file: '' }, 'file'],
    [{ ...BASE_INPUT, file: ' \t' }, 'file'],
  ]) {
    const { files, calls } = memoryFiles({ '/work/page.tsx': 'x' });
    const reads = [];
    const answer = await baseEngine('local', { files, environment: { pageRead: async (id) => { reads.push(id); return { source: 'x' }; } } }).run({ op: 'page.baseCheck', input });
    assert.equal(answer.ok, false, JSON.stringify(input));
    assert.deepEqual([answer.error.code, answer.error.details.field, calls, reads], ['INVALID_INPUT', field, [], []], JSON.stringify(input));
  }
});

test('page.baseCheck: a files port that throws something other than an Error is still INVALID_INPUT naming file, its value as the message', async () => {
  for (const thrown of ['the disk is gone', null, 7]) {
    const { files } = memoryFiles({ '/work/page.tsx': 'x' });
    const reads = [];
    const answer = await baseEngine('local', { files: { ...files, readText: () => { throw thrown; } }, environment: { pageRead: async (id) => { reads.push(id); return { source: 'x' }; } } })
      .run({ op: 'page.baseCheck', input: BASE_INPUT });
    assert.equal(answer.ok, false, String(thrown));
    assert.deepEqual([answer.error.code, answer.error.details.field, answer.error.message, reads], ['INVALID_INPUT', 'file', String(thrown), []], String(thrown));
  }
});// table.lookupMetadata: the plugin's lookup reader is the port; the operation holds the names to the rule and answers the tables read.
const LOOKUP_TABLE = { logicalName: 'opportunity', primaryIdAttribute: 'opportunityid', primaryNameAttribute: 'name', lookups: [
  { column: 'customerid', readProperty: '_customerid_value', attributeType: 'Customer', targets: ['account', 'contact'], paths: [], sharedPaths: [] },
] };

test('table.lookupMetadata answers the tables the reader read, and under the safe envelope only counts them', async () => {
  const { port, calls } = memoryPort(['lookupMetadata'], () => ({ ok: true, tables: [LOOKUP_TABLE] }));
  const answer = await engineOver('local', port).run({ op: 'table.lookupMetadata', input: { tables: ['opportunity', 'account'] } });
  assert.deepEqual(answer.result, { tables: [LOOKUP_TABLE] });
  assert.deepEqual(calls, [['lookupMetadata', ['opportunity', 'account']]]);
  const safe = await engineOver('hosting', memoryPort(['lookupMetadata'], () => ({ ok: true, tables: [LOOKUP_TABLE] })).port).run({ op: 'table.lookupMetadata', input: { tables: ['opportunity'] } });
  assert.equal(safe.ok, true, JSON.stringify(safe.error));
  assert.deepEqual(safe.result, { tables: 1 });
});

test('table.lookupMetadata refuses no table, or a name that is not a table logical name, naming the field, before the read', async () => {
  for (const tables of [[], ['Opportunity'], ['opportunity', 'bad-name'], [7]]) {
    for (const profile of ['local', 'hosting']) {
      const { port, calls } = memoryPort(['lookupMetadata'], () => ({ ok: true, tables: [] }));
      const answer = await engineOver(profile, port).run({ op: 'table.lookupMetadata', input: { tables } });
      assert.equal(answer.error.code, 'INVALID_INPUT', `${profile} ${JSON.stringify(tables)}`);
      const named = profile === 'local' ? answer.error.details.field : answer.error.details.findings.map((f) => f.path[0]).join();
      assert.equal(named, 'tables', `${profile} ${JSON.stringify(tables)}`);
      assert.deepEqual(calls, [], `${profile} ${JSON.stringify(tables)}`);
    }
  }
});

test('table.lookupMetadata: a failed or incomplete read is OPERATION_FAILED carrying the thrown error and its code, whole under full diagnostics', async () => {
  const thrown = Object.assign(new Error('opportunity: the environment has no table with this logical name'), { code: 'LOOKUP_TABLE_NOT_FOUND' });
  const { port } = memoryPort(['lookupMetadata'], () => { throw thrown; });
  const answer = await commandLine(port).run({ op: 'table.lookupMetadata', input: { tables: ['opportunity'] } });
  assert.equal(answer.error.code, 'OPERATION_FAILED');
  assert.equal(answer.error.cause, thrown);
});
// app.commandStates: the environment's raw reader is the port — here the plugin's own raw client over the fake environment the command
// line's tests read (scripts/tests/helpers/command-state-org.js), so the GETs the operation sends are the ones the script sent.
const { createAzHttpClient } = require('../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { createCommandStateOrg, commandRow, ORIGIN, APP_ID } = require('../../scripts/tests/helpers/command-state-org.js');
const NOTE = '44444444-4444-4444-8444-444444444444';
const commandOrg = () => createCommandStateOrg({ tables: { contoso_note: { metadataId: NOTE } }, rows: [commandRow('55555555-5555-4555-8555-555555555555', 'contoso_note', NOTE, { _appmoduleid_value: APP_ID })] });
function commandPort(org) {
  const client = createAzHttpClient(ORIGIN, { getToken: () => 'test-token', request: org.request, sleep: async () => {} });
  return memoryPort(['commandStateGet', 'apiUrl'], (method, arg) => (method === 'apiUrl' ? `${ORIGIN}/api/data/v9.2${arg}` : client.get(arg)));
}

test('app.commandStates answers the buttons the reader read, in the GETs the command line sends, and under the safe envelope only counts them', async () => {
  const org = commandOrg();
  const { port, calls } = commandPort(org);
  const answer = await engineOver('local', port).run({ op: 'app.commandStates', input: { app: 'contoso_Support', entity: 'Contoso_Note', location: 'MainTab' } });
  assert.equal(answer.ok, true, JSON.stringify(answer.error));
  assert.deepEqual(answer.result.app, { uniqueName: 'contoso_Support', appId: APP_ID });
  assert.equal(answer.result.entity, 'Contoso_Note');
  assert.equal(answer.result.count, answer.result.commands.length);
  assert.deepEqual(org.unexpected, []);
  assert.ok(org.requests.every((r) => r.method === 'GET'));
  assert.deepEqual(calls.filter(([m]) => m === 'commandStateGet').map(([, url]) => url), org.requests.map((r) => r.url));
  const safe = await engineOver('hosting', commandPort(commandOrg()).port).run({ op: 'app.commandStates', input: { app: 'contoso_Support' } });
  assert.equal(safe.ok, true, JSON.stringify(safe.error));
  assert.deepEqual(Object.keys(safe.result).sort(), ['app', 'candidates', 'commands', 'count', 'optimisticConcurrency', 'tables']);
  assert.equal(typeof safe.result.commands, 'number');
  assert.equal(typeof safe.result.tables, 'number');
});

test('app.commandStates refuses an entity that is not a table logical name, or a bar it does not know, naming the field, before any read', async () => {
  for (const [input, field] of [[{ entity: 'bad-name' }, 'entity'], [{ location: 'SideBar' }, 'location'], [{ entity: '1x', location: 'x' }, 'entity,location']]) {
    for (const profile of ['local', 'hosting']) {
      const { port, calls } = memoryPort(['commandStateGet', 'apiUrl'], () => { throw new Error('called'); });
      const answer = await engineOver(profile, port).run({ op: 'app.commandStates', input: { app: 'contoso_Support', ...input } });
      assert.equal(answer.error.code, 'INVALID_INPUT', `${profile} ${JSON.stringify(input)}`);
      const named = profile === 'local' ? answer.error.details.field : answer.error.details.findings.map((f) => f.path[0]).join();
      assert.equal(named, profile === 'local' ? field.split(',')[0] : field, `${profile} ${JSON.stringify(input)}`);
      assert.deepEqual(calls, [], `${profile} ${JSON.stringify(input)}`);
    }
  }
});

test('app.commandStates: an app the environment does not have is OPERATION_FAILED carrying the reader\'s command-state error, whole under full diagnostics', async () => {
  const { port } = commandPort(createCommandStateOrg({ apps: [] }));
  const answer = await commandLine(port).run({ op: 'app.commandStates', input: { app: 'contoso_Missing' } });
  assert.equal(answer.error.code, 'OPERATION_FAILED');
  assert.match(answer.error.cause.code, /^command-state-/);
});

// connector.describe: the SDK-first read with its pac fallback is the port; the operation holds the question to the command line's rules
// and prints the answer's own JSON with the plugin's `source` and `fallback`.
const CONNECTION = 'shared-office365users-0f8fad5b';
test('connector.describe asks the reader the normalized question and answers its JSON, the plugin\'s words last; safe, only counts', async () => {
  const fallback = { code: 'CONNECTIVITY_NOT_CONFIGURED', message: 'not configured' };
  const { port, calls } = memoryPort(['connectorAnswer'], () => ({ source: 'pac', fallback, value: { operation: 'MyProfile_V2', parameters: [{ name: 'id' }], response: {}, source: 'x', ok: false } }));
  const input = { form: 'operation', connector: '/providers/Microsoft.PowerApps/apis/shared_office365users', connectionId: CONNECTION, operation: 'MyProfile_V2' };
  const answer = await engineOver('local', port).run({ op: 'connector.describe', input });
  assert.equal(JSON.stringify(answer.result), JSON.stringify({ operation: 'MyProfile_V2', parameters: [{ name: 'id' }], response: {}, source: 'pac', fallback }));
  assert.deepEqual(calls, [['connectorAnswer', { form: 'operation', connector: 'shared_office365users', connectionId: CONNECTION, operation: 'MyProfile_V2' }]]);
  const safe = await engineOver('hosting', memoryPort(['connectorAnswer'], () => ({ source: 'sdk', value: { operations: [{ name: 'a' }, { name: 'b' }] } })).port)
    .run({ op: 'connector.describe', input: { form: 'operations', connector: 'shared_office365users', connectionId: CONNECTION } });
  assert.equal(safe.ok, true, JSON.stringify(safe.error));
  assert.deepEqual(safe.result, { operations: 2, source: 'sdk' });
});

test('connector.describe refuses a question the command line would not ask, naming the field, before the read', async () => {
  const base = { form: 'operations', connector: 'shared_sql', connectionId: CONNECTION };
  for (const [input, field] of [
    [{ ...base, form: 'list' }, 'form'], [{ ...base, connector: '..' }, 'connector'], [{ ...base, connectionId: 'a b' }, 'connectionId'],
    [{ ...base, form: 'operation' }, 'operation'], [{ ...base, form: 'operation', operation: '-x' }, 'operation'], [{ ...base, operation: 'X' }, 'operation'],
    [{ ...base, form: 'table', dataset: 'd' }, 'table'], [{ ...base, dataset: 'd', table: 't' }, 'dataset,table'],
  ]) {
    for (const profile of ['local', 'hosting']) {
      const { port, calls } = memoryPort(['connectorAnswer'], () => { throw new Error('called'); });
      const answer = await engineOver(profile, port).run({ op: 'connector.describe', input });
      assert.equal(answer.error.code, 'INVALID_INPUT', `${profile} ${JSON.stringify(input)}`);
      const named = profile === 'local' ? answer.error.details.field : answer.error.details.findings.map((f) => f.path[0]).join();
      assert.equal(named, profile === 'local' ? field.split(',')[0] : field, `${profile} ${JSON.stringify(input)}`);
      assert.deepEqual(calls, [], `${profile} ${JSON.stringify(input)}`);
    }
  }
});

test('connector.describe: a failed read is OPERATION_FAILED carrying the thrown error, its code and fallback, whole under full diagnostics', async () => {
  const thrown = Object.assign(new Error('pac failed'), { code: 'PAC_FAILED', fallback: { code: 'CONNECTIVITY_NOT_CONFIGURED', message: 'm' } });
  const { port } = memoryPort(['connectorAnswer'], () => { throw thrown; });
  const answer = await commandLine(port).run({ op: 'connector.describe', input: { form: 'operations', connector: 'shared_sql', connectionId: CONNECTION } });
  assert.equal(answer.error.code, 'OPERATION_FAILED');
  assert.equal(answer.error.cause, thrown);
});

// connection.list: the connections (SDK first, pac when the SDK's route refuses) and the connection references are the port's two
// reads; the operation reads them in that order and orders the connections bound by a reference first.
const SDK_ROWS = [
  { connectionId: 'shared-office365users-2', connectorId: '/providers/Microsoft.PowerApps/apis/shared_office365users', displayName: 'Users' },
  { connectionId: 'shared-sql-1', connectorId: '/providers/Microsoft.PowerApps/apis/shared_sql', displayName: 'Sql' },
];
const REF_ROWS = [
  { connectionreferencelogicalname: 'new_sql', connectorid: '/providers/Microsoft.PowerApps/apis/shared_sql', connectionid: 'shared-sql-1' },
  { connectionreferencelogicalname: '', connectorid: 'x' },
  { connectionreferencelogicalname: 'new_users', connectorid: '/providers/Microsoft.PowerApps/apis/shared_office365users' },
];
// The host's collation is a synchronous port method (the command line binds String#localeCompare).
const withCollation = (memory) => Object.assign(memory, { port: Object.assign(memory.port, { compareNames: (a, b) => a.localeCompare(b) }) });
test('connection.list reads the connections then the references, bound connections first in the host\'s order; safe, only counts and the source', async () => {
  const fallback = { code: 'CONNECTIVITY_CLOUD_UNSUPPORTED', message: 'test cloud' };
  const answer = (fallbackOf) => (method) => (method === 'connections' ? { source: fallbackOf ? 'pac' : 'sdk', value: SDK_ROWS, ...(fallbackOf ? { fallback: fallbackOf } : {}) } : REF_ROWS);
  const { port, calls } = withCollation(memoryPort(['connectionReferences', 'connections'], answer(fallback)));
  const full = await engineOver('local', port).run({ op: 'connection.list', input: {} });
  assert.equal(JSON.stringify(full.result), JSON.stringify({
    connections: [
      { ...SDK_ROWS[1], readyToBind: true, connectionReferences: ['new_sql'] },
      { ...SDK_ROWS[0], readyToBind: false, connectionReferences: ['new_users'] },
    ],
    connectionReferences: [
      { logicalName: 'new_sql', connectorId: '/providers/Microsoft.PowerApps/apis/shared_sql', connectionId: 'shared-sql-1' },
      { logicalName: 'new_users', connectorId: '/providers/Microsoft.PowerApps/apis/shared_office365users', connectionId: null },
    ],
    connectionsSource: 'pac',
    connectionsFallback: fallback,
  }));
  assert.deepEqual(calls, [['connections'], ['connectionReferences']]);
  const safe = await engineOver('hosting', withCollation(memoryPort(['connectionReferences', 'connections'], answer(null))).port).run({ op: 'connection.list', input: {} });
  assert.equal(safe.ok, true, JSON.stringify(safe.error));
  assert.deepEqual(safe.result, { connections: 2, connectionReferences: 2, connectionsSource: 'sdk' });
});

test('connection.list: a failed read is OPERATION_FAILED carrying the thrown error, and nothing after it is read', async () => {
  const thrown = Object.assign(new Error('pac connection list failed (exit 1)'), { fallback: { code: 'CONNECTIVITY_NOT_CONFIGURED', message: 'm' } });
  const { port, calls } = withCollation(memoryPort(['connectionReferences', 'connections'], () => { throw thrown; }));
  const answer = await commandLine(port).run({ op: 'connection.list', input: {} });
  assert.equal(answer.error.code, 'OPERATION_FAILED');
  assert.equal(answer.error.cause, thrown);
  assert.deepEqual(calls, [['connections']]);
});
test('a failed read answers a host that embeds the engine in the command line\'s words, without the thrown value', async () => {
  const failing = () => memoryPort(['getAiReadiness', 'queryRecords'], () => { throw Object.assign(new Error('refused'), { code: 'CONNECTION_ERROR' }); }).port;
  const request = { op: 'ai.preflight', input: {} };
  const embedded = await engineOver('local', failing()).run(request);
  const printed = await commandLine(failing()).run(request);
  assert.deepEqual(JSON.parse(JSON.stringify(embedded)), JSON.parse(JSON.stringify(printed)));
  assert.equal(embedded.error.message, 'refused');
  assert.ok(printed.error.cause instanceof Error);
  assert.equal(Object.getOwnPropertyDescriptor(embedded.error, 'cause'), undefined);
});
