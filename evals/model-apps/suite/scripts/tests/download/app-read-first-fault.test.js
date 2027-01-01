'use strict'; // @test area=download layer=root kind=behaviour
// THE FIRST FAULT WINS, on the composed path (the recorded command-line download replayed through the registered app.read in Node;
// helpers/app-read-replay.js). A read the engine refuses faults the invocation's read session (engine/gates/session-fault.js):
//   - a cancel that comes AFTER the fault does not replace it: the session root answers the fault, and the run fails with its code,
//     in the safe answer too (`details.faultCode`), having changed nothing;
//   - a refusal that comes after the cancel is the cancel's own consequence (the session was revoked by it), not a fault: a cancelled
//     run with no earlier fault stays cancelled, as it was.
// The refusals are planted probes: the vendored SDK core with `withTransport` tapped, so on the read's first request its
// transport is also asked — once, its rejection swallowed as an SDK or feature code could — for a continuation no page issued.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { recordDownload, hostAnswering, runInNode, stagedBytes } = require('../helpers/app-read-replay.js');
const OPERATIONS = require('../../../../../../plugins/model-apps/engine/operations/registry.js').allOperations();

const NOTHING_STAGED = { fragments: null, tree: {}, spec: null, baseline: null, unpublished: 0 };
const FORGED = 'appmodules?$select=appmoduleid&$skiptoken=%3Ccookie%20pagenumber%3D%222%22%2F%3E';

let recorded = null;
const recording = async () => (recorded ||= await recordDownload({ root: makeTempDir('app-read-first-fault-'), guessedPage: false }));

// The vendored core, its `withTransport` tapped: on the first request, `before()` runs, the forged continuation is asked and its
// answer swallowed (its code pushed to `trail`), then `after()` runs — all before the first request itself goes on.
function forgingCore(core, trail, { before = () => {}, after = () => {} }) {
  let fired = false;
  const tapped = Object.create(null);
  for (const key of Object.keys(core)) tapped[key] = core[key];
  tapped.withTransport = (over, live) => core.withTransport(over, (transport) => {
    const own = live(transport);
    return Object.create(own, {
      get: {
        value: async (url, ...rest) => {
          if (!fired) {
            fired = true;
            before();
            await own.get(`${String(url).split('/api/data/v9.0/')[0]}/api/data/v9.0/${FORGED}`).then(() => trail.push('answered'), (error) => trail.push(error && error.code));
            after();
          }
          return own.get(url, ...rest);
        },
      },
    });
  });
  return tapped;
}

// The registered operation with its session port wrapped only to keep what the session root answered.
async function keepingOutcome(run) {
  const op = Object.values(OPERATIONS).find((candidate) => candidate.id === 'app.read');
  const original = op.run;
  const outcomes = [];
  op.run = async function keeping(context) {
    const read = async (use, options) => { const outcome = await context.ports.session.read(use, options); outcomes.push(outcome); return outcome; };
    return original.call(this, { ...context, ports: Object.freeze({ ...context.ports, session: Object.freeze({ read }) }) });
  };
  try {
    return { ...(await run()), outcomes };
  } finally {
    op.run = original;
  }
}

async function forgedRead(order, diagnostics) {
  const { sent, app } = await recording();
  const answering = hostAnswering(sent);
  const trail = [];
  const cancel = () => { trail.push('cancel'); answering.host.cancel(); };
  const hooks = order === 'fault, then cancel' ? { after: cancel } : { before: cancel };
  const ports = (given) => ({ ...given, sdk: { ...given.sdk, core: forgingCore(given.sdk.core, trail, hooks) } });
  const run = await keepingOutcome(() => runInNode(answering, app, { diagnostics, ports }));
  assert.equal(stagedBytes(answering.host).spec, null, 'nothing published');
  assert.deepEqual(answering.host.stagingState(), NOTHING_STAGED);
  return { ...run, trail };
}

for (const diagnostics of ['safe', 'full']) {
  test(`a fault raised before the cancel is what the session answers and the run fails with (${diagnostics})`, async () => {
    const { answer, outcomes, trail } = await forgedRead('fault, then cancel', diagnostics);
    assert.deepEqual(trail, ['READ_CONTINUATION_UNISSUED', 'cancel'], 'refused unsent, swallowed, then cancelled');
    assert.equal(outcomes.length, 1);
    assert.equal(outcomes[0].status, 'failed', 'the cancel did not replace the fault');
    assert.equal(outcomes[0].error.code, 'READ_CONTINUATION_UNISSUED');
    assert.equal(answer.ok, false, JSON.stringify(answer));
    assert.equal(answer.error.code, 'OPERATION_FAILED');
    assert.equal(answer.error.outcome, 'nothing');
    assert.deepEqual(answer.error.details, { faultCode: 'READ_CONTINUATION_UNISSUED' });
    assert.doesNotMatch(answer.error.message, /cancelled/);
  });

  test(`a refusal that comes after the cancel is the cancel's own: the run stays cancelled (${diagnostics})`, async () => {
    const { answer, outcomes, trail } = await forgedRead('cancel, then refusal', diagnostics);
    // The cancel revoked the read's scope, so the gate refuses the request before the checked transport sees it.
    assert.deepEqual(trail, ['cancel', 'gate-scope-refused'], 'cancelled, then refused unsent and swallowed');
    assert.equal(outcomes.length, 1);
    assert.equal(outcomes[0].status, 'cancelled');
    assert.equal(answer.ok, false, JSON.stringify(answer));
    assert.equal(answer.error.outcome, 'nothing');
    assert.equal(answer.error.details, undefined, 'no fault is named');
    if (diagnostics === 'full') assert.match(answer.error.message, /cancelled/);
  });
}
