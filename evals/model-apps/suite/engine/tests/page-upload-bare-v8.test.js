'use strict'; // @test area=engine-core layer=unit kind=behaviour
// page.upload and page.command (folded from scripts/genpage-upload.js and genpage.js) run in a bare V8 realm with no Node
// (helpers/write-realm.js). The proof is AT THE PORT: in the realm, over in-memory port methods that answer the same texts
// (helpers/page-upload-memory.js), each operation calls the same methods with the same arguments in the same order and answers the same
// envelope as on Node under the `local` profile; the `hosting` profile refuses it the same way on both sides (each is OFF there); and
// the run leaves nothing behind in the realm. The upload's rule called as the command line calls it (engine/features/pages/page-upload.js
// prepareUpload, then runUpload) makes the same calls as the operation, which adds only the lease around the second phase. What the
// command line sends for the same runs is pinned by scripts/tests/cli/page-upload-pins.test.js and genpage-upload-write-faults.test.js.
// That the proof catches a Node global planted on either operation's path is shown in page-upload-bare-v8-mutants-<group>.test.js
// (helpers/page-upload-realm-cases.js MUTANT_GROUPS), each plant bundling a copy of the engine; this file holds the guard that every
// group is run.
const test = require('node:test');
const assert = require('node:assert/strict');
const { sameInRealmAsOnNode } = require('./helpers/write-realm.js');
const { prepareUpload, runUpload } = require('../../../../../plugins/model-apps/engine/features/pages/page-upload.js');
const memory = require('./helpers/page-upload-memory.js');
const { uploadCase, commandCase, names, mutantSplitGuard } = require('./helpers/page-upload-realm-cases.js');

mutantSplitGuard();

test('page.upload creates, places and adds the page in the realm as on Node, in the same order, under the app\'s lease', async () => {
  const { answer, calls } = await sameInRealmAsOnNode(uploadCase({ appId: memory.APP, addToSitemap: true, solution: 'ContosoCore' }));
  assert.equal(answer.ok, true);
  assert.equal(answer.result.pageId, memory.PAGE);
  assert.equal(answer.result.addedToSitemap, true);
  assert.equal(answer.result.addedToSolution, true);
  // The checks read the disk before the environment is asked anything; then, under the lease, the solution, the language, the
  // navigation, the create, the base marker, the placement and the solution's add.
  assert.deepEqual(names(calls), [
    'files.openMarker', 'files.readBytes', 'environment.underLease', 'environment.solutionTarget', 'environment.baseLanguage',
    'environment.enumeratePages', 'environment.create', 'files.resolve', 'files.readPlainText', 'files.pageHash', 'environment.read',
    'files.pageHash', 'files.writeMarker', 'environment.placeInApp', 'environment.addToSolution',
  ]);
  assert.equal(calls[2][2], memory.APP, 'the lease is the named app\'s');
});

test('page.upload refuses a bindings file that is not a plain file in the realm as on Node, with nothing asked of the environment', async () => {
  const { answer, calls } = await sameInRealmAsOnNode(uploadCase({ connectors: 'connectors.json' }, { files: { linkProblem: () => 'is a symbolic link' } }));
  assert.match(answer.error.message, /^--connectors is a symbolic link/);
  assert.equal(answer.ok, false);
  assert.equal(answer.error.code, 'OPERATION_FAILED');
  assert.equal(answer.error.outcome, 'nothing');
  assert.deepEqual(calls.filter(([port]) => port === 'environment'), []);
});

test('page.upload answers a failed publish of a created page as OPERATION_FAILED in the realm as on Node, its page id kept', async () => {
  const failed = { environment: { create: () => ({ pageId: memory.PAGE, publish: { kind: 'failed', detail: 'the publish timed out' } }) } };
  const { answer } = await sameInRealmAsOnNode(uploadCase({}, failed));
  assert.equal(answer.ok, false);
  assert.equal(answer.error.code, 'OPERATION_FAILED');
  assert.equal(answer.error.details.outcome.pageId, memory.PAGE);
  // A failure that proves nothing (no answer behind it) may have been applied, so the page is not said to be live or not.
  assert.match(answer.error.details.outcome.error, /its publish was sent and failed \(the publish timed out\), so it may have taken effect: whether the page is live is not known\. Check the published page first\./);
});

test('the upload rule, called as the command line calls it, makes the operation\'s calls but the lease, and answers its result', async () => {
  const flags = { env: memory.ENV, 'code-file': memory.SOURCE_FILE, 'app-id': memory.APP, 'add-to-sitemap': true, solution: 'ContosoCore' };
  const direct = memory.uploadWorld();
  const checked = await prepareUpload(flags, { files: direct.ports.files });
  const result = await runUpload(checked.prepared, direct.ports);
  const viaOperation = await sameInRealmAsOnNode(uploadCase({ appId: memory.APP, addToSitemap: true, solution: 'ContosoCore' }));
  assert.equal(result.ok, true);
  assert.deepEqual(viaOperation.answer.result, result.payload);
  // The in-memory world records [port, name, args]; the realm proof's recorder [port, name, ...args]. The lease is the operation's own.
  const direct_ = direct.calls.map(([port, name, args]) => [port, name, JSON.stringify(args)]);
  const operation = viaOperation.calls.filter(([port, name]) => !(port === 'environment' && name === 'underLease'))
    .map(([port, name, ...args]) => [port, name, JSON.stringify(args)]);
  assert.deepEqual(operation, direct_);
});

test('page.command lists the environment\'s pages in the realm as on Node, asking the backend once', async () => {
  const { answer, calls } = await sameInRealmAsOnNode(commandCase('list', {}));
  assert.equal(answer.ok, true);
  assert.equal(answer.result.count, 1);
  assert.deepEqual(names(calls), ['environment.enumerateEnv']);
});

test('page.command places a page in an app under the app\'s lease in the realm as on Node', async () => {
  const { answer, calls } = await sameInRealmAsOnNode(commandCase('add-to-app', { appId: memory.APP, pageId: memory.PAGE }));
  assert.equal(answer.ok, true);
  assert.equal(answer.result.added, true);
  assert.deepEqual(names(calls), ['environment.underLease', 'environment.describe', 'environment.baseLanguage', 'environment.placeInApp']);
});
