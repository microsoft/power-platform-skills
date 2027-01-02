'use strict'; // @test area=download layer=root kind=behaviour
// WHAT A PUBLICATION DID SURVIVES THE SETTLEMENT of app.read. Once the staging commit was dispatched, no answer the engine gives —
// the operation's own failure, a throw it settles, a warning or result it refuses as not plain data, the fixed envelope it falls back
// on — may say the run "changed nothing", and each carries the publication's facts (`error.publication`: its state, the confirmed
// prefix and the step whose effect is unknown, or the baseline), read from the run's own staging publication, not from the
// operation's answer. Every case is a whole recorded read on the composed path (helpers/app-read-replay.js: the engine in Node, its
// session root, gate view, checked transport and sending client, the memory host's staging) with ONE producer fault injected in the
// registered operation after the read published, so the folder really shows the spec when the answer is settled.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { recordDownload, hostAnswering, runInNode, stagedBytes } = require('../helpers/app-read-replay.js');
const appRead = require('../../../../../../plugins/model-apps/engine/operations/app-read.js');

let recording = null;
const recorded = async () => (recording ||= recordDownload({ root: makeTempDir('app-read-settlement-') }));

// Run the recorded read with `fault(answer, context)` called after the registered operation answered: what it returns is the answer.
async function readWith(fault, { diagnostics, inject } = {}) {
  const { sent, app } = await recorded();
  const answering = hostAnswering(sent);
  if (inject) answering.host.inject(...inject);
  const original = appRead.run;
  appRead.run = async function faulted(context) {
    return fault(await original.call(this, context), context);
  };
  try {
    const { answer } = await runInNode(answering, app, diagnostics ? { diagnostics } : {});
    return { answer, staged: stagedBytes(answering.host) };
  } finally {
    appRead.run = original;
  }
}

const PUBLISHED = { state: 'published', baseline: 'written' };

test('a warning refused as not plain data after the read published is NOT_PLAIN_DATA that may have changed the folder, with the facts', async () => {
  const { answer, staged } = await readWith((answer, { warn }) => {
    warn(() => 'not plain');
    return answer;
  });
  assert.ok(staged.spec, 'the folder shows the spec the read published');
  assert.equal(answer.ok, false);
  assert.equal(answer.error.code, 'NOT_PLAIN_DATA');
  assert.equal(answer.error.outcome, 'unknown');
  assert.deepEqual(answer.error.publication, PUBLISHED);
});

test('a throw after the read published is settled as a failure whose effect is not known, safe and full, with the facts', async () => {
  for (const diagnostics of ['safe', 'full']) {
    const { answer, staged } = await readWith(() => { throw new Error('the operation failed after it published'); }, { diagnostics });
    assert.ok(staged.spec, `${diagnostics}: the folder shows the spec`);
    assert.equal(answer.ok, false);
    assert.equal(answer.error.code, 'OPERATION_FAILED');
    assert.equal(answer.error.outcome, 'unknown', `${diagnostics}: ${JSON.stringify(answer.error)}`);
    assert.doesNotMatch(answer.error.message, /changed nothing/);
    assert.deepEqual(answer.error.publication, PUBLISHED, diagnostics);
  }
});

test('a result the safe boundary cannot assemble after the read published falls back on the fixed envelope, which carries the facts', async () => {
  const { answer, staged } = await readWith((answer) => ({ ...answer, publication: { ...answer.publication, state: 'not a state' } }));
  assert.ok(staged.spec);
  assert.equal(answer.ok, false);
  assert.equal(answer.error.code, 'OPERATION_FAILED');
  assert.equal(answer.error.outcome, 'unknown');
  assert.deepEqual(answer.error.publication, PUBLISHED);
});

test('a commit that stopped part-way is reported with its confirmed prefix and the step whose effect is unknown, safe and full', async () => {
  for (const diagnostics of ['safe', 'full']) {
    const { answer } = await readWith((answer) => answer, { diagnostics, inject: ['staging.commit', { at: 'spec', took: false }] });
    assert.equal(answer.ok, false);
    assert.equal(answer.error.code, 'OPERATION_FAILED');
    // 'unknown', not 'partial': whether the step that failed took effect is not known, so neither is all the run changed.
    assert.equal(answer.error.outcome, 'unknown', `${diagnostics}: ${JSON.stringify(answer.error)}`);
    assert.deepEqual(answer.error.publication, { state: 'partial', confirmed: 'tree', unknown: 'spec' }, diagnostics);
  }
});

test('a read refused before its commit was dispatched still changed nothing, and carries no publication', async () => {
  const { answer, staged } = await readWith(() => { throw new Error('a fault after a refused commit'); }, { inject: ['staging.commit', { at: 'checks' }] });
  assert.equal(staged.spec, null);
  assert.equal(answer.ok, false);
  assert.equal(answer.error.outcome, 'nothing');
  assert.equal(answer.error.publication, undefined);
});
