'use strict';
// The fixture's operations: `outer` runs `inner` (another operation) inside its own work; `makeReader` returns a reader of its own code,
// and `check` reads through whichever reader it is given.
const util = require('./util.js');
const makers = require('./makers.js');
const factory = require('./factory.js');
const { createAdapter } = require('./adapter.js');

async function outer(label) {
  util.used(1, 2);
  await inner();
  return label;
}

async function inner() {
  await null;
  return util.innerOnly();
}

function makeReader() {
  return { get: () => util.madeOnly() };
}

async function check(read) {
  return read.get();
}

// The same read through the reader's families (an SDK's members by the family the SDK places each in, under a registered symbol).
async function checkPlaced(read) {
  return read[Symbol.for('power-platform-skills.model-apps.sdk-families')].records.get();
}

// One operation per port-maker control (run.js names it `ctl.<name>`): each makes a port the way its control says and uses it.
async function control(name) {
  switch (name) {
    case 'clean': return makers.cleanPort().read();
    case 'inMaker': return [makers.busyPort(), makers.chattyPort()];
    case 'lazyRequire': return makers.lazyPort();
    case 'frozenMethod': return makers.frozenPort().read();
    case 'openMethod': { const port = makers.openPort(); return [port.read(), port.inherited(), port.nested.read()]; }
    case 'callerSupplied': return makers.takesPort({ get now() { return util.inCallerGetter(); }, onMake: () => util.inCallerCallback() });
    case 'composition': return require('./composition.js').port.read();
    case 'unlisted': return require('./unlisted.js').newPort();
    case 'factory': return factory.makeClient().get();
    case 'queuedCtor': return new Promise((done) => { makers.readsPort({ get fs() { queueMicrotask(() => { createAdapter(); done(); }); return undefined; } }); });
    case 'afterReturnCtor': makers.readsPort({}); return new Promise((done) => { queueMicrotask(() => { createAdapter(); done(); }); });
    case 'syncCallerCtor': return makers.readsPort({ get fs() { createAdapter(); return undefined; } });
    case 'deferredCtor': makers.deferPort(); return new Promise((done) => setImmediate(done));
    case 'inFactory': return factory.makeVia({ get request() { makers.cleanPort(); return () => null; } });
    default: throw new Error(`no control ${name}`);
  }
}

module.exports = { outer, inner, makeReader, check, checkPlaced, control };
