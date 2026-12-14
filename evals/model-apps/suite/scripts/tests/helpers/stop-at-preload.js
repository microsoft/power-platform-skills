'use strict';
// A `node --require` preload that stops the process at one named moment of a data fix, the way a kill or an exhausted heap does: at once, with no clean-up and nothing more written. For the tests that
// look at what such a stop leaves behind and at what the next run makes of it.
//
//   STOP_AT=lease         right after the run's lease file (`data-fix.<16 hex>.lock`) is written
//   STOP_AT=result-part   right after the first piece of a result is written to its unfinished file (`*.partial`)
//   STOP_AT=result-publish    right before an unfinished result file is given its name (the link of `*.partial` to it)
//   STOP_AT=result-published  right after it was
//   STOP_AT=batch-log     right before the send's batch journal (`batches-NNN-<phase>.jsonl`) is created: after the send entry, before the first batch's intent
//   STOP_AT=intent-before   right before batch STOP_BATCH's intent record is written to the batch journal (its request is not built yet)
//   STOP_AT=intent-after    right after that record is on the disk (written and flushed), before its request is sent
//   STOP_AT=outcome-before  right before batch STOP_BATCH's outcome record is written: its request was sent and answered
//   STOP_AT=outcome-after   right after that record is on the disk
//   STOP_BATCH=<n>        the batch index (0 is the first) the four moments above are about; 0 when not given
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

const isBatchLog = (target) => typeof target === 'string' && /[\\/]batches-\d{3}-(?:apply|resume|revert)\.jsonl$/.test(target);

if (at === 'batch-log') {
  // The batch journal is created exclusively (`wx`) by host/private-folder.js: the run is stopped as it asks for it.
  const openSync = fs.openSync;
  fs.openSync = function stopAtBatchLog(target, ...rest) {
    if (isBatchLog(target)) stop();
    return openSync.call(this, target, ...rest);
  };
}

if (/^(?:intent|outcome)-(?:before|after)$/.test(at || '')) {
  // A record is appended to the batch journal as one line, e.g.
  //   {"event":"intent","index":1,"ids":["<row id>"],"bytes":812,"digest":"<64 hex>"}
  //   {"event":"outcome","index":1,"outcome":"done","rows":[{"id":"<row id>","status":"applied",...}]}
  // by one write to a descriptor opened on the journal, and then flushed (fsync). "before" stops ahead of the write; "after" once
  // the flush has returned. The header line (no "event") is written when the file is created and is never a moment of its own.
  const [event, side] = at.split('-');
  const index = Number(process.env.STOP_BATCH || 0);
  const journals = new Set();
  const written = new Map();
  const openSync = fs.openSync;
  fs.openSync = function rememberBatchLog(target, ...rest) {
    const fd = openSync.call(this, target, ...rest);
    if (isBatchLog(target)) journals.add(fd);
    return fd;
  };
  const closeSync = fs.closeSync;
  fs.closeSync = function forgetBatchLog(fd, ...rest) {
    journals.delete(fd);
    written.delete(fd);
    return closeSync.call(this, fd, ...rest);
  };
  const recordOf = (data) => {
    const m = /^\{"event":"(intent|outcome)","index":(\d+)/.exec(Buffer.isBuffer(data) || ArrayBuffer.isView(data) ? Buffer.from(data.buffer, data.byteOffset, Math.min(data.byteLength, 64)).toString('utf8') : String(data).slice(0, 64));
    return m ? { event: m[1], index: Number(m[2]) } : null;
  };
  const writeSync = fs.writeSync;
  fs.writeSync = function stopAroundRecord(fd, data, ...rest) {
    if (journals.has(fd)) {
      const record = recordOf(data);
      if (record && record.event === event && record.index === index) {
        if (side === 'before') stop();
        written.set(fd, record);
      }
    }
    return writeSync.call(this, fd, data, ...rest);
  };
  const fsyncSync = fs.fsyncSync;
  fs.fsyncSync = function stopAfterRecord(fd, ...rest) {
    const answer = fsyncSync.call(this, fd, ...rest);
    if (side === 'after' && written.has(fd)) stop();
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