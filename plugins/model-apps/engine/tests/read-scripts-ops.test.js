'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The read scripts' operations run through the engine's one pipeline on Node, over in-memory ports:
//   - both profiles list each one (on for a host that binds its ports);
//   - a host with no environment port, or one missing a method the operation calls, is refused CAPABILITY_UNAVAILABLE naming the
//     port, before any call;
//   - a failed read is OPERATION_FAILED carrying the thrown error whole under full diagnostics (the command line prints its words),
//     and nothing after it is read.
// What each answers is pinned through its command line (scripts/tests/reads-pinned.test.js); the same calls leaving a bare-V8 host
// are proven by engine/tests/read-scripts-bare-v8.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { registeredEngine } = require('./helpers/registered-engine.js');
const { SERVICES } = require('./helpers/node-url-facts.js');

const { engine: E } = registeredEngine();
const engineOver = (profile, port) => E.createEngine(port ? { environment: port } : {}, {
  profile, capabilities: port ? ['environment'] : [], diagnostics: profile === 'local' ? 'full' : 'safe', services: SERVICES,
});

/** A port with `methods`, each recording its call and answering `answer(method, args)`; compareNames is code-unit order. */
function memoryPort(methods, answer) {
  const calls = [];
  const port = { compareNames: (a, b) => (a < b ? -1 : a > b ? 1 : 0) };
  for (const name of methods.filter((m) => m !== 'compareNames')) port[name] = async (...args) => { calls.push([name, ...args]); return answer(name, args); };
  return { port, calls };
}

// [operation, input, the methods its port is called with]
const READ_OPS = [
  ['customApi.list', { entities: ['account'] }, ['compareNames', 'customApiQuery', 'origin']],
  ['language.list', {}, ['environmentLanguages', 'languageName']],
  ['table.list', { terms: ['account'] }, ['findTables']],
  ['solution.inspect', { solution: 'ContosoCore' }, ['makeSdk', 'sdkHttpClient']],
];

test('each read script operation is registered, and both profiles list it on', () => {
  for (const profile of ['local', 'hosting']) {
    const listed = engineOver(profile, memoryPort([], () => null).port).describe().operations.map((o) => o.id);
    for (const [op] of READ_OPS) assert.ok(listed.includes(op), `${op} ${profile}`);
  }
});

test('a missing environment port, or one without a method the operation calls, is refused naming the port before any call', async () => {
  for (const [op, input, methods] of READ_OPS) {
    for (const profile of ['local', 'hosting']) {
      const none = await engineOver(profile, null).run({ op, input });
      assert.equal(none.error.code, 'CAPABILITY_UNAVAILABLE', `${op} ${profile}`);
      assert.match(JSON.stringify(none.error), /environment/, `${op} ${profile}`);
      for (const missing of methods) {
        const { port, calls } = memoryPort(methods.filter((m) => m !== missing), () => { throw new Error('no call expected'); });
        if (missing === 'compareNames') delete port.compareNames;
        const answer = await engineOver(profile, port).run({ op, input });
        assert.equal(answer.error.code, 'CAPABILITY_UNAVAILABLE', `${op} ${profile} without ${missing}`);
        assert.match(JSON.stringify(answer.error), /environment/, `${op} ${profile} without ${missing}`);
        assert.deepEqual(calls, [], `${op} ${profile} without ${missing}`);
      }
    }
  }
});

test('customApi.list: a failed read is OPERATION_FAILED carrying the thrown error, and nothing after it is asked', async () => {
  const thrown = Object.assign(new Error('List custom APIs failed: HTTP 404'), { code: 'NOT_FOUND' });
  const { port, calls } = memoryPort(['customApiQuery', 'origin'], () => { throw thrown; });
  const answer = await engineOver('local', port).run({ op: 'customApi.list', input: {} });
  assert.equal(answer.error.code, 'OPERATION_FAILED');
  assert.equal(answer.error.cause, thrown);
  assert.deepEqual(calls.map((c) => c[0]), ['customApiQuery']);
  // No tables: Global APIs only.
  assert.match(decodeURIComponent(calls[0][1]), /\$filter=isprivate eq false and \(bindingtype eq 0\)&/);
});

test('customApi.list: metadata the listing cannot trust is refused in the command line\'s words; a safe answer only counts', async () => {
  const unread = memoryPort(['customApiQuery', 'origin'], () => ({ value: [{ uniquename: 'x', isprivate: 'no' }] }));
  const refused = await engineOver('local', unread.port).run({ op: 'customApi.list', input: {} });
  assert.equal(refused.error.cause.message, 'Custom API privacy metadata is unreadable.');
  const listed = memoryPort(['customApiQuery', 'origin'], () => ({ value: [{ uniquename: 'contoso_A', isprivate: false, bindingtype: 0, CustomAPIRequestParameters: [], CustomAPIResponseProperties: [] }] }));
  const safe = await engineOver('hosting', listed.port).run({ op: 'customApi.list', input: { entities: ['account'] } });
  assert.deepEqual(safe.result, { customApis: 1 });
  // `origin` is asked only when an API carries a relationship link; this one carries none.
  assert.deepEqual(listed.calls.map((c) => c[0]), ['customApiQuery']);
});

test('language.list: an answer that is no list of languages is OPERATION_FAILED carrying the thrown error; names are asked per code', async () => {
  const bad = memoryPort(['environmentLanguages', 'languageName'], () => ({ baseLanguage: '1033' }));
  const refused = await engineOver('local', bad.port).run({ op: 'language.list', input: {} });
  assert.equal(refused.error.code, 'OPERATION_FAILED');
  assert.match(refused.error.cause.message, /expects \{ baseLanguage: number, provisioned: number\[\] \}/);
  assert.deepEqual(bad.calls, [['environmentLanguages']]);
  // languageName is synchronous: the host's English name, or no text where it has none (then null, never guessed).
  const names = { 'en-US': 'English (United States)' };
  const port = { environmentLanguages: async () => ({ baseLanguage: 1033, provisioned: [1033, 1025, 4096] }), languageName: (code) => names[code] };
  const full = await engineOver('local', port).run({ op: 'language.list', input: {} });
  assert.deepEqual(full.result.languages.map((l) => [l.lcid, l.code, l.name]), [[1033, 'en-US', 'English (United States)'], [1025, 'ar-SA', null], [4096, null, null]]);
  assert.deepEqual(full.result.unmapped, [4096]);
  const safe = await engineOver('hosting', port).run({ op: 'language.list', input: {} });
  assert.deepEqual(safe.result, { baseLanguage: true, languages: 3, unmapped: 1, summary: 3 });
});

test('table.list: a type outside custom|standard|all is INVALID_INPUT before any read; a failed read is OPERATION_FAILED carrying the thrown error', async () => {
  const port = memoryPort(['findTables'], () => []);
  const refused = await engineOver('local', port.port).run({ op: 'table.list', input: { terms: ['a'], type: 'other' } });
  assert.equal(refused.error.code, 'INVALID_INPUT');
  assert.deepEqual(port.calls, []);
  const thrown = Object.assign(new Error('the table list is unreadable'), { code: 'TABLES_UNREADABLE' });
  const failing = await engineOver('local', { findTables: async () => { throw thrown; } }).run({ op: 'table.list', input: { terms: ['a', 'b'] } });
  assert.equal(failing.error.code, 'OPERATION_FAILED');
  assert.equal(failing.error.cause, thrown);
});

test('table.list: --exact reads the list once and names the terms no table has; standard drops the custom rows; custom is the port\'s option', async () => {
  const rows = [{ logicalName: 'account', schemaName: 'Account', displayName: 'Account', isCustom: false }, { logicalName: 'cr_ticket', schemaName: 'cr_Ticket', isCustom: true }];
  const exact = memoryPort(['findTables'], () => rows);
  const found = await engineOver('local', exact.port).run({ op: 'table.list', input: { terms: ['CR_Ticket', 'incident'], exact: true } });
  assert.deepEqual(found.result, { search: ['CR_Ticket', 'incident'], exact: true, count: 1, tables: [{ logicalName: 'cr_ticket', displayName: '', schemaName: 'cr_Ticket', isCustom: true }], missing: ['incident'] });
  assert.deepEqual(exact.calls, [['findTables', undefined, undefined]]);
  const standard = await engineOver('local', memoryPort(['findTables'], () => rows).port).run({ op: 'table.list', input: { type: 'standard' } });
  assert.deepEqual(standard.result.tables.map((t) => t.logicalName), ['account']);
  const custom = memoryPort(['findTables'], () => rows);
  await engineOver('local', custom.port).run({ op: 'table.list', input: { terms: ['cr'], type: 'custom' } });
  assert.deepEqual(custom.calls, [['findTables', 'cr', { customOnly: true }]]);
  const safe = await engineOver('hosting', memoryPort(['findTables'], () => rows).port).run({ op: 'table.list', input: { terms: ['a'], type: 'all' } });
  assert.deepEqual(safe.result, { search: 1, type: 'all', count: 2, tables: 2 });
});

test('solution.inspect: the SDK is made over the read-only wrapper of the port\'s client, a write is refused unsent, and a safe answer only counts', async () => {
  const sent = [];
  const client = { get: async (url) => { sent.push(['GET', url]); return { data: {} }; }, post: async (url) => { sent.push(['POST', url]); return {}; } };
  const handed = [];
  const port = {
    sdkHttpClient: () => client,
    makeSdk(readOnly) {
      handed.push(readOnly);
      return {
        getSolution: async (name) => { await readOnly.get(`solutions?name=${name}`); return { solutionId: 's1', uniqueName: name, friendlyName: 'Core', version: '1.0.0.0', isManaged: false, publisherUniqueName: 'contoso' }; },
        initWorkspace: async () => {},
        fetchSolution: async () => { await readOnly.post('solutions(s1)/Microsoft.Dynamics.CRM.Export').catch(() => {}); return { summaries: [{ type: 'form', id: 'f1', name: 'Main', entityLogicalName: 'account' }], skipped: [] }; },
      };
    },
  };
  const full = await engineOver('local', port).run({ op: 'solution.inspect', input: { solution: ' ContosoCore ', includeArtifacts: true } });
  assert.equal(full.ok, true, JSON.stringify(full.error));
  assert.notEqual(handed[0], client);
  assert.deepEqual(sent, [['GET', 'solutions?name=ContosoCore']]);
  assert.equal(full.result.ok, false);
  assert.deepEqual(full.result.cost, { gets: 1, refusedWrites: 1 });
  assert.deepEqual(full.result.inventory.byKind, { form: 1 });
  const safe = await engineOver('hosting', port).run({ op: 'solution.inspect', input: { solution: 'ContosoCore' } });
  assert.deepEqual(safe.result, { ok: true, solution: true, cost: { gets: 1, refusedWrites: 0 } });
  // A failed read is the answer's finding, in fixed words: the operation itself succeeds.
  const failing = { sdkHttpClient: () => client, makeSdk: () => ({ getSolution: async () => { throw Object.assign(new Error('row "Contoso secret" not found'), { statusCode: 404 }); } }) };
  const missing = await engineOver('local', failing).run({ op: 'solution.inspect', input: { solution: 'Missing' } });
  assert.equal(missing.ok, true);
  assert.equal(missing.result.error.code, 'SOLUTION_READ_FAILED');
  assert.doesNotMatch(JSON.stringify(missing.result), /secret/);
});

// spec.writeDoc's files port, in memory: POSIX path math rooted at /work, a map of files, and every call in order.
function memoryFiles(stored) {
  const calls = [];
  const norm = (p) => p.replace(/\/+/g, '/');
  const record = (name, fn) => (...args) => { calls.push([name, ...args]); return fn(...args); };
  const files = {
    resolve: record('resolve', (p) => norm(p.startsWith('/') ? p : `/work/${p}`)),
    dirname: record('dirname', (p) => p.slice(0, p.lastIndexOf('/')) || '/'),
    join: record('join', (...parts) => norm(parts.join('/'))),
    readText: record('readText', (p) => { if (!(p in stored)) throw new Error(`ENOENT: no such file, open '${p}'`); return stored[p]; }),
    safeDir: record('safeDir', () => {}),
    writeSafe: record('writeSafe', (p, text) => { stored[p] = text; }),
  };
  return { files, calls };
}
const docEngine = (profile, ports) => E.createEngine(ports, {
  profile, capabilities: Object.keys(ports), diagnostics: profile === 'local' ? 'full' : 'safe', services: SERVICES,
});

test('spec.writeDoc: off in the hosting profile; locally a missing files or environment port is refused naming it before any call', async () => {
  const hosted = await docEngine('hosting', { files: memoryFiles({}).files }).run({ op: 'spec.writeDoc', input: { specFile: 'app/app-spec.json' } });
  assert.equal(hosted.error.code, 'NOT_ENABLED_IN_PROFILE');
  const none = await docEngine('local', {}).run({ op: 'spec.writeDoc', input: { specFile: 'app/app-spec.json' } });
  assert.equal(none.error.code, 'CAPABILITY_UNAVAILABLE');
  assert.match(JSON.stringify(none.error), /files/);
  for (const missing of ['resolve', 'dirname', 'join', 'readText', 'safeDir', 'writeSafe']) {
    const { files, calls } = memoryFiles({});
    delete files[missing];
    const answer = await docEngine('local', { files }).run({ op: 'spec.writeDoc', input: { specFile: 'app/app-spec.json' } });
    assert.equal(answer.error.code, 'CAPABILITY_UNAVAILABLE', missing);
    assert.deepEqual(calls, [], missing);
  }
  const { files, calls } = memoryFiles({});
  const noEnv = await docEngine('local', { files }).run({ op: 'spec.writeDoc', input: { specFile: 'app/app-spec.json', envUrl: 'https://contoso.crm.dynamics.com' } });
  assert.equal(noEnv.error.code, 'CAPABILITY_UNAVAILABLE');
  assert.match(JSON.stringify(noEnv.error), /environment/);
  assert.deepEqual(calls, []);
});

test('spec.writeDoc: writes spec.render\'s document beside the spec (or at out), after the environment read; an unreadable spec is SPEC_INVALID, unwritten', async () => {
  const spec = { schemaVersion: 2, app: { name: 'Contoso', uniqueName: 'contoso_app' }, tables: [] };
  const stored = { '/work/app/app-spec.json': JSON.stringify(spec) };
  const { files, calls } = memoryFiles(stored);
  const reads = [];
  const environment = { readAppAccess: async (envUrl, s) => { reads.push([envUrl, s.app.uniqueName, calls.length]); return { state: 'absent', appUnique: 'contoso_app' }; } };
  const envUrl = 'https://contoso.crm.dynamics.com';
  const answer = await docEngine('local', { files, environment }).run({ op: 'spec.writeDoc', input: { specFile: 'app/app-spec.json', envUrl } });
  assert.equal(answer.ok, true, JSON.stringify(answer.error));
  const rendered = await docEngine('local', { environment }).run({ op: 'spec.render', input: { view: 'doc', spec, envUrl } });
  assert.equal(stored['/work/app/model-app-plan.md'], rendered.result.markdown);
  assert.deepEqual(answer.result, { docPath: '/work/app/model-app-plan.md', bytes: Buffer.byteLength(rendered.result.markdown, 'utf8'), warnings: rendered.result.gaps });
  // The environment was read after the spec and before anything was written.
  assert.deepEqual(reads[0], [envUrl, 'contoso_app', 2]);
  assert.deepEqual(calls.map((c) => c[0]), ['resolve', 'readText', 'dirname', 'join', 'dirname', 'safeDir', 'writeSafe']);
  const out = await docEngine('local', { files }).run({ op: 'spec.writeDoc', input: { specFile: '/work/app/app-spec.json', out: 'docs/plan.md' } });
  assert.equal(out.result.docPath, '/work/docs/plan.md');
  const unlabelled = await docEngine('local', {}).run({ op: 'spec.render', input: { view: 'doc', spec } });
  assert.equal(stored['/work/docs/plan.md'], unlabelled.result.markdown);
  const bad = memoryFiles({ '/work/app/app-spec.json': '{ not json' });
  const refused = await docEngine('local', { files: bad.files }).run({ op: 'spec.writeDoc', input: { specFile: 'app/app-spec.json' } });
  assert.equal(refused.error.code, 'SPEC_INVALID');
  assert.match(refused.error.message, /^cannot read app spec at \/work\/app\/app-spec\.json: /);
  assert.deepEqual(bad.calls.map((c) => c[0]), ['resolve', 'readText']);
  // A write the files port refuses is OPERATION_FAILED carrying the thrown error whole.
  const linked = memoryFiles({ '/work/app/app-spec.json': '{}' });
  const thrown = new Error('refusing to write through a link');
  linked.files.writeSafe = () => { throw thrown; };
  const failed = await docEngine('local', { files: linked.files }).run({ op: 'spec.writeDoc', input: { specFile: 'app/app-spec.json' } });
  assert.equal(failed.error.code, 'OPERATION_FAILED');
  assert.equal(failed.error.cause, thrown);
});
