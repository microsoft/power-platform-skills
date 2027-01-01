'use strict';
// A `node --require` preload that makes the record of a placed page create (scripts/host/create-intent-store.js) fail at the moment it is
// made - after the run has read that there is none, before its first send - as PAGE_RECORD_FAULT says:
//   contended   another run makes its record (OTHER_RECORD) just before this run opens its own: the exclusive open finds it there
//   unavailable the record cannot be opened (EACCES), so no usable recovery record exists
//   unflushed   the record cannot be flushed (EIO) but can be removed, so no usable recovery record exists
//   stuck       this run's record cannot be flushed (EIO), and cannot be removed (EPERM): it stays
//   unreadable  the rerun cannot read an existing create record (EACCES)
//   marker      the rerun cannot rename its base marker into place (EPERM)
// Every other file call is the real one. The number of requests the run had handed over by then - the lines of `<log.json>.attempts`, which
// page-upload-rerun-child.js appends to before each request is answered - goes to `<log.json>.gate`: a run that stops at its record hands over
// no request after that.
const fs = require('node:fs');

const OTHER_RECORD = '{"another":"run"}\n';
const RECORD = /[\\/]model-apps[\\/]page-create[\\/][0-9a-f]{64}\.json$/;
const fault = process.env.PAGE_RECORD_FAULT;
// Read as the process starts: the child puts the command line it runs in the place of its own.
const LOG = process.argv[3];

if (fault) {
  const { openSync, fsyncSync, unlinkSync, readFileSync, renameSync, writeFileSync } = fs;
  const failed = (code) => Object.assign(new Error(`${code}: injected`), { code });
  if (fault === 'unavailable' || fault === 'unflushed') {
    const write = process.stderr.write;
    process.stderr.write = function delayedWarning(chunk, ...args) {
      if (!String(chunk).startsWith('WARNING: the recovery record could not be saved ')) return write.call(this, chunk, ...args);
      const callback = typeof args.at(-1) === 'function' ? args.pop() : undefined;
      // A pipe can accept the write without delivering it. Require the sender to await completion, even on Windows.
      setImmediate(() => write.call(this, chunk, ...args, (error) => {
        if (!error) writeFileSync(`${LOG}.warning-flushed`, String(chunk));
        callback?.(error);
      }));
      return false;
    };
  }
  if (fault === 'unreadable') fs.readFileSync = function read(file, ...args) {
    if (RECORD.test(String(file))) throw failed('EACCES');
    return readFileSync.call(this, file, ...args);
  };
  if (fault === 'marker') fs.renameSync = function rename(from, to) {
    if (String(to).endsWith('.page.tsx.genpage-base.json')) throw failed('EPERM');
    return renameSync.call(this, from, to);
  };
  let fd = null;
  let reached = false;
  const gate = () => {
    reached = true;
    const attempts = `${LOG}.attempts`;
    const handed = fs.existsSync(attempts) ? readFileSync(attempts, 'utf8').split('\n').filter(Boolean).length : 0;
    writeFileSync(`${LOG}.gate`, String(handed));
  };
  fs.openSync = function open(file, flags, ...rest) {
    if (reached || flags !== 'wx' || !RECORD.test(String(file))) return openSync.call(this, file, flags, ...rest);
    gate();
    if (fault === 'contended') writeFileSync(file, OTHER_RECORD, { flag: 'wx', mode: 0o600 });
    if (fault === 'unavailable') throw failed('EACCES');
    const opened = openSync.call(this, file, flags, ...rest);
    if (fault === 'stuck' || fault === 'unflushed') fd = opened;
    return opened;
  };
  fs.fsyncSync = function fsync(target) {
    if (fd !== null && target === fd) throw failed('EIO');
    return fsyncSync.call(this, target);
  };
  fs.unlinkSync = function unlink(file) {
    if (fault !== 'stuck' || fd === null || !RECORD.test(String(file))) return unlinkSync.call(this, file);
    // The run has closed its descriptor by now; its number may be another file's next.
    fd = null;
    throw failed('EPERM');
  };
}

module.exports = { OTHER_RECORD };
