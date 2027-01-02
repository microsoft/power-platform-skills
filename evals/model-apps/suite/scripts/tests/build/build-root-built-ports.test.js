'use strict'; // @test area=build layer=root kind=behaviour
// The two lease ports the build root builds itself and hands to their family's maker to answer as they are: the plain facet (the
// provision SDK as the web resource reconcile uses it, each sending member refused once the lease is not the one being worked)
// and the publication producer selector, which answers a selection's producer half — never its owner half — over one dispatch per
// selection. A maker that answers any other value of the right shape is refused not-composed before anything is sealed or sent,
// as is a managed maker that answers anything but its projection of the root's own set and creation port.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { witness, RESULTS, FAMILIES, failure, reachable } = require('../helpers/build-root-witness.js');

const end = async (w) => { await w.built.settle({ r: { ok: true }, thrown: null }); await w.server.close(); };
const bagOf = (w) => w.counts.sealed[w.counts.sealed.length - 1].ops;

test('the plain port is the facet the root built over the lease\'s provision SDK: it sends during the lease and refuses after it, unsent', async () => {
  const w = await witness();
  try {
    let facet;
    await w.built.withAttempt('attempt', async () => {
      facet = bagOf(w).plain;
      assert.equal(facet, w.counts.inputs.plain[0].facet, 'the root-built facet, as handed');
      await facet.provision.dataverse.get('solutions?$top=1');
    });
    assert.equal(w.server.seen.length, 1, 'one read, sent during the lease');
    assert.match(facet.provision.dataverse.apiUrl('solutions'), /solutions$/, 'naming a request sends nothing');
    assert.equal((await failure(facet.provision.dataverse.get('solutions?$top=1'))).code, 'lease-finished');
    assert.equal((await failure(facet.provision.createWebResource({}))).code, 'lease-finished');
    assert.equal(w.server.seen.length, 1, 'nothing sent after the lease');
  } finally { await end(w); }
});

test('the publication port is the root\'s producer selector: one producer half per selection, and no owner half reachable from it', async () => {
  const w = await witness();
  try {
    w.built.latchBindingGroups({ store: Object.freeze({ snapshot: () => ({}) }) });
    let first;
    await w.built.withAttempt('attempt', async (lease) => {
      const publication = bagOf(w).publication;
      assert.equal(publication, w.counts.inputs.publication[0].producer, 'the root-built selector, as handed');
      const [a, b] = [Object.freeze({}), Object.freeze({})];
      // Each selection registered by its own workspace scope, as the trusted workspace code does: presenting one registers nothing.
      const { bound } = w.counts.sealed[w.counts.sealed.length - 1].ref;
      for (const sel of [a, b]) bound.workspaces({ purpose: 'dashboard', operation: 'receipt', base: 'provision' }).register(sel, lease.provisionSdk);
      first = publication(a);
      assert.equal(publication(a), first, 'one selection, one producer half');
      assert.notEqual(publication(b), first, 'another selection, another dispatch');
      assert.deepEqual(Reflect.ownKeys(first).sort(), ['permit', 'ready', 'receipt', 'receiptReady']);
      assert.equal(first.ready(), true);
      for (const value of reachable(publication, first, publication(b))) {
        for (const owner of ['window', 'commit', 'endCommitted']) assert.equal(Object.hasOwn(value, owner), false, `no ${owner} is reachable`);
      }
    });
    assert.equal(first.ready(), false, 'a producer kept past its lease is not ready');
    assert.equal(w.server.seen.length, 0);
  } finally { await end(w); }
});

// The managed port is the maker's projection of the two functions the root handed it (engine/build/lease-makers.js), and the root carries
// that port's `creates` to the build body as the lease's creation port: a look-alike that forwards to the root's own would put a
// function of the maker's between the body's creates and the lease.
const forwarding = (f) => Object.freeze((...args) => f(...args));
test('a plain, publication or managed maker that answers anything but the port the root built is refused not-composed, unsent', async () => {
  const cases = [
    ['a plain facet of the right shape not built by the root', 'plain', () => RESULTS.plain()],
    ['a frozen selector not built by the root', 'publication', () => RESULTS.publication()],
    ['a managed port whose creates run is a function of the same shape, not the root\'s', 'managed', (input) => Object.freeze({ set: input.runSet, creates: Object.freeze({ run: forwarding(input.runCreate) }) })],
    ['a managed port whose set is a function of the same shape, not the root\'s', 'managed', (input) => Object.freeze({ set: forwarding(input.runSet), creates: Object.freeze({ run: input.runCreate }) })],
  ];
  for (const [what, family, answer] of cases) {
    const w = await witness({ makers: { [family]: answer } });
    try {
      let ran = 0;
      const error = await failure(w.built.withAttempt('attempt', async () => { ran += 1; }));
      assert.equal(error && error.code, 'not-composed', what);
      assert.equal(ran, 0, `${what}: no work`);
      assert.equal(w.counts.seal, 0, `${what}: nothing sealed`);
      for (const later of FAMILIES.slice(FAMILIES.indexOf(family) + 1)) assert.equal(w.counts.makers[later], 0, `${what}: the ${later} maker was not asked`);
      assert.equal(w.server.seen.length, 0, `${what}: nothing sent`);
    } finally { await end(w); }
  }
});
