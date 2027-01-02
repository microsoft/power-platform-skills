'use strict'; // @test area=download layer=root kind=behaviour
// THE SESSION FAULT IS ASKED WHERE THE EFFECTS HAPPEN, on the composed path (the recorded command-line download replayed through
// the registered app.read in Node; helpers/app-read-replay.js). A read the engine refuses faults the invocation's read session
// (engine/gates/session-fault.js), and the fault is asked:
//   - in the turn of the staging commit itself (engine/read/staging-publish.js `faulted`), after every write and read settled: a
//     refusal latched while publish waits leaves the commit unmade, nothing visible, and the run fails with the fault's code;
//   - at the run's final settlement, after the operation returned (engine/create-with-profile.js): a refusal latched after the commit
//     was acknowledged fails the run with the fault's code and the publication's facts — never a success, never "changed nothing".
// The refusal is a planted probe: the operation keeps the real facade it was handed and calls it after its session closed
// (SESSION_CLOSED, refused before anything is sent), catching the rejection.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { recordDownload, hostAnswering, runInNode, stagedBytes } = require('../helpers/app-read-replay.js');
const OPERATIONS = require('../../../../../../plugins/model-apps/engine/operations/registry.js').allOperations();

let recorded = null;
const recording = async () => (recorded ||= await recordDownload({ root: makeTempDir('app-read-fault-commit-'), guessedPage: false }));

// The registered operation, its views wrapped: the session's facade kept, and the staging publication's publish calling `poke(facade)`
// either right after publish was entered ('entered') or once it answered ('acknowledged').
async function withLateCall(when, run) {
  const op = Object.values(OPERATIONS).find((candidate) => candidate.id === 'app.read');
  const original = op.run;
  const pokes = [];
  op.run = async function poking(context) {
    let facade = null;
    const poke = () => {
      pokes.push(when);
      // Caught, as feature code that reads on with fewer rows would catch it.
      facade.queryRecords('appmodule', { select: ['uniquename'], top: 1 }).then(() => pokes.push('answered'), (error) => pokes.push(error && error.code));
    };
    const read = (use, options) => context.ports.session.read((sessions, ...rest) => { facade = sessions.app; return use(sessions, ...rest); }, options);
    const open = async () => {
      const staging = await context.ports.staging.open();
      const publish = async () => {
        if (when === 'entered') {
          const publishing = staging.publish();
          poke();
          return publishing;
        }
        const publication = await staging.publish();
        poke();
        return publication;
      };
      return Object.freeze({ ...staging, publish });
    };
    const ports = Object.freeze({ ...context.ports, session: Object.freeze({ read }), staging: Object.freeze({ open }) });
    return original.call(this, { ...context, ports });
  };
  try {
    return { ...(await run()), pokes };
  } finally {
    op.run = original;
  }
}

test('the control: the same wrapped views with no late call publish', async () => {
  const { sent, app } = await recording();
  const answering = hostAnswering(sent);
  const { answer } = await runInNode(answering, app);
  assert.equal(answer.ok, true, JSON.stringify(answer));
  assert.ok(stagedBytes(answering.host).spec);
});

for (const diagnostics of ['safe', 'full']) {
  test(`a refusal latched right after publish was entered leaves the commit unmade, and the run fails with its code (${diagnostics})`, async () => {
    const { sent, app } = await recording();
    const answering = hostAnswering(sent);
    const { answer, pokes } = await withLateCall('entered', () => runInNode(answering, app, { diagnostics }));
    assert.deepEqual(pokes.slice(0, 2), ['entered', 'SESSION_CLOSED'], 'the late call was refused, and caught');
    assert.equal(answering.sentCount(), sent.length, 'the refused call sent nothing');
    assert.equal(stagedBytes(answering.host).spec, null, 'nothing was committed');
    assert.equal(answer.ok, false, JSON.stringify(answer));
    assert.equal(answer.error.code, 'OPERATION_FAILED');
    assert.equal(answer.error.outcome, 'nothing');
    assert.deepEqual(answer.error.details, { faultCode: 'SESSION_CLOSED' });
    assert.equal(answer.error.publication, undefined);
  });

  test(`a refusal latched after the commit was acknowledged fails the run with its code and the publication's facts (${diagnostics})`, async () => {
    const { sent, app } = await recording();
    const answering = hostAnswering(sent);
    const { answer, pokes } = await withLateCall('acknowledged', () => runInNode(answering, app, { diagnostics }));
    assert.deepEqual(pokes.slice(0, 2), ['acknowledged', 'SESSION_CLOSED'], 'the late call was refused, and caught');
    assert.ok(stagedBytes(answering.host).spec, 'the commit was acknowledged: the spec was published');
    assert.equal(answer.ok, false, JSON.stringify(answer));
    assert.equal(answer.error.code, 'OPERATION_FAILED');
    assert.equal(answer.error.outcome, 'unknown', 'never "changed nothing"');
    assert.deepEqual(answer.error.details, { faultCode: 'SESSION_CLOSED' });
    assert.deepEqual(answer.error.publication, { state: 'published', baseline: 'written' });
  });
}

// A failure the operation answers after its commit is settled with the publication's facts, and its `outcome` is read for that in
// one look: a getter that throws there is the embedding run's reading's failure (REDACTOR_CONTRACT under full diagnostics), not a
// throw outside the operation.
test('a failure answered after the commit whose outcome cannot be read is the reading\'s failure (full)', async () => {
  const { sent, app } = await recording();
  const answering = hostAnswering(sent);
  const op = Object.values(OPERATIONS).find((candidate) => candidate.id === 'app.read');
  const original = op.run;
  op.run = async function failingAfterCommit(context) {
    await original.call(this, context);
    const made = context.failure(context.CODES.OPERATION_FAILED, 'failed after the commit');
    const [key] = Object.getOwnPropertySymbols(made);
    Object.defineProperty(made[key], 'outcome', { enumerable: true, get() { throw new Error('the outcome cannot be read'); } });
    return made;
  };
  try {
    await assert.rejects(runInNode(answering, app, { diagnostics: 'full' }), (error) => error.code === 'REDACTOR_CONTRACT');
    assert.ok(stagedBytes(answering.host).spec, 'the commit was made');
  } finally {
    op.run = original;
  }
});
