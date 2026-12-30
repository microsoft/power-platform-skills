'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The COMMAND LINE's reading of what a run hands back (scripts/host/command-line-redaction.js), through the engine as the command
// line's host composes it (helpers/command-line-engine.js): what it has always been, to the letter. A host that embeds the engine is
// read by the engine's own rule instead (redaction-engine-rule.test.js).
//
// An operation answers plain JSON-serializable data, whether or not its run obtained a token: a value that is not (a Map, a typed
// array, a class instance) is refused either way, so such a defect fails in a test with no token, not first in a live run that holds
// one. An Error is the one non-plain value with a known shape. Once a run has obtained a token, everything it hands back is copied
// with that token taken out, an Error becoming a plain object of its scrubbed fields; a run that obtained none holds nothing to
// scrub, and hands back the very values it was given.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { createRedactionScope } = require('../../../../../plugins/model-apps/scripts/host/command-line-redaction.js');
const { CODES } = require('../../../../../plugins/model-apps/engine/index.js');
const { redactTokens } = require('../../../../../plugins/model-apps/engine/contract/output-redaction.js');
const { createCommandLineEngine: createEngine } = require('./helpers/command-line-engine.js');
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');
const { withVerifyRun } = require('./helpers/verify-environment.js');

const TOKEN = 'synthetic-token-value-0123456789abcdef';
const scoped = () => {
  const scope = createRedactionScope();
  scope.note(TOKEN);
  return scope;
};
const holdsToken = (value) => JSON.stringify(value).includes(TOKEN);

// Every kind of value that is not plain data, each made fresh.
function notPlainData() {
  class Holder { constructor() { this.token = TOKEN; } }
  const cycle = { name: 'loop' };
  cycle.self = cycle;
  return [
    new Map([['k', TOKEN]]), new Set([TOKEN]), new WeakMap(), new Uint8Array(4), Buffer.from(TOKEN), new ArrayBuffer(8), new DataView(new ArrayBuffer(8)),
    new Date(0), /x/, Promise.resolve(TOKEN), new Holder(), new String(TOKEN), () => TOKEN, Symbol('s'), 10n, cycle,
  ];
}
const kindName = (value) => (typeof value === 'symbol' ? 'symbol' : Object.prototype.toString.call(value));

test('a scope that noted no secret hands back the very value when it is plain data, an Error included, and refuses any other', () => {
  const scope = createRedactionScope();
  for (const value of [{ a: TOKEN, list: [1, null, { b: true }] }, [TOKEN], TOKEN, 1, null, undefined, new Error(TOKEN), { error: new TypeError(TOKEN) }]) {
    assert.equal(scope.scrub(value), value);
  }
  for (const value of notPlainData()) {
    assert.throws(() => scope.scrub({ at: [value] }), (error) => {
      assert.equal(error.code, CODES.NOT_PLAIN_DATA);
      assert.match(error.message, /^the value\.at\[0\]\S* is /, 'it says where (a cycle where it closes)');
      return true;
    }, kindName(value));
  }
});

// The walk that only looks (no secret noted) and the walk that copies are two functions over one rule: what each refuses, and how it says where, is the same.
test('a scope that noted no secret makes nothing of what it hands back, and refuses in the words of the one that copies', () => {
  const plan = { ok: true, items: Array.from({ length: 500 }, (_, i) => ({ phase: 'data-model', label: `column ${i}` })), error: Object.assign(new Error('e', { cause: new TypeError('c') }), { status: 4 }) };
  const { defineProperty } = Object;
  const made = (scope) => {
    let defined = 0;
    Object.defineProperty = (...args) => { defined += 1; return defineProperty(...args); };
    try { scope.scrub(plan); } finally { Object.defineProperty = defineProperty; }
    return defined;
  };
  assert.equal(made(createRedactionScope()), 0, 'nothing is copied to be dropped');
  assert.ok(made(scoped()) > 1000, 'a run that holds a token copies every member (control)');
  const words = (scope, value) => { try { scope.scrub(value, 'result'); return null; } catch (error) { return [error.code, error.message]; } };
  for (const value of notPlainData()) {
    for (const at of [value, [value], { list: [1, { 'a key': value }] }, Object.assign(new Error('e'), { detail: [value] }), new Error('e', { cause: { value } }), new AggregateError([value], 'many')]) {
      const said = words(createRedactionScope(), at);
      assert.equal(said[0], CODES.NOT_PLAIN_DATA, kindName(value));
      assert.deepEqual(said, words(scoped(), at), kindName(value));
    }
  }
  // The reads are the same, in the same order: each member once, an object's before what they hold.
  const reads = (scope) => {
    const seen = [];
    const member = (name, value) => ({ enumerable: true, get() { seen.push(name); return value; } });
    scope.scrub(Object.defineProperties({}, { a: member('a', Object.defineProperties({}, { deep: member('deep', 1) })), b: member('b', [2]) }));
    return seen;
  };
  assert.deepEqual(reads(createRedactionScope()), ['a', 'b', 'deep']);
  assert.deepEqual(reads(scoped()), ['a', 'b', 'deep']);
  // One object in two places is no cycle.
  const twice = { n: 1 };
  assert.equal(words(createRedactionScope(), [twice, twice, { twice }]), null);
});

test('strings, arrays and plain objects — of another realm too, or with no prototype — are copied with the secret taken out', () => {
  const scope = scoped();
  const other = vm.runInNewContext('(t) => ({ list: [t, { deep: t }], n: 1, ok: true, none: null })')(TOKEN);
  const bare = Object.assign(Object.create(null), { [`key ${TOKEN}`]: `value ${TOKEN}` });
  const out = scope.scrub({ other, bare, text: `a ${TOKEN} b`, missing: undefined });
  assert.deepEqual(JSON.parse(JSON.stringify(out)), {
    other: { list: ['[REDACTED]', { deep: '[REDACTED]' }], n: 1, ok: true, none: null },
    bare: { 'key [REDACTED]': 'value [REDACTED]' },
    text: 'a [REDACTED] b',
  });
  assert.ok('missing' in out, 'a key whose value is undefined is kept, as it was');
});

test('an Error becomes a plain object of its scrubbed fields — name, message, its own fields, its cause, its errors — and no stack', () => {
  const scope = scoped();
  const cause = new TypeError(`refused ${TOKEN}`);
  const error = Object.assign(new Error(`the service said ${TOKEN}`, { cause }), { status: 401, response: { headers: { Authorization: `Bearer ${TOKEN}` } } });
  const out = scope.scrub({ error, many: new AggregateError([new RangeError(TOKEN)], 'two'), foreign: vm.runInNewContext('new Error(t)', { t: TOKEN }) });
  assert.deepEqual(out.error, {
    name: 'Error',
    message: 'the service said [REDACTED]',
    status: 401,
    response: { headers: { Authorization: 'Bearer [REDACTED]' } },
    cause: { name: 'TypeError', message: 'refused [REDACTED]' },
  });
  assert.deepEqual(out.many, { name: 'AggregateError', message: 'two', errors: [{ name: 'RangeError', message: '[REDACTED]' }] });
  assert.deepEqual(out.foreign, { name: 'Error', message: '[REDACTED]' });
  assert.equal(Object.getPrototypeOf(out.error), Object.prototype, 'a plain object, not an Error');
  assert.ok(!holdsToken(out));
});

test('any other value that is not plain data is refused with NOT_PLAIN_DATA rather than handed back, whether or not it holds the secret', () => {
  const scope = scoped();
  for (const value of notPlainData()) {
    assert.throws(() => scope.scrub({ [`at ${TOKEN}`]: [value] }), (error) => {
      assert.equal(error.code, CODES.NOT_PLAIN_DATA);
      assert.match(error.message, /at \[REDACTED\]/, 'it says where, with the secret taken out of the path');
      assert.ok(!error.message.includes(TOKEN));
      return true;
    }, kindName(value));
  }
  // The same object twice, side by side, is not a cycle.
  const shared = { s: TOKEN };
  assert.deepEqual(scope.scrub([shared, shared]), [{ s: '[REDACTED]' }, { s: '[REDACTED]' }]);
});

// An engine whose `app.verify` reads a token (or does not) and then answers with what the test says. The operation is only the vehicle:
// its run is stood in for the length of the call (helpers/verify-environment.js withVerifyRun) by a run that, as the delegate it once called
// did, reads the token for the environment and answers — and warns — whatever the test says, so the engine's scope is what is tested.
function engineAnswering(answer, { token = true, redact } = {}) {
  const ports = {
    files: {},
    environment: {},
    ...(redact ? { redact } : {}),
    tokens: { identity: () => 'someone', read: () => ({ token: TOKEN, expiresOn: null, identity: 'someone' }), now: () => 0 },
  };
  const stand = async ({ input, warn, tokens }) => {
    if (token) tokens.get(input.env);
    return answer(warn);
  };
  const engine = createEngine(ports, { profile: 'local', capabilities: ['files', 'environment'], diagnostics: 'full', services: { url: { parse: nodeUrlFacts }, facts: { pluginVersion: '2.25.0' } } });
  return { run: (request, options) => withVerifyRun(stand, () => engine.run(request, options)) };
}
const validSpec = {
  solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' },
  app: { name: 'Task Tracker' },
  entities: [{ schemaName: 'contoso_task', displayName: 'Task', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
};
const verify = { op: 'app.verify', input: { spec: validSpec, env: 'https://contoso.crm.dynamics.com', specPath: 'app-spec.json', workspaceDir: '.maker-workspace' } };

test('a run that obtained a token and answers a value that is not plain data is refused with NOT_PLAIN_DATA, its contents not handed back', async () => {
  const fromResult = await engineAnswering(() => ({ found: new Map([['secret', TOKEN]]) })).run(verify);
  assert.equal(fromResult.ok, false);
  assert.equal(fromResult.result, null);
  assert.deepEqual({ ...fromResult.error, message: undefined }, { code: CODES.NOT_PLAIN_DATA, message: undefined, retry: false, outcome: 'nothing' });
  assert.match(fromResult.error.message, /result\.found/);
  const fromWarning = await engineAnswering((warn) => { warn(new Uint8Array(2)); return {}; }).run(verify);
  assert.equal(fromWarning.error.code, CODES.NOT_PLAIN_DATA);
  assert.deepEqual(fromWarning.warnings, []);
  assert.ok(!holdsToken([fromResult, fromWarning]));
});

test('a run that obtained a token hands back its error with the cause and every field scrubbed — the cause a plain object', async () => {
  const thrown = Object.assign(new Error(`the service said ${TOKEN}`), { response: { headers: { Authorization: `Bearer ${TOKEN}` } } });
  const failed = await engineAnswering(() => { throw thrown; }).run(verify);
  assert.equal(failed.error.code, CODES.OPERATION_FAILED);
  assert.equal(failed.error.message, 'the service said [REDACTED]');
  assert.deepEqual(failed.error.cause, { name: 'Error', message: 'the service said [REDACTED]', response: { headers: { Authorization: 'Bearer [REDACTED]' } } });
  assert.ok(!Object.keys(failed.error).includes('cause'), 'the cause stays out of a serialised envelope');
  const heard = [];
  const warned = await engineAnswering((warn) => { warn(new Error(`warned ${TOKEN}`)); return { at: TOKEN }; }).run(verify, { onWarning: (w) => heard.push(w) });
  assert.deepEqual([warned.result, warned.warnings, heard], [{ at: '[REDACTED]' }, [{ name: 'Error', message: 'warned [REDACTED]' }], [{ name: 'Error', message: 'warned [REDACTED]' }]]);
});

test('a value that is not plain data is refused the same whether or not the run obtained a token', async () => {
  for (const answer of [() => ({ found: new Map([['k', 'v']]) }), (warn) => { warn(new Uint8Array(2)); return {}; }, () => ({ when: new Date(0) })]) {
    const withToken = await engineAnswering(answer).run(verify);
    const heard = [];
    const without = await engineAnswering(answer, { token: false }).run(verify, { onWarning: (w) => heard.push(w) });
    assert.equal(without.ok, false);
    assert.equal(without.error.code, CODES.NOT_PLAIN_DATA);
    assert.deepEqual(without, withToken);
    assert.deepEqual(heard, [], 'a warning that is not plain data is not passed on either');
  }
});

test('a run that obtained no token hands back the very values it was given: the result, and the Error as the cause', async () => {
  const plain = { found: [{ name: 'account', ok: true }], at: null };
  const ok = await engineAnswering(() => plain, { token: false }).run(verify);
  assert.equal(ok.ok, true);
  assert.equal(ok.result, plain);
  const thrown = new Error('no token here');
  const failed = await engineAnswering(() => { throw thrown; }, { token: false }).run(verify);
  assert.equal(failed.error.cause, thrown);
});

// The dispatcher hands the rule of its process's own guard as its redactor: every text is what that rule alone answers for it, read
// once the run has obtained a token. A credential the run was never told about, and a text of a run that obtained none, are the
// process's to read where it writes them (scripts/host/output-redaction.js), in the order each of its sinks reads.
test('a run read with the dispatcher\'s redactor is answered what that redactor alone answers, and a redactor that throws is thrown as it is', async () => {
  const shaped = 'Authorization: Bearer syntheticOpaqueBearerValueNotACredential0123';
  const folded = `Rejected bearer ${TOKEN.match(/.{1,8}/g).join('\r\n ')}`;
  const texts = [`sent ${TOKEN}`, folded, shaped];
  const heard = [];
  const ok = await engineAnswering((warn) => { for (const text of texts) warn(text); return { texts }; }, { redact: redactTokens }).run(verify, { onWarning: (w) => heard.push(w) });
  const expected = [`sent <token>`, 'Rejected bearer <token>', shaped];
  assert.deepEqual([ok.result.texts, ok.warnings, heard], [expected, expected, expected]);
  const plain = { texts };
  const quiet = await engineAnswering(() => plain, { redact: redactTokens, token: false }).run(verify);
  assert.equal(quiet.result, plain);
  const boom = new Error(`the redactor failed on ${TOKEN}`);
  await assert.rejects(engineAnswering(() => ({ at: TOKEN }), { redact: () => { throw boom; } }).run(verify), (error) => error === boom);
});
