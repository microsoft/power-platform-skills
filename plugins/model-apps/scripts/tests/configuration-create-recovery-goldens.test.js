'use strict'; // @test area=build layer=unit kind=golden
// The GET-only recovery of interrupted configuration create units answers, refuses, reads and leaves the receipt as the released
// module did. The scenarios (helpers/configuration-create-recovery-vectors.js) were run on lib/configuration-create-recovery.js as it
// was before its logic moved into the engine, and fixtures/configuration-create-recovery-goldens.json is what they answered: every
// decision, every read sent to the service and the receipt's bytes after each step. A receipt a released plugin wrote must be
// recovered identically. Here they run again over the library binding every importer requires, and over the engine half on in-memory
// ports (the engine receipt over helpers/memory-state-ports.js and helpers/memory-receipts.js): what it decides is recovery's logic,
// not Node's.
//
// `node scripts/tests/configuration-create-recovery-goldens.test.js --write` rewrites the fixture from the Node answers. It was run
// ONCE, before the change; running it again after a behaviour change would bless the change, which is the one thing this file exists
// to catch.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createRecoveryVectors } = require('./helpers/configuration-create-recovery-vectors.js');
const { nodeHost, withNodeEntropy, memoryWorld } = require('./helpers/configuration-create-state-hosts.js');

const FIXTURE = path.join(__dirname, 'fixtures', 'configuration-create-recovery-goldens.json');

const nodeAnswers = () => withNodeEntropy((entropy) => createRecoveryVectors({
  S: require('../lib/configuration-create-state.js'),
  R: require('../lib/configuration-create-recovery.js'),
  host: nodeHost(),
  entropy,
}));

function memoryAnswers() {
  const { createConfigurationCreateRecovery } = require('../../engine/features/configuration/configuration-create-recovery.js');
  const { S, host, entropy, files, receipts } = memoryWorld();
  const R = createConfigurationCreateRecovery({ files, receipts, state: S });
  return createRecoveryVectors({ S, R, host, entropy });
}

if (process.argv.includes('--write')) {
  nodeAnswers().then((answers) => fs.writeFileSync(FIXTURE, `${JSON.stringify(answers, null, 2)}\n`));
} else {
  test('the library binding recovers, refuses and reads what the released recovery did', async () => {
    const golden = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
    assert.deepStrictEqual(await nodeAnswers(), golden);
  });

  test('the engine half decides, reads and leaves the same on in-memory ports', async () => {
    const golden = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
    assert.deepStrictEqual(await memoryAnswers(), golden);
  });

  test('the engine half refuses a missing port before any I/O', () => {
    const { createConfigurationCreateRecovery } = require('../../engine/features/configuration/configuration-create-recovery.js');
    const { S, files } = memoryWorld();
    assert.throws(() => createConfigurationCreateRecovery({ files: {}, state: S }), (e) => e.code === 'PORT_MISSING' && /receipts\.invalidateSnapshot/.test(e.message) && /files\.resolve/.test(e.message));
    assert.throws(() => createConfigurationCreateRecovery({ files, receipts: { invalidateSnapshot() {} }, state: { ...S, resolveResolutionOffer: undefined } }), (e) => e.code === 'PORT_MISSING' && /state\.resolveResolutionOffer/.test(e.message));
  });
}
