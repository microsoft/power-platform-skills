'use strict';
// Run as a script by op-closure.test.js: installs op-closure.js's recorder over this folder (its own `root`) and prints one line of
// JSON — what it collected, and the identity checks a test that compares functions would make under it.
const path = require('node:path');
const { createRecorder } = require('../../helpers/op-closure.js');

const OPS = path.join(__dirname, 'lib', 'ops.js');
const KEY = Symbol.for('model-apps.op-closure-fixture');
// The port makers of lib/makers.js, each with the adapter constructor(s) it is listed as wrapping.
const PORT_MAKERS = {
  'lib/makers.js': {
    cleanPort: ['lib/adapter.js#createAdapter'],
    busyPort: [],
    chattyPort: ['lib/adapter.js#createChattyAdapter'],
    lazyPort: [],
    frozenPort: [],
    openPort: [],
    takesPort: [],
    readsPort: ['lib/adapter.js#createAdapter'],
    deferPort: ['lib/adapter.js#createAdapter'],
  },
};
const FACTORIES = { 'lib/factory.js': ['makeClient', 'makeVia'] };
// `--makers-as-factories` lists the same makers as host factories instead: the rule that treats a made port as handed and its
// making as injected work. op-closure.test.js runs it to show which controls that rule would hide.
const asFactories = process.argv.includes('--makers-as-factories');
// The statements the recorder adds to ops.js reach it through this global, as installOps() sets the operations' own.
const hook = globalThis[KEY] = createRecorder({
  key: KEY,
  root: __dirname,
  noteEntries: true,
  factories: asFactories ? { ...FACTORIES, ...Object.fromEntries(Object.entries(PORT_MAKERS).map(([file, makers]) => [file, Object.keys(makers)])) } : FACTORIES,
  portMakers: asFactories ? {} : PORT_MAKERS,
  entries: [
    { file: OPS, name: 'outer', op: () => 'op.outer' },
    { file: OPS, name: 'inner', op: () => 'op.inner' },
    { file: OPS, name: 'makeReader', op: () => 'op.make', madeHere: true },
    { file: OPS, name: 'check', op: () => 'op.check', hand: ([read], h) => [h.object(read, 'reader')] },
    { file: OPS, name: 'checkPlaced', op: () => 'op.placed', hand: ([read], h) => [h.object(read, 'reader')] },
    { file: OPS, name: 'control', op: ([name]) => `ctl.${name}` },
  ],
});
const CONTROLS = ['clean', 'inMaker', 'lazyRequire', 'frozenMethod', 'openMethod', 'callerSupplied', 'composition', 'unlisted', 'factory',
  'queuedCtor', 'afterReturnCtor', 'syncCallerCtor', 'deferredCtor', 'inFactory'];

const ops = require('./lib/ops.js');
const util = require('./lib/util.js');
const again = require('./lib/reexport.js');

(async () => {
  await ops.outer('done');
  await ops.check(ops.makeReader());
  // A module's own function handed as a reader's member is handed too: its calls are the caller's, not the operation's.
  await ops.check({ get: util.externalOnly });
  // A handed reader read through its families is handed the same way, under the member's own name.
  const placed = { get: util.externalOnly };
  Object.defineProperty(placed, Symbol.for('power-platform-skills.model-apps.sdk-families'), { value: { records: { get: util.externalOnly } }, configurable: true });
  await ops.checkPlaced(placed);
  for (const name of CONTROLS) await ops.control(name);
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
