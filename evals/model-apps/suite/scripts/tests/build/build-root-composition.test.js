'use strict'; // @test area=build layer=root kind=behaviour
// The build root's composition: everything the root cannot make itself is handed to it as a part, and one validator, run when the
// host is created and before anything is made, decides whether the parts compose. The production factory and the witness factory
// go through that one validator; the only difference is that the witness may leave out the reader and connection parts.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert');
const { createBuildHost } = require('../../../../../../plugins/model-apps/scripts/host/build-root.js');
const { createBuildHostForTest } = require('../../../engine/tests/helpers/build-host-for-test.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { witness, noDryCreate, noRootReads } = require('../helpers/build-root-witness.js');

// Parts whose every member counts its calls, so a refusal can be shown to have reached none of them: no lease minted, no reader
// made, no connection read — and, since a refused composition makes no host, no `make` that could open a transport, create a
// workspace or ask who the caller is.
// The terminal part: the planned-value POST and the code a removal in a value set is refused with, and the two per-record
// factories the value entrance is bound with, and the managed feature runner. Test-owned members; production hands in the host's own.
const DELETE_CODE = 'configuration-protected-removal-unsupported';
const terminalOf = (note) => Object.freeze({ postValue: note('postValue'), deleteCode: DELETE_CODE, classifierFor: note('classifierFor'), acceptValueResult: note('acceptValueResult'), runManagedFeature: note('runManagedFeature'), protectedConfigurationFor: note('protectedConfigurationFor'), plainCreates: note('plainCreates'), consumeOrdinaryClaim: note('consumeOrdinaryClaim') });

function countedParts() {
  const calls = [];
  const note = (what) => () => { calls.push(what); throw new Error(`${what} was called`); };
  return {
    calls,
    parts: () => ({ makers: Object.fromEntries(['configuration', 'managed', 'workflow', 'publication', 'theme', 'plain'].map((f) => [f, note(f)])), readers: { isolatedReader: note('isolatedReader'), genpage: note('genpage'), dryCreate: note('dryCreate'), exactRow: note('exactRow'), localDraft: note('localDraft'), workflowReclaim: note('workflowReclaim') }, connections: note('connections'), writeRoot: note('writeRoot'), bases: note('bases'), terminal: terminalOf(note) }),
  };
}

const without = (parts, ...names) => { const copy = { ...parts }; for (const n of names) delete copy[n]; return copy; };
const refusedNotComposed = (fn, what) => assert.throws(fn, (e) => e && e.code === 'not-composed', what);

test('a production composition without the reader part is refused not-composed; the witness factory accepts the same parts', () => {
  const { calls, parts } = countedParts();
  const same = without(parts(), 'readers');
  refusedNotComposed(() => createBuildHost(same), 'production without readers');
  const host = createBuildHostForTest(same);
  assert.ok(host && Object.isFrozen(host), 'the witness factory makes a frozen host from the same parts');
  assert.deepStrictEqual(calls, [], 'neither factory calls a part while composing');
});

test('a refused composition is refused when the host is created, before any part is called and before there is a host to make with', () => {
  const { calls, parts } = countedParts();
  const getters = [];
  const cases = [
    ['no parts', undefined], ['null', null], ['a function', () => {}], ['an array', []],
    ['without the makers part', without(parts(), 'makers')],
    ['without the reader part', without(parts(), 'readers')],
    ['without the connection part', without(parts(), 'connections')],
    ['the makers part not an object', { ...parts(), makers: () => {} }],
    ['the makers part without its theme maker', { ...parts(), makers: without(parts().makers, 'theme') }],
    ['a maker not a function', { ...parts(), makers: { ...parts().makers, plain: {} } }],
    ['an unknown maker', { ...parts(), makers: { ...parts().makers, raw: () => {} } }],
    ['one function for two families', (() => { const p = parts(); return { ...p, makers: { ...p.makers, theme: p.makers.plain } }; })()],
    ['the connection part not a function', { ...parts(), connections: {} }],
    ['without the write-root part', without(parts(), 'writeRoot')],
    ['the write-root part not a function', { ...parts(), writeRoot: {} }],
    ['without the bases part', without(parts(), 'bases')],
    ['the bases part not a function', { ...parts(), bases: {} }],
    ['the reader part without genpage', { ...parts(), readers: { isolatedReader: () => {} } }],
    ['the reader part without its dry create', { ...parts(), readers: without(parts().readers, 'dryCreate') }],
    ['the reader part\'s dry create not a function', { ...parts(), readers: { ...parts().readers, dryCreate: {} } }],
    ...['exactRow', 'localDraft', 'workflowReclaim'].flatMap((name) => [
      [`the reader part without ${name}`, { ...parts(), readers: without(parts().readers, name) }],
      [`the reader part's ${name} not a function`, { ...parts(), readers: { ...parts().readers, [name]: {} } }],
      [`the reader part's ${name} as an accessor`, { ...parts(), readers: Object.defineProperty({ ...parts().readers }, name, { enumerable: true, get() { getters.push(name); return () => {}; } }) }],
    ]),
    ['the reader part with an extra member', { ...parts(), readers: { ...parts().readers, raw: () => {} } }],
    ['the reader part a function', { ...parts(), readers: () => {} }],
    ['an unknown part', { ...parts(), bind: () => {} }],
    ['a symbol-keyed part', { ...parts(), [Symbol('raw')]: () => {} }],
    ['a part given as undefined', { ...parts(), readers: undefined }],
  ];
  for (const [what, given] of cases) {
    let host;
    refusedNotComposed(() => { host = createBuildHost(given); }, what);
    assert.strictEqual(host, undefined, `${what}: no host`);
  }
  assert.deepStrictEqual(calls, [], 'no part was called');
  assert.deepStrictEqual(getters, [], 'a reader given as an accessor is refused without its getter being run');
});

test('a part given as an accessor is refused without its getter being run', () => {
  const { parts } = countedParts();
  let reads = 0;
  const given = parts();
  Object.defineProperty(given, 'makers', { enumerable: true, get() { reads += 1; return {}; } });
  refusedNotComposed(() => createBuildHost(given), 'an accessor part');
  refusedNotComposed(() => createBuildHostForTest(given), 'an accessor part, witness');
  assert.strictEqual(reads, 0);
});

test('the witness factory refuses what production refuses, except a missing reader or connection part', () => {
  const { calls, parts } = countedParts();
  refusedNotComposed(() => createBuildHostForTest(without(parts(), 'makers')), 'the makers part is required of the witness too');
  refusedNotComposed(() => createBuildHostForTest({ ...parts(), makers: undefined }), 'the makers part given as undefined');
  refusedNotComposed(() => createBuildHostForTest(without(parts(), 'writeRoot')), 'the write-root part is required of the witness too');
  refusedNotComposed(() => createBuildHostForTest(without(parts(), 'bases')), 'the bases part is required of the witness too');
  refusedNotComposed(() => createBuildHostForTest({ ...parts(), readers: undefined }), 'absent means left out, not given as undefined');
  refusedNotComposed(() => createBuildHostForTest({ ...parts(), readers: { isolatedReader: () => {} } }), 'a reader part given is checked');
  let read = 0;
  for (const name of ['exactRow', 'localDraft', 'workflowReclaim']) {
    refusedNotComposed(() => createBuildHostForTest({ ...parts(), readers: without(parts().readers, name) }), `a reader part given without ${name} is refused: the witness may leave out the whole part, never one reader`);
    refusedNotComposed(() => createBuildHostForTest({ ...parts(), readers: { ...parts().readers, [name]: 'read' } }), `${name} not a function`);
    refusedNotComposed(() => createBuildHostForTest({ ...parts(), readers: Object.defineProperty({ ...parts().readers }, name, { enumerable: true, get() { read += 1; return () => {}; } }) }), `${name} as an accessor`);
  }
  assert.strictEqual(read, 0, 'no reader getter is run');
  refusedNotComposed(() => createBuildHostForTest({ ...parts(), connections: 'rows' }), 'a connection part given is checked');
  refusedNotComposed(() => createBuildHostForTest({ ...parts(), seal: () => {} }), 'there is no test-only part');
  for (const left of [['readers'], ['connections'], ['readers', 'connections'], []]) {
    assert.ok(Object.isFrozen(createBuildHostForTest(without(parts(), ...left))), `witness without ${left.join(', ') || 'nothing'}`);
  }
  assert.ok(Object.isFrozen(createBuildHost(parts())), 'production with every part');
  assert.deepStrictEqual(calls, []);
});

test('the witness is the production composition: over the same complete parts both make the same build and the same leases', async () => {
  const shapes = [];
  for (const factory of [createBuildHost, createBuildHostForTest]) {
    const readers = { isolatedReader: () => async () => ({ sdk: {}, dispose: () => {} }), genpage: async () => ({ dispose: () => {} }), dryCreate: noDryCreate, ...noRootReads };
    const w = await witness({ factory, readers, connections: async () => [], writeRootExtra: { barrier: createPublicationBarrier() } });
    try {
      const lease = await w.built.withAttempt('attempt', async (l) => l);
      shapes.push({ built: Reflect.ownKeys(w.built), lease: Reflect.ownKeys(lease), frozen: Object.isFrozen(w.built) && Object.isFrozen(lease) });
    } finally { await w.built.settle({ r: { ok: true }, thrown: null }); await w.server.close(); }
  }
  assert.deepStrictEqual(shapes[1], shapes[0], 'nothing is the witness\'s own');
  assert.deepStrictEqual(Reflect.ownKeys(createBuildHostForTest(countedParts().parts())), Reflect.ownKeys(createBuildHost(countedParts().parts())));
});

test('the terminal part is required of both factories, exactly its eight members, frozen, and is refused before any member is called', () => {
  const { calls, parts } = countedParts();
  const note = (what) => () => { calls.push(what); };
  const whole = () => ({ postValue: note('postValue'), deleteCode: DELETE_CODE, classifierFor: note('classifierFor'), acceptValueResult: note('acceptValueResult'), runManagedFeature: note('runManagedFeature'), protectedConfigurationFor: note('protectedConfigurationFor'), plainCreates: note('plainCreates'), consumeOrdinaryClaim: note('consumeOrdinaryClaim') });
  let reads = 0;
  const accessor = Object.defineProperty(whole(), 'classifierFor', { enumerable: true, get() { reads += 1; return () => {}; } });
  const hookupAccessor = Object.defineProperty(whole(), 'protectedConfigurationFor', { enumerable: true, get() { reads += 1; return () => {}; } });
  const plainAccessor = Object.defineProperty(whole(), 'plainCreates', { enumerable: true, get() { reads += 1; return () => {}; } });
  const cases = [
    ['without the terminal part', without(parts(), 'terminal')],
    ['the terminal part given as undefined', { ...parts(), terminal: undefined }],
    ['the terminal part a function', { ...parts(), terminal: () => {} }],
    ['the terminal part not frozen', { ...parts(), terminal: whole() }],
    ['the terminal part with an extra member', { ...parts(), terminal: Object.freeze({ ...whole(), store: {} }) }],
    ['the terminal part with a symbol-keyed member', { ...parts(), terminal: Object.freeze({ ...whole(), [Symbol('raw')]: () => {} }) }],
    ['the terminal part with an accessor member', { ...parts(), terminal: Object.freeze(accessor) }],
    ['the terminal part with its hookup maker as an accessor', { ...parts(), terminal: Object.freeze(hookupAccessor) }],
    ['the terminal part with its plain creation port maker as an accessor', { ...parts(), terminal: Object.freeze(plainAccessor) }],
    ['the terminal part with a non-string removal code', { ...parts(), terminal: Object.freeze({ ...whole(), deleteCode: 409 }) }],
    ['the terminal part with an empty removal code', { ...parts(), terminal: Object.freeze({ ...whole(), deleteCode: '' }) }],
    ['the terminal part with a blank removal code', { ...parts(), terminal: Object.freeze({ ...whole(), deleteCode: ' \t ' }) }],
    ...['postValue', 'classifierFor', 'acceptValueResult', 'runManagedFeature', 'protectedConfigurationFor', 'plainCreates', 'consumeOrdinaryClaim'].flatMap((name) => [
      [`the terminal part without ${name}`, { ...parts(), terminal: Object.freeze(without(whole(), name)) }],
      [`the terminal part's ${name} not a function`, { ...parts(), terminal: Object.freeze({ ...whole(), [name]: 'post' }) }],
    ]),
  ];
  for (const factory of [createBuildHost, createBuildHostForTest]) {
    for (const [what, given] of cases) refusedNotComposed(() => factory(given), `${factory.name}: ${what}`);
  }
  assert.strictEqual(reads, 0, 'an accessor member is refused without its getter being run');
  assert.deepStrictEqual(calls, [], 'no part and no terminal member was called');
  assert.ok(Object.isFrozen(createBuildHost({ ...parts(), terminal: Object.freeze(whole()) })), 'a well-formed terminal part composes');
});
