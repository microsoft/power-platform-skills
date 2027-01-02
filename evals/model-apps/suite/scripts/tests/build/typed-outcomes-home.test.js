'use strict'; // @test area=build layer=unit kind=behaviour
// The typed-outcome mark has one home, the contract (engine/contract/typed-outcomes.js), and the compat facade
// (engine/transport/push-result.js) re-exports it. A mark set under one path must be the mark read under the other: the facade stamps
// each SDK it makes (transport/sdk-facade.js), while the build writer and the final-outcome veto read the stamp through the contract. Two
// symbols would leave a typed SDK looking untyped to its readers, which would silently disable the veto and the guarded teardown.
// So the symbol and each function are the same object through both paths, under Node and in the hosted realm, where the engine is
// one bundle.
const test = require('node:test');
const assert = require('node:assert/strict');

const NAMES = ['GUARDED_DELETES', 'markGuardedDeletes', 'guardedDeletesOf', 'typedOutcomesOf'];

function assertOneIdentity(contract, compat, makeObject, getOwnPropertySymbols) {
  for (const name of NAMES) {
    assert.ok(contract[name] !== undefined, `contract exports ${name}`);
    assert.equal(compat[name], contract[name], `${name} is one object through both paths`);
  }
  assert.equal(typeof contract.GUARDED_DELETES, 'symbol');
  // Mark through compat, read through the contract, and the reverse; the mark is the contract's symbol.
  const viaCompat = makeObject();
  compat.markGuardedDeletes(viaCompat, true);
  assert.equal(contract.typedOutcomesOf(viaCompat), true);
  assert.equal(contract.guardedDeletesOf(viaCompat), true);
  assert.deepEqual(getOwnPropertySymbols(viaCompat), [contract.GUARDED_DELETES]);
  const viaContract = makeObject();
  contract.markGuardedDeletes(viaContract, true);
  assert.equal(compat.typedOutcomesOf(viaContract), true);
  assert.equal(compat.guardedDeletesOf(viaContract), true);
  // An SDK marked untyped carries nothing, whichever path reads it.
  const untyped = makeObject();
  compat.markGuardedDeletes(untyped, false);
  assert.equal(contract.typedOutcomesOf(untyped), false);
  assert.deepEqual(getOwnPropertySymbols(untyped), []);
}

test('under Node the compat facade re-exports the contract\'s typed-outcome mark, one symbol and one function each', () => {
  assertOneIdentity(require('../../../../../../plugins/model-apps/engine/contract/typed-outcomes.js'), require('../../../../../../plugins/model-apps/engine/transport/push-result.js'), () => ({}), Object.getOwnPropertySymbols);
});

test('in a hosted realm a typed outcome marked through compat is read through the contract, with the same symbol', () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const hosted = createHostedRealm({ entries: { contract: 'contract/typed-outcomes.js', compat: 'transport/push-result.js' } });
  const copy = createRealmCopy({ realm: hosted.realm });
  // The SDK objects are the realm's own, so the mark is set and read entirely in the realm.
  const realmObjectApi = copy.toBare({}).constructor;
  assertOneIdentity(hosted.engine.contract, hosted.engine.compat, () => copy.toBare({}), (o) => [...realmObjectApi.getOwnPropertySymbols(o)]);
  assert.notEqual(hosted.engine.contract.GUARDED_DELETES, require('../../../../../../plugins/model-apps/engine/contract/typed-outcomes.js').GUARDED_DELETES, 'the realm has its own bundle');
  assert.deepEqual(hosted.trespass(), [], 'the mark reaches for nothing the hosting worker lacks');
});
