'use strict';
// A `node --require` preload that stops the process at one named moment of a data fix, the way a kill or an exhausted heap does: at once, with no clean-up and nothing more written. For the tests that
// look at what such a stop leaves behind and at what the next run makes of it.
//
//   STOP_AT=lease         right after the run's lease file (`data-fix.<16 hex>.lock`) is written
//   STOP_AT=result-part   right after the first piece of a result is written to its unfinished file (`*.partial`)
//   STOP_AT=result-publish    right before an unfinished result file is given its name (the link of `*.partial` to it)
//   STOP_AT=result-published  right after it was
//   STOP_HOW=kill         the process kills itself (SIGKILL)
//   STOP_HOW=memory       the process fills its heap until Node aborts it; run it with a small `--max-old-space-size`
//
// The moments are seen where the plugin itself reaches the file system — the functions of the `node:fs` module object, which the plugin's modules call by name — and nothing else is changed: every call is
// passed on as it was made, and its answer or its error handed back.
const fs = require('node:fs');

const at = process.env.STOP_AT;
const how = process.env.STOP_HOW || 'kill';

function stop() {
  if (how === 'memory') {
    const hold = [];
    for (;;) hold.push(new Array(100000).fill(`x${hold.length}`));
  }
  process.kill(process.pid, 'SIGKILL');
  // On Windows the kill is immediate; elsewhere the signal is delivered when this call returns to the event loop, which this never does.
  for (;;) { /* wait to be killed */ }
}

if (at === 'lease') {
  // The lease gets its name by a link from a staged file (or, where a file cannot be given a second name, by an exclusive write): the run is stopped right after either.
  const isLease = (target) => typeof target === 'string' && /[\\/]data-fix\.[0-9a-f]{16}\.lock$/.test(target);
  const linkSync = fs.linkSync;
  fs.linkSync = function stopAfterLeaseLink(from, to, ...rest) {
    const answer = linkSync.call(this, from, to, ...rest);
    if (isLease(to)) stop();
    return answer;
  };
  const writeFileSync = fs.writeFileSync;
  fs.writeFileSync = function stopAfterLease(target, ...rest) {
    const answer = writeFileSync.call(this, target, ...rest);
    if (isLease(target)) stop();
    return answer;
  };
}

if (at === 'result-part') {
  // Which descriptor is the unfinished result's: the one opened for a name that ends `.partial`.
  const unfinished = new Set();
  const openSync = fs.openSync;
  fs.openSync = function rememberUnfinished(target, ...rest) {
    const fd = openSync.call(this, target, ...rest);
    if (typeof target === 'string' && target.endsWith('.partial')) unfinished.add(fd);
    return fd;
  };
  const writeSync = fs.writeSync;
  fs.writeSync = function stopAfterPart(fd, ...rest) {
    const answer = writeSync.call(this, fd, ...rest);
    if (unfinished.has(fd)) stop();
    return answer;
  };
}

if (at === 'result-publish' || at === 'result-published') {
  const linkSync = fs.linkSync;
  fs.linkSync = function stopAtPublication(from, ...rest) {
    const unfinished = typeof from === 'string' && from.endsWith('.partial');
    if (unfinished && at === 'result-publish') stop();
    const answer = linkSync.call(this, from, ...rest);
    if (unfinished) stop();
    return answer;
  };
}