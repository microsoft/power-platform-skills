'use strict'; // @test area=features layer=recorded kind=golden
// What the command-state run decides and sends must not change by a byte. Its `apply` WRITES command rows (the hidden / disabled state of a
// button) in a maker's environment, so every request it hands its client is pinned — method, url, body and headers, in order — for a dry
// run's plan and for every step of an apply, and so is every decision: an approval missing or no longer matching the row, a row changed after
// it was read, a write refused, unanswered or answered without the flags, a row that drifts after its write or by the end, a publication not
// seen, a retry with the same observer. Every case of helpers/command-state-run-cases.js gives the answer recorded in
// fixtures/command-state-run.json, which was captured from scripts/lib/command-state-run.js over scripts/lib/command-state-transport.js
// before either moved (the helper's 'lib' mode: neither module was handed a port). The transport's library binding is gone; the run's
// stays, for the build's callers that hand it no url port.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runCommandStateRunCases, PARSED_TEXTS } = require('./helpers/command-state-run-cases.js');
const { createHostedRealm } = require('./helpers/hosted-realm.js');

const recorded = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'command-state-run.json'), 'utf8'));

test('the recording covers a plan, a complete apply, and every refusal and unknown outcome of a row write', () => {
  const codes = new Set(recorded.cases.flatMap((c) => c.steps.map((s) => s.error && s.error.code)).filter(Boolean));
  for (const code of Object.values(recorded.vocabulary.CODES).filter((c) => !/phase-unsupported|publish-required|keyed-unsupported|legacy-create-conflict/.test(c))) {
    assert.ok(codes.has(code), `a case stops with ${code}`);
  }
  const outcomes = new Set(recorded.cases.flatMap((c) => c.result.rows.map((r) => r.outcome)));
  for (const outcome of recorded.vocabulary.ROW_OUTCOMES) assert.ok(outcomes.has(outcome), `a row ends ${outcome}`);
  const patches = recorded.cases.flatMap((c) => c.steps.flatMap((s) => s.sent.filter((r) => Array.isArray(r))));
  assert.ok(patches.length > 20 && patches.every(([method, , , options]) => method === 'PATCH' && /^W\/"\d+"$/.test(options.headers['If-Match'])), 'every write is a conditional PATCH');
  assert.ok(recorded.cases.every((c) => c.unexpected.length === 0), 'the in-memory org answered every request');
  const idle = recorded.cases.find((c) => c.name === 'apply where every row is already as declared');
  assert.ok(idle && idle.steps.length === 4 && idle.steps.every((s) => !s.error && s.sent.every((r) => typeof r === 'string')), 'an apply with nothing to change completes and sends only reads');
  assert.ok(idle.result.rows.every((r) => r.outcome === 'unchanged'));
});

// The url port the engine is handed below answers from a table made here, with Node's parser, of every text the cases hand it: an
// in-memory url port, so the bare realm needs no parser of its own and the run's approval keys are decided by the facts alone.
const urlTableText = () => {
  const { nodeUrlFacts } = require('./helpers/node-url-facts.js');
  return JSON.stringify(Object.fromEntries(PARSED_TEXTS.map((text) => [text, nodeUrlFacts(text)])));
};
// An answer made with a url port also lists each text the port was asked that the table lacks: none may be, or a key was decided by a miss.
const withTable = (text) => {
  const { asked, ...answer } = JSON.parse(text);
  assert.deepEqual(asked, [], 'the url port was asked only texts the table holds');
  return answer;
};

test('engine/features/commands/command-state-run.js over a url port and the engine transport gives every case the recorded answer', async () => {
  const run = require('../features/commands/command-state-run.js');
  const transport = require('../features/commands/command-state-transport.js');
  assert.deepEqual(withTable(await runCommandStateRunCases(run, transport, 'engine', urlTableText())), recorded);
});

test('the library binds the engine run to Node\'s parser and re-exports every other value of it, in the same order', async () => {
  const engine = require('../features/commands/command-state-run.js');
  const lib = require('../../scripts/lib/command-state-run.js');
  assert.deepEqual(Object.keys(lib), Object.keys(engine));
  for (const name of Object.keys(engine).filter((n) => n !== 'createCommandStateRun')) assert.equal(lib[name], engine[name], name);
  assert.equal(lib.createCommandStateRun.length, 1, 'its callers keep the one-argument factory');
  assert.deepEqual(withTable(await runCommandStateRunCases(lib, require('../features/commands/command-state-transport.js'), 'lib-run', urlTableText())), recorded);
});

// Node learns a CommonJS module's named exports by reading its source, not by running it, so an ES-module importer of the old path
// (`import { createCommandStateRun } from '…/scripts/lib/command-state-run.js'`) finds only the names the binding writes out as plain
// identifiers. The list is what the same import found in the released module before it moved.
test('an ES-module importer of the library path finds every named export it found before the move', async () => {
  const { pathToFileURL } = require('node:url');
  const namespace = await import(pathToFileURL(path.join(__dirname, '..', '..', 'scripts', 'lib', 'command-state-run.js')).href);
  assert.deepEqual(Object.keys(namespace).filter((k) => k !== 'default' && k !== 'module.exports').sort(), [
    'CODES', 'DRIFT_BEFORE', 'KIND_WHOLE', 'READ_PHASES', 'REMEDY', 'ROW_MESSAGES', 'ROW_OUTCOMES', 'ROW_PHRASES', 'checkRowRecord', 'commandStateHalt',
    'commandStateMode', 'commandStateSpecHalt', 'createCommandStatePublicationObserver', 'createCommandStateRowStore', 'createCommandStateRun',
    'renderRowHistory', 'rowKind',
  ]);
  const lib = require('../../scripts/lib/command-state-run.js');
  for (const name of Object.keys(lib)) assert.equal(namespace[name], lib[name], name);
});

test('on the hosting worker\'s bare V8 the engine run gives every case the recorded answer and reaches for nothing', async () => {
  const hosted = createHostedRealm({
    entries: { run: 'features/commands/command-state-run.js', transport: 'features/commands/command-state-transport.js' },
    helpers: { cases: 'command-state-run-cases.js' },
  });
  assert.deepEqual(withTable(await hosted.helpers.cases.runCommandStateRunCases(hosted.engine.run, hosted.engine.transport, 'engine', urlTableText())), recorded);
  assert.deepEqual(hosted.trespass(), [], 'the run reads nothing the hosting worker lacks');
});

test('a host that hands the engine run no url port is refused by name, before the options are read or the transport is asked anything', () => {
  const { createCommandStateRun } = require('../features/commands/command-state-run.js');
  const asked = [];
  const transport = new Proxy({}, { get(_, name) { asked.push(`transport.${String(name)}`); return async () => ({}); } });
  const options = new Proxy({ transport, origin: 'https://contoso.crm.dynamics.com' }, { get(target, name) { asked.push(`options.${String(name)}`); return target[name]; } });
  for (const ports of [undefined, null, {}, { url: null }, { url: {} }, { url: { parse: 'x' } }, { get url() { throw new Error('no'); } }]) {
    assert.throws(() => createCommandStateRun(options, ports), { name: 'TypeError', code: 'PORT_MISSING', ports: ['url.parse'],
      message: 'createCommandStateRun: the host must supply url.parse' });
  }
  assert.deepEqual(asked, []);
});
