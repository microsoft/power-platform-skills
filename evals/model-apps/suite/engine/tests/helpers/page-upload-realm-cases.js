'use strict';
// What the bare-V8 realm proofs of page.upload and page.command (page-upload-bare-v8*.test.js) share: the cases over the in-memory
// ports (helpers/page-upload-memory.js), and the planted Node globals the proof must catch. The planted proofs are dealt over files
// by operation (MUTANT_GROUPS): each plant bundles a copy of the engine, and all six in one file took most of its time, about a
// minute projected on a slow Windows runner.
const { PLUGIN_ROOT } = require('../../../scripts/tests/helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { sameInRealmAsOnNode } = require('./write-realm.js');
const { registeredEngine } = require('./registered-engine.js');
const { PAGE_UPLOAD_PORTS } = require('../../../../../../plugins/model-apps/engine/contract/page-upload-ports.js');
const { PAGE_COMMAND_PORTS } = require('../../../../../../plugins/model-apps/engine/contract/page-command-ports.js');
const memory = require('./page-upload-memory.js');

const TESTS = path.resolve(__dirname, '..');
const ENGINE = path.resolve(PLUGIN_ROOT, 'engine');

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
// [engine file, the text the plant follows, the case that runs through it], by operation; each group in a file of its own,
// page-upload-bare-v8-mutants-<group>.test.js.
const MUTANT_GROUPS = Object.freeze({
  upload: Object.freeze([
    ['operations/page-upload.js', 'async run({ input, ports, failure, CODES }) {', () => uploadCase({})],
    ['features/pages/page-upload.js', 'async function runUpload(prepared, ports) {', () => uploadCase({})],
    ['features/pages/page-upload-checks.js', 'function finishUpload(flags, { files, turnId }, kind) {', () => uploadCase({})],
  ]),
  command: Object.freeze([
    ['operations/page-command.js', 'async run({ input, ports, failure, CODES, warn }) {', () => commandCase('list', {})],
    ['features/pages/page-commands.js', 'function commandArgsProblems(verb, args) {', () => commandCase('list', {})],
    ['features/pages/page-commands.js', 'function runPageCommand(verb, args, ports) {', () => commandCase('list', {})],
  ]),
});

// Each plant of `group`, in a copy of the engine, makes the realm proof fail on the Node global it reaches.
async function mutantProof(group) {
  if (!Object.hasOwn(MUTANT_GROUPS, group)) throw new Error(`page-upload-realm-cases: no mutant group ${JSON.stringify(group)}`);
  for (const [file, at, input] of MUTANT_GROUPS[group]) {
    const text = fs.readFileSync(path.join(ENGINE, ...file.split('/')), 'utf8');
    const mutant = text.replace(at, `${at} void process.env.PATH;`);
    assert.notEqual(mutant, text, `the mutant was planted in ${file}`);
    const planted = registeredEngine({ plant: { [file]: mutant } });
    // Reached inside the operation, the realm's refusal is the failure's text; reached outside it (a check at admission), the public
    // entry hands back no thrown text, and the proof says what the realm recorded (helpers/write-realm.js).
    await assert.rejects(sameInRealmAsOnNode({ ...input(), planted }), (e) => /global 'process'|the realm recorded: read process at engine\//.test(e.message), `a Node global in ${file} (${at}) fails the proof`);
  }
}

// Every mutant group runs in its own file, and every such file runs a group: a group whose file is gone, or a file left over after a
// group was renamed, fails, so no plant silently stops running.
const MUTANT_FILE = /^page-upload-bare-v8-mutants-([\w-]+)\.test\.js$/;
function mutantSplitGuard() {
  test('the planted Node globals of page.upload and page.command are each run by one mutants file', () => {
    const files = fs.readdirSync(TESTS).filter((name) => MUTANT_FILE.test(name));
    assert.deepEqual(files.map((name) => MUTANT_FILE.exec(name)[1]).sort(), Object.keys(MUTANT_GROUPS).sort());
    for (const name of files) {
      const group = MUTANT_FILE.exec(name)[1];
      // Each group plants at least its own operation (operations/page-<group>.js) and the rule behind it.
      const planted = MUTANT_GROUPS[group].map(([file]) => file);
      assert.ok(planted.includes(`operations/page-${group}.js`), `${group}: the operation is planted`);
      assert.ok(planted.some((file) => file.startsWith('features/pages/')), `${group}: the rule is planted`);
      assert.match(fs.readFileSync(path.join(TESTS, name), 'utf8'), new RegExp(`mutantProof\\('${group}'\\)`), `${name} runs its group`);
    }
  });
}

module.exports = { uploadCase, commandCase, names, MUTANT_GROUPS, mutantProof, mutantSplitGuard };
