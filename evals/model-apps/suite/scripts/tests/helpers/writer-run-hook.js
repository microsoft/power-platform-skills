'use strict';
// TEST-ONLY INJECTION. A look at one attempt's shared run state (engine/build/writer/run.js runSdkBuildPhases), taken where its notes are
// set up (run-notes.js setupNotes): from then on the attempt's own `markIncomplete`, its debt ledger (`run.owed`) and its attempt state
// are on it. A test uses this to put on an attempt what a real build reaches only by combining faults the fakes cannot combine in one
// run - a prior incomplete entry, an untried name column length, a command-state observer - through the attempt's own members, never
// by building the halt itself. The product's interfaces are unchanged: the writer requires setupNotes once, destructured, when it loads,
// so the stand-in is installed on the module before the writer is first loaded, and this refuses to be loaded later than that.
const RUN = require.resolve('../../../../../../plugins/model-apps/engine/build/writer/run.js');
if (require.cache[RUN]) throw new Error('helpers/writer-run-hook.js must be loaded before the build writer is');
const notes = require('../../../../../../plugins/model-apps/engine/build/writer/run-notes.js');

const original = notes.setupNotes;
let hook = null;
notes.setupNotes = function setupNotes(run) {
  const out = original(run);
  if (hook) hook(run);
  return out;
};

// `fn(run)` is called for every attempt's run state until the returned function is called (or the test ends, when `t` is given).
function onWriterRun(fn, t) {
  hook = fn;
  const off = () => { if (hook === fn) hook = null; };
  if (t) t.after(off);
  return off;
}

module.exports = { onWriterRun };
