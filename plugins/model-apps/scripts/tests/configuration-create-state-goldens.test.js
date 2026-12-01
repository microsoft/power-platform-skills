'use strict'; // @test area=build layer=unit kind=golden
// The configuration create receipt answers, refuses and writes as the released module did. The scenarios
// (helpers/configuration-create-state-vectors.js) were run on lib/configuration-create-state.js as it was before its logic moved into
// the engine, and fixtures/configuration-create-state-goldens.json is what they answered, file bytes included: a receipt a released
// plugin wrote must be continued identically. Here they run again over the library binding every importer requires, and over the
// engine half on in-memory ports (helpers/memory-state-ports.js, helpers/memory-receipts.js): what it answers and writes is the
// receipt's logic, not Node's.
//
// `node scripts/tests/configuration-create-state-goldens.test.js --write` rewrites the fixture from the Node answers. It was run ONCE,
// before the change; running it again after a behaviour change would bless the change, which is the one thing this file exists to catch.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const V = require('./helpers/configuration-create-state-vectors.js');
const { nodeHost, withNodeEntropy, memoryWorld } = require('./helpers/configuration-create-state-hosts.js');

const FIXTURE = path.join(__dirname, 'fixtures', 'configuration-create-state-goldens.json');

const nodeAnswers = (S) => withNodeEntropy((entropy) => V.createStateVectors({ S, host: nodeHost(), entropy }));

// The same scenarios over the engine half, every port in memory.
function memoryAnswers() {
  const { S, host, entropy } = memoryWorld();
  return V.createStateVectors({ S, host, entropy });
}

if (process.argv.includes('--write')) {
  nodeAnswers(require('../lib/configuration-create-state.js')).then((answers) => fs.writeFileSync(FIXTURE, `${JSON.stringify(answers, null, 2)}\n`));
} else {
  test('the library binding answers and writes what the released receipt did', async () => {
    const golden = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
    assert.deepStrictEqual(await nodeAnswers(require('../lib/configuration-create-state.js')), golden);
  });

  test('the engine half answers and writes the same on in-memory ports', () => {
    const golden = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
    assert.deepStrictEqual(memoryAnswers(), golden);
  });
}