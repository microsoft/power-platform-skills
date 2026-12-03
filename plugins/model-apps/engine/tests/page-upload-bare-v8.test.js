'use strict'; // @test area=engine-core layer=unit kind=behaviour
// page.upload and page.command (folded from scripts/genpage-upload.js and genpage.js) run in a bare V8 realm with no Node
// (helpers/write-realm.js). The proof is AT THE PORT: in the realm, over in-memory port methods that answer the same texts
// (helpers/page-upload-memory.js), each operation calls the same methods with the same arguments in the same order and answers the same
// envelope as on Node under the `local` profile; the `hosting` profile refuses it the same way on both sides (each is OFF there); and
// the run leaves nothing behind in the realm. The upload's rule called as the command line calls it (engine/features/pages/page-upload.js
// prepareUpload, then runUpload) makes the same calls as the operation, which adds only the lease around the second phase. What the
// command line sends for the same runs is pinned by scripts/tests/page-upload-pins.test.js and genpage-upload-write-faults.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { sameInRealmAsOnNode } = require('./helpers/write-realm.js');
const { registeredEngine } = require('./helpers/registered-engine.js');
const { PAGE_UPLOAD_PORTS } = require('../contract/page-upload-ports.js');
const { PAGE_COMMAND_PORTS } = require('../contract/page-command-ports.js');
const { prepareUpload, runUpload } = require('../features/pages/page-upload.js');
const memory = require('./helpers/page-upload-memory.js');

// The realm's ports carry JSON texts, so the source is handed as its text: the rule's sourceText takes text or bytes alike.
const asText = (port, name) => (port === 'files' && name === 'readBytes' ? () => memory.SOURCE : null);
const answering = (answers, over = {}) => (port, name, args) => {
  const own = (over[port] || {})[name] || asText(port, name) || answers[port][name];
  return own(...args);
};
// The ports' spec for the realm proof: every member the operation pins; the environment's answer promises; the lease runs its callback.
const specOf = (calls) => ({
  methods: calls,
  async: calls.environment.filter((m) => m !== 'underLease').map((m) => `environment.${m}`),
  callbacks: { 'environment.underLease': { arg: 1, sdk: [] } },
});

const uploadCase = (input, over) => ({
  op: 'page.upload',
  input: { env: memory.ENV, codeFile: memory.SOURCE_FILE, ...input },
  ...specOf(PAGE_UPLOAD_PORTS.operation),
  answer: answering(memory.UPLOAD_ANSWERS, over),
});
const COMMAND_CALLS = {
  environment: [...new Set(Object.values(PAGE_COMMAND_PORTS).flatMap((p) => p.environment || [])), 'underLease'],
  files: [...new Set(Object.values(PAGE_COMMAND_PORTS).flatMap((p) => p.files || []))],
};
const commandCase = (verb, args, over) => ({ op: 'page.command', input: { verb, args }, ...specOf(COMMAND_CALLS), answer: answering(memory.COMMAND_ANSWERS, over) });
const names = (calls) => calls.map(([port, name]) => `${port}.${name}`);

// A Node global reached anywhere on the path — the operation, the rule it runs, the checks before the deploy — must fail the realm proof.
const MUTANTS = [
  ['operations/page-upload.js', 'async run({ input, ports, failure, CODES }) {', () => uploadCase({})],
  ['features/pages/page-upload.js', 'async function runUpload(prepared, ports) {', () => uploadCase({})],
  ['features/pages/page-upload-checks.js', 'function finishUpload(flags, { files, turnId }, kind) {', () => uploadCase({})],
  ['operations/page-command.js', 'async run({ input, ports, failure, CODES }) {', () => commandCase('list', {})],
  ['features/pages/page-commands.js', 'function commandArgsProblems(verb, args) {', () => commandCase('list', {})],
  ['features/pages/page-commands.js', 'function runPageCommand(verb, args, ports) {', () => commandCase('list', {})],
];

test('the realm proof catches page.upload and page.command when the operation, its rule or its checks reach a Node global (process.env)', async () => {
  for (const [file, at, input] of MUTANTS) {
    const text = fs.readFileSync(path.join(__dirname, '..', ...file.split('/')), 'utf8');
    const mutant = text.replace(at, `${at} void process.env.PATH;`);
    assert.notEqual(mutant, text, `the mutant was planted in ${file}`);
    const planted = registeredEngine({ plant: { [file]: mutant } });
    await assert.rejects(sameInRealmAsOnNode({ ...input(), planted }), (e) => /global 'process'/.test(e.message), `a Node global in ${file} (${at}) fails the proof`);
  }
});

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
  assert.match(answer.error.details.outcome.error, /publishing it failed \(the publish timed out\)/);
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
