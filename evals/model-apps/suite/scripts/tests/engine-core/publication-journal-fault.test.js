'use strict'; // @test area=engine-core layer=root kind=behaviour
// A managed publication whose dispatch journal fails once, and a publisher that swallows that failure and publishes
// again (helpers/publication-journal-fault-scenarios.js), on a real binding store reopened by a fresh run. The permit is
// spent before its journal runs, so nothing more is sent under it; the journal's failure is then propagated as it is —
// never a second journal of a publish nobody sent:
//   - the write never started: the publication stays owed, and a fresh checked run pays it once;
//   - the write landed, then threw: the dispatch stays uncertain under its token, and the fresh run reads the layers
//     and sends nothing.
// A failure the publisher reports itself still wins over the journal's, with its own code and message (its own error, and
// the checked table route's "no usable answer" while another build holds the store's lease); and a publish that never
// reached the barrier, with no fault at all, is still recorded unconfirmed and refused.
const test = require('node:test');
const assert = require('node:assert/strict');
const { publishManagedScope, confirmUncertainPublication } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { SCENARIOS, TOKEN, GROUP, OWN_FAILURE } = require('../helpers/publication-journal-fault-scenarios.js');

const M = { publishManagedScope, confirmUncertainPublication, createPublicationBarrier };
const JOURNAL_FAILED = { code: 'ENOSPC', message: 'no space left on the device' };
const UNCERTAIN = { state: 'dispatching', dispatchToken: TOKEN };

const PRE_WRITE = {
  first: JOURNAL_FAILED, sends: 0, marks: 1, stored: { state: 'owed', dispatchToken: null },
  reopened: { debt: ['eligible'], stored: { state: 'owed', dispatchToken: null } },
  recovery: { confirmed: [], unconfirmed: [] },
  pay: { sent: true, withheld: false, confirmed: [GROUP] }, sendsAfter: 1, final: { state: 'confirmed', dispatchToken: 'publish-2' },
};
const POST_WRITE = {
  first: JOURNAL_FAILED, sends: 0, marks: 1, stored: UNCERTAIN,
  reopened: { debt: ['uncertain'], stored: UNCERTAIN },
  recovery: { confirmed: [], unconfirmed: [{ ...GROUP, code: 'managed-publication-unconfirmed' }] },
  pay: 'managed-publication-unconfirmed', sendsAfter: 0, final: UNCERTAIN,
};
const OWN = { code: 'EAFTER', message: OWN_FAILURE };
const UNCONFIRMED = { state: 'unconfirmed', dispatchToken: TOKEN };
const EXPECTED = {
  'the journal throws pre-write, the publisher swallows both answers': PRE_WRITE,
  'the journal throws pre-write, the publisher returns the second, local 409': PRE_WRITE,
  'the journal throws pre-write, the publisher throws its own error after swallowing the first': { ...PRE_WRITE, first: OWN },
  'the journal throws post-write, the publisher swallows both answers': POST_WRITE,
  'the journal throws post-write, the publisher returns the second, local 409': POST_WRITE,
  'the journal throws post-write, the publisher throws its own error after swallowing the first': { ...POST_WRITE, first: OWN },
  'no fault, the publisher sends nothing through the barrier': {
    first: { code: 'managed-publication-unconfirmed', message: 'the publish of managed form "account/main" did not pass the publication barrier, so whether it was sent is unknown' },
    sends: 0, marks: 1, stored: UNCONFIRMED,
    reopened: { debt: ['uncertain'], stored: UNCONFIRMED },
    recovery: POST_WRITE.recovery, pay: 'managed-publication-unconfirmed', sendsAfter: 0, final: UNCONFIRMED,
  },
  'the checked table route, the binding store lease held by another build': {
    out: 'publish-failed',
    halts: [{ phase: 'publish', label: 'the publish of table account', code: 'publish-failed', cause: { code: 'publish-failed', message: 'PublishXml got no usable answer (CONNECTION_ERROR)' } }],
    sends: 0, stored: { state: 'owed', dispatchToken: null },
  },
};
test('every journal fault scenario has its expected outcome', () => {
  assert.deepEqual(Object.keys(EXPECTED).sort(), Object.keys(SCENARIOS).sort());
});

for (const [name, scenario] of Object.entries(SCENARIOS)) {
  test(`managed publication: ${name}`, async () => {
    assert.deepEqual(await scenario(M), EXPECTED[name]);
  });
}
