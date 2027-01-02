'use strict'; // @test area=gates layer=unit kind=behaviour

// The workflow driver on the engine route: while a claimed apply runs (`within`), every effect record, note and send of the
// attempt goes through the keyed facet the lease's runner handed that apply, and none through the store or port the driver was
// made with — a write through those would break the claim's continuity. Once the apply settles, by answer or by throw, the
// driver writes through its own store again, so a facet kept past its apply is never used (the lifecycle refuses it).

const test = require('node:test');
const assert = require('node:assert/strict');
const { createWorkflowDriver, ACTIVE } = require('../../../../../../plugins/model-apps/scripts/host/workflow-drive.js');

const TOKEN = 'attempt-1';
const ID = '11111111-1111-4111-8111-111111111111';
const MEMBERS = ['readGroup', 'noteSaved', 'recordWorkflowEffect', 'recordFulfilledEffect', 'confirmEffect', 'noteEffectOutcome'];

// A store holding one pending attempt with `effects`, each member call noted as `<who>.<member>`.
const noting = (who, calls, effects) => Object.freeze(Object.fromEntries(MEMBERS.map((m) => [m, (...a) => {
  calls.push(`${who}.${m}`);
  return m === 'readGroup' ? { pending: { token: TOKEN, baseGeneration: null }, effects } : a[0];
}])));
const sends = (who, calls) => () => { calls.push(`${who}.effect`); return { saved: true }; };

function driverOver(effects) {
  const calls = [];
  const driver = createWorkflowDriver({
    store: noting('captured', calls, effects), sdk: {}, instanceUrl: 'https://contoso.crm.dynamics.com', family: 'rule', key: 'k', label: 'probe',
    noun: 'rule', driftCode: 'rule-drift', effect: sends('captured', calls),
  });
  const facet = Object.freeze({ store: noting('keyed', calls, effects), effect: sends('keyed', calls) });
  // Reads of the attempt go through the store the driver was made with; only writes and sends are the facet's.
  return { driver, facet, written: () => calls.filter((c) => !c.endsWith('.readGroup')) };
}

const unconfirmedActivation = () => [{ token: 'e1', attemptToken: TOKEN, effect: 'state', desiredState: ACTIVE, state: 'unconfirmed' }];
const READ_ACTIVE = Object.freeze({ view: { status: ACTIVE }, version: 'W/"2"' });
const NOT_ASKED = { reread: () => assert.fail('no re-read'), provedActive: () => assert.fail('no proof') };

const WRITES = {
  'a refused write noted as never started': [[], (d) => d.noteNoStart({ token: 'e1', state: 'dispatching' }), 'noteEffectOutcome'],
  'an activation it sent, proved by a read that finds the row Active': [unconfirmedActivation(), (d) => d.activateOwnCreate(TOKEN, ID, READ_ACTIVE, NOT_ASKED), 'confirmEffect'],
  'an activation it never sent, met by a read that finds the row Active': [[], (d) => d.activateOwnCreate(TOKEN, ID, READ_ACTIVE, NOT_ASKED), 'recordFulfilledEffect'],
  'a create sent again under its own stored record': [[], (d) => d.sendOnce(TOKEN, { token: 'e2', attemptToken: TOKEN, effect: 'create', state: 'definitely-unsent', rowId: ID }, null, () => assert.fail('the facet sends')), 'effect'],
};

for (const [what, [effects, write, member]] of Object.entries(WRITES)) {
  test(`inside a claimed apply, ${what} goes through the keyed facet; outside it, through the driver's own store and port`, async () => {
    const { driver, facet, written } = driverOver(effects);
    await driver.within(facet, async () => write(driver));
    assert.deepEqual(written(), [`keyed.${member}`]);
    await write(driver);
    assert.deepEqual(written(), [`keyed.${member}`, `captured.${member}`], 'today\'s route, prove and recovery write as they always did');
  });
}

test('a keyed facet is not kept past its apply, whether the apply answers or throws', async () => {
  const { driver, facet } = driverOver([]);
  const own = driver.writer();
  assert.equal(await driver.within(facet, async () => driver.writer()), facet.store);
  assert.equal(driver.writer(), own, 'after an apply that answered');
  await assert.rejects(driver.within(facet, async () => { assert.equal(driver.writer(), facet.store); throw new Error('apply failed'); }), /apply failed/);
  assert.equal(driver.writer(), own, 'after an apply that threw');
});

// A facet the lifecycle did not make (one the apply could change, or that lacks a member a write needs) is refused before the
// apply does anything, rather than failing in the middle of it, possibly after a send.
const SHAPES = {
  'no facet': () => null,
  'a facet that is not frozen': (f) => ({ ...f }),
  'a store that is not frozen': (f) => Object.freeze({ ...f, store: { ...f.store } }),
  'a store missing a member': (f) => Object.freeze({ ...f, store: Object.freeze({ ...f.store, confirmEffect: undefined }) }),
  'a store member that is not a function': (f) => Object.freeze({ ...f, store: Object.freeze({ ...f.store, noteSaved: 'noteSaved' }) }),
  'an effect that is not a function': (f) => Object.freeze({ ...f, effect: null }),
};
for (const [what, shape] of Object.entries(SHAPES)) {
  test(`${what} is refused before the apply does anything`, async () => {
    const { driver, facet } = driverOver([]);
    let ran = false;
    await assert.rejects(driver.within(shape(facet), async () => { ran = true; }), { code: 'managed-not-settled' });
    assert.equal(ran, false);
  });
}