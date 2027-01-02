'use strict'; // @test area=engine-core layer=unit kind=pin
// The publication barrier (host/publication-barrier.js) is the command line's own module: what the explicit gates add to it
// must not change what today's callers see of it. Every method keeps its identity — the very function its object defines,
// with the name and declared arity it had before any gate was bound to it (a wrapper would report `''` and 0) — and the
// count a gate keeps of its changes moves only when its state does.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPublicationBarrier, createWithholdAllBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');

// [name, length] of each method, recorded from the module before any gate could be bound to it. The port publishScreen() answers
// has three members more since: `watch`, through which a bound gate counts the barrier's
// changes, `cutFor`, the barrier's own record of the cut it decided for a request, which a bound gate reads instead of a screen's
// envelope, and `ordinaryHold`, the read a plain dashboard's ordinary publish is checked against.
const BARRIER = {
  block: ['block', 2], noteResult: ['noteResult', 2], blocks: ['blocks', 1], blockedTables: ['blockedTables', 0], allow: ['allow', 2],
  allowTables: ['allowTables', 2], noteTarget: ['noteTarget', 2], allowTarget: ['allowTarget', 2], allowScope: ['allowScope', 2],
  route: ['route', 2], routedTables: ['routedTables', 0], routedWanted: ['routedWanted', 0], routePaid: ['routePaid', 1],
  blockScope: ['blockScope', 2], registerKnown: ['registerKnown', 2], hold: ['hold', 4], release: ['release', 1], quarantine: ['quarantine', 3],
  withheld: ['withheld', 0], gateRequest: ['gateRequest', 0], gatesTransport: ['gatesTransport', 0], pinScreen: ['pinScreen', 0],
  publishScreen: ['publishScreen', 0], pinCreate: ['pinCreate', 0], withSendPermit: ['withSendPermit', 0], checkAppWrite: ['checkAppWrite', 0],
};
const PORT = {
  isPublish: ['isPublish', 1], targets: ['permitTargets', 1], own: ['permitOwn', 1], screen: ['screen', 2],
  sentOnce: ['permitSentOnceAnswer', 1], refused: ['permitRefusedAnswer', 2], withheld: ['permitWithheldAnswer', 1],
};
const ID = '11111111-1111-1111-1111-111111111111';
const methods = (o) => Object.fromEntries(Object.getOwnPropertyNames(o).filter((k) => typeof Object.getOwnPropertyDescriptor(o, k).value === 'function').map((k) => [k, [o[k].name, o[k].length]]));

test('the barrier\'s methods, its port\'s and a pin\'s keep the names and arities they had before a gate could be bound', () => {
  const barrier = createPublicationBarrier();
  const { withholdAll, sendPermitFacets, ...own } = methods(barrier);
  assert.deepEqual(own, BARRIER);
  // One member added since: a barrier bound before a later read of the managed store fails is widened to withhold everything
  // (teardown-model-app.js), with the same validated label createWithholdAllBarrier takes.
  assert.deepEqual(withholdAll, ['withholdAll', 1], 'a member added to the barrier');
  // And one more: withSendPermit's explicit form, the permit as a facet of a run's view instead of an ambient scope.
  assert.deepEqual(sendPermitFacets, ['sendPermitFacets', 0], 'a member added to the barrier');
  const { watch, cutFor, ordinaryHold, ...port } = methods(barrier.publishScreen());
  assert.deepEqual(port, PORT);
  assert.deepEqual(watch, ['watch', 1], 'a member added to the port');
  assert.deepEqual(cutFor, ['cutFor', 1], 'a member added to the port');
  assert.deepEqual(ordinaryHold, ['ordinaryHold', 2], 'a member added to the port');
  const pin = barrier.pinCreate({ collection: 'systemforms', idField: 'formid', id: ID, matches: () => true });
  assert.deepEqual([pin.release.name, pin.release.length], ['', 0]);
  assert.deepEqual([barrier.pinScreen().length, barrier.gateRequest(() => null).name], [1, 'gatedRequest']);
});

test('a watcher is told each change of the barrier\'s state once — changing when it starts, changed when the call returns — and nothing for a call that changes nothing', () => {
  const barrier = createPublicationBarrier();
  let changes = 0;
  const told = [];
  barrier.publishScreen().watch((what) => { told.push(what); if (what === 'changed') changes += 1; });
  const ACCOUNT = { type: 'table', table: 'account' };
  const DASHBOARD = { type: 'dashboard', id: ID };
  const steps = [
    ['a hold', () => barrier.hold('h', [ACCOUNT, DASHBOARD], [ID], 'held'), 1],
    ['the same hold again', () => barrier.hold('h', [ACCOUNT, DASHBOARD], [ID], 'held'), 0],
    ['the release of a hold that is not there', () => barrier.release('missing'), 0],
    ['the release of the hold', () => barrier.release('h'), 1],
    ['its release again', () => barrier.release('h'), 0],
    ['a block', () => barrier.block('contact', 'failed'), 1],
    ['the same block', () => barrier.block('contact', 'failed'), 0],
    ['another reason for it', () => barrier.block('contact', 'failed again'), 1],
    ['a block of nothing', () => barrier.block('', 'failed'), 0],
    ['a route', () => barrier.route('lead', 'routed'), 1],
    ['the same route', () => barrier.route('lead', 'routed'), 0],
    ['a dashboard blocked', () => barrier.blockScope(DASHBOARD, 'failed'), 1],
    ['the same again', () => barrier.blockScope(DASHBOARD, 'failed'), 0],
    ['a table blocked as a scope', () => barrier.blockScope({ type: 'table', table: 'task' }, 'failed'), 1],
    ['ids registered', () => barrier.registerKnown([ACCOUNT], ['22222222-2222-2222-2222-222222222222']), 1],
    ['the same ids', () => barrier.registerKnown([ACCOUNT], ['22222222-2222-2222-2222-222222222222']), 0],
    ['a target noted', () => barrier.noteTarget('account', ['form', ID]), 1],
    ['the same target', () => barrier.noteTarget('account', ['form', ID]), 0],
    ['a quarantine', () => barrier.quarantine([{ type: 'table', table: 'opportunity' }], [], 'failed'), 1],
    ['a read', () => [barrier.blocks('account'), barrier.withheld(), barrier.blockedTables()], 0],
    ['everything withheld', () => barrier.withholdAll('the store could not be read'), 1],
    ['everything withheld again', () => barrier.withholdAll('the store could not be read'), 0],
  ];
  for (const [name, act, expected] of steps) {
    const before = changes;
    told.length = 0;
    act();
    assert.equal(changes - before, expected, name);
    assert.deepEqual(told, expected ? ['changing', 'changed'] : [], `${name}: told`);
  }
  const before = changes;
  const pin = barrier.pinCreate({ collection: 'systemforms', idField: 'formid', id: ID, matches: () => true });
  const pinned = changes;
  pin.release();
  pin.release();
  assert.deepEqual([pinned - before, changes - pinned], [1, 1], 'a pin counts when placed and once when released');
});

// The read a plain dashboard's ordinary publish is checked against: one identity per hold record, so a released hold placed again
// under the same token and dashboard is not the hold an earlier answer named, and a hold of more than that one dashboard names none.
test('ordinaryHold names the hold of exactly one dashboard under its token, and a hold placed again is another identity', () => {
  const barrier = createPublicationBarrier();
  const screen = barrier.publishScreen();
  const board = { type: 'dashboard', id: ID };
  assert.equal(screen.ordinaryHold('t', ID), null, 'nothing held');
  barrier.hold('t', [board], [ID], 'held');
  const first = screen.ordinaryHold('t', ID);
  assert.ok(first !== null && Object.isFrozen(first) && Object.keys(first).length === 0, 'an opaque identity');
  assert.equal(screen.ordinaryHold('t', `{${ID.toUpperCase()}}`), first, 'the same hold, however its id is spelled');
  assert.equal(barrier.publishScreen().ordinaryHold('t', ID), first, 'stable across screens');
  assert.equal(screen.ordinaryHold('other', ID), null, 'another token');
  assert.equal(screen.ordinaryHold('t', '22222222-2222-2222-2222-222222222222'), null, 'another dashboard');
  barrier.release('t');
  assert.equal(screen.ordinaryHold('t', ID), null, 'released');
  barrier.hold('t', [board], [ID], 'held');
  assert.ok(screen.ordinaryHold('t', ID) !== null && screen.ordinaryHold('t', ID) !== first, 'held again: another identity');
  barrier.hold('t', [{ type: 'table', table: 'account' }], [], 'held');
  assert.equal(screen.ordinaryHold('t', ID), null, 'a hold that also holds a table');
  barrier.hold('u', [board, { type: 'dashboard', id: '22222222-2222-2222-2222-222222222222' }], [], 'held');
  assert.equal(screen.ordinaryHold('u', ID), null, 'a hold of two dashboards');
});

// Only createWithholdAllBarrier makes a barrier that withholds everything: the ordinary factory reads no argument, so a caller's
// object — null, or one whose own or inherited `withholdAll` throws when read — can neither make it withhold all nor break it.
test('an ordinary barrier reads nothing it is handed; a withhold-all barrier is made by its own constructor, needs its reason, and blocks() records nothing', () => {
  const trap = () => { throw new Error('the ordinary factory read its argument'); };
  for (const given of [undefined, null, Object.defineProperty({}, 'withholdAll', { get: trap, enumerable: true }), Object.create(Object.defineProperty({}, 'withholdAll', { get: trap }))]) {
    const barrier = createPublicationBarrier(given);
    assert.equal(barrier.blocks('account'), false);
    assert.deepEqual(barrier.withheld(), []);
  }
  for (const label of [undefined, null, '', '  ', 7, { toString: () => 'x' }]) assert.throws(() => createWithholdAllBarrier(label), TypeError);
  const all = createWithholdAllBarrier('the store could not be read');
  const before = JSON.stringify(all.withheld());
  assert.equal(all.blocks('account'), true);
  assert.equal(all.blocks('contoso_item'), true);
  assert.equal(JSON.stringify(all.withheld()), before, 'asking is not recording');
});

test('the pin screen answers its read methods and batch path as predicates: no Set, pattern or other mutable value is exported', () => {
  const screen = require('../../../../../../plugins/model-apps/scripts/host/publication-pin-screen.js');
  assert.deepEqual(Object.entries(screen).filter(([, value]) => typeof value !== 'function').map(([key]) => key), []);
  assert.deepEqual([screen.isReadMethod('GET'), screen.isReadMethod('HEAD'), screen.isReadMethod('DELETE'), screen.isReadMethod('get')], [true, true, false, false]);
  // Asked twice in a row: a shared global pattern would move its lastIndex and answer the second ask differently.
  assert.deepEqual([screen.isBatchPath('/api/data/v9.2/$batch'), screen.isBatchPath('/api/data/v9.2/$batch'), screen.isBatchPath('/api/data/v9.2/$batch/x')], [true, true, false]);
});
