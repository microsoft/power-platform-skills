'use strict'; // @test area=build layer=unit kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The GET-only recovery of interrupted configuration create units answers, refuses, reads and leaves the receipt as the released
// module did. The scenarios (helpers/configuration-create-recovery-vectors.js) were run on host/configuration-create-recovery.js as it
// was before its logic moved into the engine, and fixtures/configuration-create-recovery-goldens.json is what they answered: every
// decision, every read sent to the service and the receipt's bytes after each step. A receipt a released plugin wrote must be
// recovered identically. Here they run again over the library binding every importer requires, and over the engine half on in-memory
// ports (the engine receipt over helpers/memory-state-ports.js and helpers/memory-receipts.js): what it decides is recovery's logic,
// not Node's.
//
// `node scripts/tests/build/configuration-create-recovery-goldens.test.js --write` rewrites the fixture from the Node answers. It was run
// ONCE, before the change; running it again after a behaviour change would bless the change, which is the one thing this file exists
// to catch.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createRecoveryVectors } = require('../helpers/configuration-create-recovery-vectors.js');
const { nodeHost, withNodeEntropy, memoryWorld, readOnce, hostedAnswers } = require('../helpers/configuration-create-state-hosts.js');

const FIXTURE = path.join(SORTED_TESTS_DIR, 'fixtures', 'configuration-create-recovery-goldens.json');

const nodeAnswers = () => withNodeEntropy((entropy) => createRecoveryVectors({
  S: require('../../../../../../plugins/model-apps/scripts/host/configuration-create-state.js'),
  R: require('../../../../../../plugins/model-apps/scripts/host/configuration-create-recovery.js'),
  host: nodeHost(),
  entropy,
}));

function memoryAnswers(take = (ports) => ports) {
  const { createConfigurationCreateRecovery } = require('../../../../../../plugins/model-apps/engine/features/configuration/configuration-create-recovery.js');
  const { S, host, entropy, files, receipts } = memoryWorld();
  const R = createConfigurationCreateRecovery(take({ files, receipts, state: S }));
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
    const { createConfigurationCreateRecovery } = require('../../../../../../plugins/model-apps/engine/features/configuration/configuration-create-recovery.js');
    const { S, files } = memoryWorld();
    assert.throws(() => createConfigurationCreateRecovery({ files: {}, state: S }), (e) => e.code === 'PORT_MISSING' && /receipts\.invalidateSnapshot/.test(e.message) && /files\.resolve/.test(e.message));
    assert.throws(() => createConfigurationCreateRecovery({ files, receipts: { invalidateSnapshot() {} }, state: { ...S, resolveResolutionOffer: undefined } }), (e) => e.code === 'PORT_MISSING' && /state\.resolveResolutionOffer/.test(e.message));
    assert.throws(() => createConfigurationCreateRecovery(null), (e) => e.code === 'PORT_MISSING' && /files\.resolve/.test(e.message) && /state\.sameCreateStateContext/.test(e.message));
  });

  // The factory reads every port, and every method it calls, once, before it does anything: a host whose ports change after they
  // were handed in cannot make a later decision meet another.
  test('the engine half reads each port and each port method once, up front', async () => {
    const golden = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
    assert.deepStrictEqual(await memoryAnswers(readOnce), golden);
  });

  // The engine half bundled into the hosting worker's strict realm, over in-memory ports built there.
  test('hosted V8: the engine half decides, reads and leaves the same, and refuses a missing port bag', async () => {
    const golden = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
    const { answers, trespass, engine } = await hostedAnswers('recovery');
    assert.deepStrictEqual(answers, golden);
    assert.deepStrictEqual(trespass, [], 'what the realm recorded besides the globals it offers');
    assert.throws(() => engine.recovery.createConfigurationCreateRecovery(null), (e) => e.code === 'PORT_MISSING' && /receipts\.invalidateSnapshot/.test(e.message));
  });
}
