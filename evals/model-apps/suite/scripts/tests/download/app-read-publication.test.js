'use strict'; // @test area=download layer=root kind=behaviour
// A SUCCESSFUL app.read SAYS WHAT ITS PUBLICATION DID FROM THE INVOCATION'S OWN EVIDENCE. The publication the run's staging view
// opened is evidence the invocation owns (engine/native-views.js `published()`); a failure is already settled with it. A success is
// held to the same evidence: an operation that answers a `publication` other than what the commit did — `none` after an
// acknowledged commit, or `published` when nothing was committed — is not a success, and the answer says what the publication may
// have changed. The answer is read once into an owned plain copy that is both checked and delivered: a getter or a Proxy that
// would answer the check and the delivery differently is refused, and `none` beside any other member is inconsistent. Composed:
// the recorded download replayed through the engine in Node (helpers/app-read-replay.js), with the registered operation's answer
// altered at its return.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { recordDownload, hostAnswering, runInNode, stagedBytes } = require('../helpers/app-read-replay.js');
const OPERATIONS = require('../../../../../../plugins/model-apps/engine/operations/registry.js').allOperations();

let recorded = null;
const recording = async () => (recorded ||= await recordDownload({ root: makeTempDir('app-read-publication-'), guessedPage: false }));

// The registered operation answering `alter(original)` (`original()` runs the real one) instead; put back after the run.
async function withAnswer(alter, run) {
  const op = Object.values(OPERATIONS).find((candidate) => candidate.id === 'app.read');
  const original = op.run;
  op.run = async function altered(context) { return alter(() => original.call(this, context)); };
  try {
    return await run();
  } finally {
    op.run = original;
  }
}

test('the control: a successful read answers the publication its commit made', async () => {
  const { sent, app } = await recording();
  const answering = hostAnswering(sent);
  const { answer } = await runInNode(answering, app);
  assert.equal(answer.ok, true, JSON.stringify(answer));
  assert.deepEqual(answer.result.publication, { state: 'published', baseline: 'written' });
});

test("an answer of publication 'none' after an acknowledged commit is not a success: it fails with the commit's facts", async () => {
  const { sent, app } = await recording();
  const answering = hostAnswering(sent);
  const { answer } = await withAnswer(async (original) => ({ ...(await original()), publication: { state: 'none', dispatched: true } }), () => runInNode(answering, app));
  assert.ok(stagedBytes(answering.host).spec, 'the commit was acknowledged: the spec was published');
  assert.equal(answer.ok, false, JSON.stringify(answer));
  assert.equal(answer.error.code, 'OPERATION_FAILED');
  assert.equal(answer.error.outcome, 'unknown');
  assert.deepEqual(answer.error.publication, { state: 'published', baseline: 'written' });
});

test("an answer of publication 'published' when nothing was committed is not a success, and it changed nothing", async () => {
  const { sent, app } = await recording();
  const { answer: real } = await runInNode(hostAnswering(sent), app);
  assert.equal(real.ok, true, JSON.stringify(real));
  // A producer that reads nothing, stages nothing and commits nothing, yet answers what the published read answered.
  const answering = hostAnswering(sent);
  const { answer } = await withAnswer(() => ({ ...real.result }), () => runInNode(answering, app));
  assert.equal(stagedBytes(answering.host).spec, null, 'nothing was committed');
  assert.equal(answer.ok, false, JSON.stringify(answer));
  assert.equal(answer.error.code, 'OPERATION_FAILED');
  assert.equal(answer.error.outcome, 'nothing');
  assert.equal(answer.error.publication, undefined);
});
// The answer is read ONCE, into an owned plain copy, and that copy is both what is checked and what is delivered: a value that
// would answer one thing to the check and another to the delivery (a Proxy, a getter) cannot pass. `none` is exactly `{ state:
// 'none' }`: with any other member it is inconsistent, so it is refused; with no commit, the delivered publication is that.
for (const diagnostics of ['safe', 'full']) {
  test(`a Proxy answering the commit's publication to a read, and 'none' as its own data, is not a success (${diagnostics})`, async () => {
    const { sent, app } = await recording();
    const answering = hostAnswering(sent);
    const faces = (result) => new Proxy({ ...result, publication: { state: 'none' } }, {
      get: (target, key, receiver) => (key === 'publication' ? { ...result.publication } : Reflect.get(target, key, receiver)),
    });
    const { answer } = await withAnswer(async (original) => faces(await original()), () => runInNode(answering, app, { diagnostics }));
    assert.ok(stagedBytes(answering.host).spec, 'the commit was acknowledged');
    assert.equal(answer.ok, false, JSON.stringify(answer));
    assert.equal(answer.error.code, 'OPERATION_FAILED');
    assert.equal(answer.error.outcome, 'unknown');
    assert.deepEqual(answer.error.publication, { state: 'published', baseline: 'written' });
  });

  test(`a publication behind a getter is not plain data, so not a success (${diagnostics})`, async () => {
    const { sent, app } = await recording();
    const answering = hostAnswering(sent);
    const getter = (result) => Object.defineProperty({ ...result }, 'publication', { get: () => ({ ...result.publication }), enumerable: true });
    const { answer } = await withAnswer(async (original) => getter(await original()), () => runInNode(answering, app, { diagnostics }));
    assert.equal(answer.ok, false, JSON.stringify(answer));
    assert.equal(answer.error.code, 'OPERATION_FAILED');
    assert.equal(answer.error.outcome, 'unknown');
    assert.deepEqual(answer.error.publication, { state: 'published', baseline: 'written' });
  });

  test(`'none' with any other member is inconsistent and refused, with no commit too; exactly 'none' is delivered as such (${diagnostics})`, async () => {
    const { sent, app } = await recording();
    const { answer: real } = await runInNode(hostAnswering(sent), app);
    for (const publication of [{ state: 'none', baseline: 'written' }, { state: 'none', dispatched: false }]) {
      const answering = hostAnswering(sent);
      const { answer } = await withAnswer(() => ({ ...real.result, publication }), () => runInNode(answering, app, { diagnostics }));
      assert.equal(stagedBytes(answering.host).spec, null, 'nothing was committed');
      assert.equal(answer.ok, false, JSON.stringify(answer));
      assert.equal(answer.error.code, 'OPERATION_FAILED');
      assert.equal(answer.error.outcome, 'nothing');
    }
    const { answer } = await withAnswer(() => ({ ...real.result, publication: { state: 'none' } }), () => runInNode(hostAnswering(sent), app, { diagnostics }));
    assert.equal(answer.ok, true, JSON.stringify(answer));
    assert.deepEqual(answer.result.publication, { state: 'none' });
  });
}
