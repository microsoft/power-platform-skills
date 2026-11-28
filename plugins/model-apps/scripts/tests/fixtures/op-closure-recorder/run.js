'use strict';
// Run as a script by op-closure.test.js: installs op-closure.js's recorder over this folder (its own `root`) and prints one line of
// JSON — what it collected, and the identity checks a test that compares functions would make under it.
const path = require('node:path');
const { createRecorder } = require('../../helpers/op-closure.js');

const OPS = path.join(__dirname, 'lib', 'ops.js');
const KEY = Symbol.for('model-apps.op-closure-fixture');
// The statements the recorder adds to ops.js reach it through this global, as installOps() sets the operations' own.
const hook = globalThis[KEY] = createRecorder({
  key: KEY,
  root: __dirname,
  noteEntries: true,
  entries: [
    { file: OPS, name: 'outer', op: () => 'op.outer' },
    { file: OPS, name: 'inner', op: () => 'op.inner' },
    { file: OPS, name: 'makeReader', op: () => 'op.make', madeHere: true },
    { file: OPS, name: 'check', op: () => 'op.check', hand: ([read], h) => [h.object(read, 'reader')] },
  ],
});

const ops = require('./lib/ops.js');
const util = require('./lib/util.js');
const again = require('./lib/reexport.js');

(async () => {
  await ops.outer('done');
  await ops.check(ops.makeReader());
  // A module's own function handed as a reader's member is handed too: its calls are the caller's, not the operation's.
  await ops.check({ get: util.externalOnly });
  const box = new util.Box(1);
  const identity = {
    reexportedFunction: again.used === util.used,
    reexportedClass: again.Box === util.Box,
    instanceOfReexport: box instanceof again.Box,
    name: util.used.name,
    length: util.used.length,
    ownProperty: util.used.tag,
    entryName: ops.outer.name,
    entryLength: ops.outer.length,
  };
  process.stdout.write(`${JSON.stringify({ seen: hook.collected(), identity })}\n`);
})().catch((error) => {
  process.stderr.write(`${(error && error.stack) || error}\n`);
  process.exitCode = 1;
});
