'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The publish permit's callbacks (host/publication-barrier.js withSendPermit): a refusal is sticky before `onRefused` is
// told, and the permit is spent before `onDispatch` runs, so a callback that throws — its journal or report write failed
// — and a caller that swallows that failure and publishes again can neither be told twice nor publish a second time.
// Every scenario of helpers/permit-callback-scenarios.js is pinned to its whole outcome and trace: the two throwing-callback
// cases to the corrected behaviour, every other one to exactly what the barrier did before the callback order changed.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { withRequestScope } = require('../../../../../../plugins/model-apps/engine/context/request-scope.js');
const { SCENARIOS } = require('../helpers/permit-callback-scenarios.js');

// The scenarios publish inside `withSendPermit(args, fn)` through their world's one client. The barrier carries no permit beside
// the requests (its withSendPermit refuses before `fn` runs), so this barrier hands the permit the way a run's view does: it takes
// the barrier's sendPermitFacets, and while `fn` runs each request the gated transport is handed carries those facets, as a
// request of the permit's view carries them; the permit ends when `fn` settles. Every other member is the real barrier's.
function permitOnTheRequest() {
  const barrier = createPublicationBarrier();
  let carried = null;
  return Object.assign(Object.create(barrier), {
    gateRequest(socket) {
      const gated = barrier.gateRequest(socket);
      return (req) => gated(carried ? withRequestScope(req, carried) : req);
    },
    async withSendPermit(args, fn) {
      const { facets, end } = barrier.sendPermitFacets(args);
      carried = facets;
      try { return await fn(); } finally { carried = null; end(); }
    },
  });
}

const PUBLISH_ACCOUNT = 'send POST PublishXml {"ParameterXml":"<importexportxml><entities><entity>account</entity></entities></importexportxml>"}';
const SENT_ONCE = '409 publication-withheld: a second publish request of the managed publication of account was not sent: it is sent once';
const NOT_ONLY = '409 publication-refused: a publish request under the managed publication of account was not sent: it cannot be shown to publish only that scope';

const EXPECTED = {
  'an ordinary permitted publish, then a second one under the same permit': {
    out: ['204', SENT_ONCE], scope: 'ok undefined', trace: ['token', 'permit dispatch', PUBLISH_ACCOUNT],
  },
  'a refusal told to a well-behaved onRefused, then the exact publish': {
    out: ['409 publication-refused: a publish request under the managed publication of account was not sent: it names account, contact', NOT_ONLY],
    scope: 'ok undefined', trace: ['token', 'permit refused'],
  },
  'a publish withheld by another hold': {
    out: ['204'], scope: 'ok undefined', trace: ['token', 'permit withheld'],
  },
  // The client refreshes its token and sends again; the permit is spent, so the re-send is answered "sent once" (a 401
  // is not continued on this route).
  'a permitted publish answered 401': {
    out: [SENT_ONCE, SENT_ONCE], scope: 'ok undefined', trace: ['token', 'permit dispatch', PUBLISH_ACCOUNT, 'token'],
  },
  'a $batch that publishes, under the permit': {
    out: [NOT_ONLY, NOT_ONLY], scope: 'ok undefined', trace: ['token', 'permit refused'],
  },
  // onDispatch is called synchronously and its answer is not read: a rejected promise neither stops nor refunds the send.
  'an onDispatch that answers a rejected promise, then a second publish': {
    out: ['204', SENT_ONCE], scope: 'ok undefined', trace: ['token', 'permit dispatch', PUBLISH_ACCOUNT],
  },
  // Before: the refusal was recorded only after onRefused returned, so its throw left the permit open and the exact
  // publish after it was dispatched and sent.
  'a throwing onRefused, its failure swallowed, then the exact publish': {
    out: ['failed : the report write failed', NOT_ONLY], scope: 'ok undefined', trace: ['token', 'permit refused'],
  },
  // Before: the permit was marked dispatched only after onDispatch returned, so its throw refunded it and the second
  // publish was dispatched again and sent. Nothing is sent for the first call (its dispatch could not be recorded).
  'a throwing onDispatch, its failure swallowed, then a second publish': {
    out: ['failed : the journal write timed out', SENT_ONCE], scope: 'ok undefined', trace: ['token', 'permit dispatch'],
  },
};

test('every permit callback scenario has its expected outcome and trace', () => {
  assert.deepEqual(Object.keys(EXPECTED).sort(), Object.keys(SCENARIOS).sort());
});

for (const [name, scenario] of Object.entries(SCENARIOS)) {
  test(`publish permit: ${name}`, async () => {
    assert.deepEqual(await scenario(permitOnTheRequest), EXPECTED[name]);
  });
}

test('a throwing onRefused is told once and leaves the permit refused: a swallowed failure and the exact publish after it send nothing', async () => {
  const { out, trace } = await SCENARIOS['a throwing onRefused, its failure swallowed, then the exact publish'](permitOnTheRequest);
  assert.equal(trace.filter((l) => l === 'permit refused').length, 1, 'no repeated notification');
  assert.ok(!trace.some((l) => l.startsWith('send ')), 'no publish');
  assert.ok(!trace.includes('permit dispatch'));
  assert.match(out[1], /^409 publication-refused/);
});

test('a throwing onDispatch leaves the permit spent: a swallowed failure and a second publish send nothing and are not marked again', async () => {
  const { out, trace } = await SCENARIOS['a throwing onDispatch, its failure swallowed, then a second publish'](permitOnTheRequest);
  assert.equal(trace.filter((l) => l === 'permit dispatch').length, 1, 'the dispatch is marked once');
  assert.ok(!trace.some((l) => l.startsWith('send ')), 'no second publish (and the first was never sent)');
  assert.equal(out[1], SENT_ONCE);
});
