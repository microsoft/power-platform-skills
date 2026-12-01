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
