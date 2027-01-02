'use strict'; // @test area=build layer=root kind=behaviour
// The build root assembles each lease's ports from six family makers. Each maker is asked once per lease, while the lease is
// minted, with an input of its own; what it answers is checked against its family's column before the next maker is asked, and the
// six checked ports are sealed as one fresh frozen bag. A maker is handed nothing that leads to the bag, another family's port, the
// lease's task, an unrestricted SDK or the root; a port that is not exactly its family's frozen shape is refused not-composed
// before anything is sealed or sent, and a maker's own failure is the lease's failure as it was thrown.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { witness, RESULTS, FAMILIES, failure, reachable } = require('../helpers/build-root-witness.js');

const end = async (w) => { await w.built.settle({ r: { ok: true }, thrown: null }); await w.server.close(); };
const fn = () => () => {};

test('each lease asks the six makers once each, in order and unbound, each with its own frozen input, then seals one fresh frozen bag of exactly their ports', async () => {
  const w = await witness();
  try {
    const leases = [];
    for (const kind of ['pre', 'attempt']) await w.built.withAttempt(kind, async (lease) => { leases.push(lease); });
    assert.deepEqual(w.counts.order, [...FAMILIES, ...FAMILIES], 'each family once per lease, in order');
    assert.ok(w.counts.receivers.every((r) => r === undefined), 'no maker is called as a method of anything');
    const inputs = FAMILIES.flatMap((f) => w.counts.inputs[f]);
    assert.equal(new Set(inputs).size, inputs.length, 'no two makers, and no two leases, share an input');
    for (const input of inputs) assert.ok(Object.isFrozen(input), 'every input is frozen');
    assert.equal(w.counts.seal, 2, 'one seal per lease');
    w.counts.sealed.forEach(({ ops, ref }, i) => {
      assert.ok(Object.isFrozen(ops));
      assert.deepEqual(Reflect.ownKeys(ops), FAMILIES, 'the bag is exactly the six families');
      for (const f of FAMILIES) assert.equal(ops[f], w.counts.answered[f][i], `the ${f} port sealed is the one its maker answered`);
      assert.equal(ref.kind, ['pre', 'attempt'][i], 'the lease\'s kind is owner-fixed data of what is sealed');
      assert.equal(ref.sdk, leases[i].sdk);
    });
    assert.notEqual(w.counts.sealed[0].ops, w.counts.sealed[1].ops, 'a fresh bag per lease');
  } finally { await end(w); }
});

test('no maker input reaches the bag, another family\'s port, the lease, its task or SDKs, the write root or the build', async () => {
  const w = await witness();
  try {
    let seen;
    await w.built.withAttempt('attempt', async (lease) => { seen = lease; });
    const { ops } = w.counts.sealed[0];
    for (const family of FAMILIES) {
      const all = reachable(w.counts.inputs[family][0]);
      // The plain and publication inputs hold the port the root built for that family, which its maker answers as it is.
      const own = ['plain', 'publication'].includes(family) ? [family] : [];
      const forbidden = [
        ['the bag', ops], ['the lease', seen], ['its task', seen.task], ['its SDK', seen.sdk], ['its provision SDK', seen.provisionSdk],
        ['the build', w.built], ['the write root\'s parts', w.counts.writeRoots[0]],
        ...FAMILIES.filter((other) => !own.includes(other)).map((other) => [`the ${other} port`, ops[other]]),
      ];
      for (const [what, value] of forbidden) assert.equal(all.has(value), false, `${family}'s input reaches ${what}`);
    }
  } finally { await end(w); }
});

// A port to answer for `family` in place of its default; `n` is the call's count for that family.
const spellings = () => {
  let reads = 0;
  const shared = Object.freeze({ run: fn() });
  const sameTheme = RESULTS.theme();
  return {
    reads: () => reads,
    cases: [
      ['configuration with an extra raw member', 'configuration', () => Object.freeze({ ...RESULTS.configuration(), raw: Object.freeze({}) })],
      ['configuration\'s creates without its run', 'configuration', () => Object.freeze({ ...RESULTS.configuration(), creates: Object.freeze({}) })],
      ['managed\'s set given by a getter', 'managed', () => Object.freeze(Object.defineProperty({ creates: Object.freeze({ run: fn() }) }, 'set', { enumerable: true, get() { reads += 1; return fn(); } }))],
      ['managed inherited from its prototype', 'managed', () => Object.freeze(Object.create(RESULTS.managed()))],
      ['managed\'s creates the configuration port\'s own', 'managed', () => Object.freeze({ set: fn(), creates: shared }), { configuration: () => Object.freeze({ ...RESULTS.configuration(), creates: shared }) }],
      // A port and each of its object members is a plain object: any other prototype could carry members the column never checks.
      ['configuration a class instance with exactly its own members and an inherited extra', 'configuration', () => {
        class Port { extra() { return 'raw'; } }
        return Object.freeze(Object.assign(new Port(), RESULTS.configuration()));
      }],
      ['managed with a null prototype', 'managed', () => Object.freeze(Object.assign(Object.create(null), RESULTS.managed()))],
      ['workflow over a foreign prototype', 'workflow', () => Object.freeze(Object.assign(Object.create({ raw: fn() }), RESULTS.workflow()))],
      ['plain\'s dataverse with a null prototype', 'plain', () => Object.freeze({ provision: Object.freeze({ dataverse: Object.freeze(Object.assign(Object.create(null), { get: fn(), getAbsolute: fn(), apiUrl: fn() })), createWebResource: fn(), updateWebResource: fn() }) })],
      ['workflow not frozen', 'workflow', () => ({ effect: fn(), bindStore: fn() })],
      ['workflow with a symbol-keyed member', 'workflow', () => Object.freeze({ ...RESULTS.workflow(), [Symbol('raw')]: fn() })],
      ['publication not a function', 'publication', () => Object.freeze({})],
      ['publication a function not frozen', 'publication', () => fn()],
      ['theme\'s open not a function', 'theme', () => Object.freeze({ open: 'provision' })],
      ['theme undefined', 'theme', () => undefined],
      ['plain\'s dataverse not frozen', 'plain', () => Object.freeze({ provision: Object.freeze({ dataverse: { get: fn(), getAbsolute: fn(), apiUrl: fn() }, createWebResource: fn(), updateWebResource: fn() }) })],
      ['plain without its dataverse\'s apiUrl', 'plain', () => Object.freeze({ provision: Object.freeze({ dataverse: Object.freeze({ get: fn(), getAbsolute: fn() }), createWebResource: fn(), updateWebResource: fn() }) })],
      ['the same theme port for a second lease', 'theme', () => sameTheme, {}, 2],
    ],
  };
};

test('a port that is not exactly its family\'s frozen shape is refused not-composed: no later maker is asked, nothing is sealed, sent or run', async () => {
  const { reads, cases } = spellings();
  for (const [what, family, answer, others = {}, leases = 1] of cases) {
    const w = await witness({ makers: { ...others, [family]: answer } });
    try {
      for (let i = 1; i < leases; i += 1) await w.built.withAttempt('pre', async () => {});
      const sealedBefore = w.counts.seal;
      let ran = 0;
      const error = await failure(w.built.withAttempt('attempt', async () => { ran += 1; }));
      assert.equal(error && error.code, 'not-composed', what);
      assert.equal(ran, 0, `${what}: no work`);
      assert.equal(w.counts.seal, sealedBefore, `${what}: nothing sealed`);
      assert.equal(w.server.seen.length, 0, `${what}: nothing sent`);
      for (const later of FAMILIES.slice(FAMILIES.indexOf(family) + 1)) assert.equal(w.counts.makers[later], leases - 1, `${what}: the ${later} maker was not asked`);
    } finally { await end(w); }
  }
  assert.equal(reads(), 0, 'no getter was run');
});

test('a port assembled from an earlier lease\'s leaves is refused not-composed, at any depth and for every family: nothing is sealed, sent or run', async () => {
  // Each maker answers its own fresh port for the first lease, and for the second one built of the first one's leaves.
  const reuse = {
    'workflow\'s effect and bindStore': ['workflow', (first) => Object.freeze({ effect: first.effect, bindStore: first.bindStore })],
    'theme\'s open': ['theme', (first) => Object.freeze({ open: first.open })],
    'configuration\'s creates.run, two levels down': ['configuration', (first) => Object.freeze({ ...RESULTS.configuration(), creates: Object.freeze({ run: first.creates.run }) })],
    'plain\'s dataverse get, three levels down': ['plain', (first) => Object.freeze({ provision: Object.freeze({ ...first.provision, dataverse: Object.freeze({ ...first.provision.dataverse, get: first.provision.dataverse.get }) }) })],
    'the publication selector itself': ['publication', (first) => first],
  };
  for (const [what, [family, from]] of Object.entries(reuse)) {
    let first;
    const maker = (input, n) => {
      if (n === 1) {
        // The publication and plain ports are the root's own for the lease, answered as handed; the others are fresh.
        first = family === 'publication' ? input.producer : family === 'plain' ? input.facet : RESULTS[family]();
        return first;
      }
      return from(first);
    };
    const w = await witness({ makers: { [family]: maker } });
    try {
      await w.built.withAttempt('pre', async () => {});

      const sealedBefore = w.counts.seal;
      let ran = 0;
      const error = await failure(w.built.withAttempt('attempt', async () => { ran += 1; }));
      assert.equal(error && error.code, 'not-composed', what);
      assert.match(error.message, /earlier lease/, what);
      assert.equal(ran, 0, `${what}: no work`);
      assert.equal(w.counts.seal, sealedBefore, `${what}: nothing sealed`);
      assert.equal(w.server.seen.length, 0, `${what}: nothing sent`);
      for (const later of FAMILIES.slice(FAMILIES.indexOf(family) + 1)) assert.equal(w.counts.makers[later], 1, `${what}: the ${later} maker was not asked`);
    } finally { await end(w); }
  }
});
test('a maker\'s own failure refuses the lease not-composed with what it threw as the cause, unchanged and unread: no later maker is asked, nothing is sealed, sent or run', async () => {
  let reads = 0;
  const throws = {
    'an Error': new Error('the managed family could not make its port'),
    undefined,
    'a string': 'no port',
    'a frozen Error': Object.freeze(new Error('frozen')),
    'an Error with a getter': Object.defineProperty(new Error('getter'), 'message', { get() { reads += 1; return 'read'; } }),
  };
  for (const [what, thrown] of Object.entries(throws)) {
    const w = await witness({ makers: { managed: () => { throw thrown; } } });
    try {
      let ran = 0;
      const error = await failure(w.built.withAttempt('attempt', async () => { ran += 1; }));
      assert.ok(error instanceof Error && error !== thrown, what);
      assert.equal(error.code, 'not-composed', what);
      assert.ok(Object.hasOwn(error, 'cause'), `${what}: a cause`);
      assert.equal(error.cause, thrown, `${what}: the maker's own value`);
      assert.equal(ran, 0, what);
      assert.equal(w.counts.makers.workflow, 0, `${what}: the next maker was not asked`);
      assert.equal(w.counts.seal, 0, what);
      assert.equal(w.server.seen.length, 0, what);
    } finally { await end(w); }
  }
  assert.equal(throws['a frozen Error'].message, 'frozen', 'the frozen error is unchanged');
  assert.equal(Object.hasOwn(throws['an Error'], 'code'), false, 'the error is not given a code');
  assert.equal(reads, 0, 'no getter of the thrown value was run');
});
