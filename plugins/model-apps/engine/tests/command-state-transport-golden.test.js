'use strict'; // @test area=features layer=recorded kind=golden
// What the command-state transport accepts and refuses must not change by a byte: which API roots it is made over (and the words of each
// refusal), which reads, continuations and row writes it sends or refuses and what it sends, and which sends the raw client makes exactly
// once — and so must the vocabulary it speaks (bars, row versions, reasons and their codes, row ids, its error). Every case of
// helpers/command-state-transport-cases.js gives the answer recorded in fixtures/command-state-transport.json, which was captured from
// scripts/lib/command-state-transport.js and scripts/lib/command-state-contract.js before anything moved.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runCommandStateTransportCases, runCommandStateVocabularyCases } = require('./helpers/command-state-transport-cases.js');
const { createHostedRealm } = require('./helpers/hosted-realm.js');

const recorded = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'command-state-transport.json'), 'utf8'));

test('the recording covers accepted and refused roots, reads, continuations and writes', () => {
  const kinds = (list) => new Set(list.map((answer) => ('error' in answer ? 'refused' : 'accepted')));
  for (const part of ['roots', 'reads', 'links', 'writes']) assert.deepEqual([...kinds(recorded.transport[part])].sort(), ['accepted', 'refused'], part);
  assert.ok(recorded.transport.sent.some(([method]) => method === 'PATCH'), 'a row write was sent');
  assert.ok(recorded.vocabulary.codes.length > 150, 'every reason alone and every pair');
});

test('scripts/lib/command-state-transport.js gives every case the recorded answer', async () => {
  assert.deepEqual(JSON.parse(await runCommandStateTransportCases(require('../../scripts/lib/command-state-transport.js'))), recorded.transport);
});

test('scripts/lib/command-state-contract.js says the recorded vocabulary', () => {
  assert.deepEqual(JSON.parse(runCommandStateVocabularyCases(require('../../scripts/lib/command-state-contract.js'))), recorded.vocabulary);
});

test('engine/contract/command-state-contract.js says the recorded vocabulary, and the library re-exports its very values', () => {
  const engine = require('../contract/command-state-contract.js');
  assert.deepEqual(JSON.parse(runCommandStateVocabularyCases(engine)), recorded.vocabulary);
  const lib = require('../../scripts/lib/command-state-contract.js');
  for (const name of ['BAR_BY_LOCATION', 'UNSUPPORTED_BAR', 'ROW_VERSION', 'REASONS', 'CODE_BY_REASON', 'codeForReasons', 'guidOf', 'CommandStateError']) {
    assert.equal(lib[name], engine[name], `scripts/lib re-exports the engine's ${name}`);
  }
});

test('on the hosting worker\'s bare V8 the engine contract says the recorded vocabulary and reaches for nothing', () => {
  const hosted = createHostedRealm({ entries: { contract: 'contract/command-state-contract.js' }, helpers: { cases: 'command-state-transport-cases.js' } });
  assert.deepEqual(JSON.parse(hosted.helpers.cases.runCommandStateVocabularyCases(hosted.engine.contract)), recorded.vocabulary);
  assert.deepEqual(hosted.trespass(), [], 'the vocabulary reads nothing the hosting worker lacks');
});