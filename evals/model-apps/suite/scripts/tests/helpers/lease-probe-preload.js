'use strict';
// Preloaded (`--require`) into a command that may take over a lease whose holder a test killed: writes down how the command judged the holder AT
// the decision, for the test to tell a refusal caused by a reused pid from one that is the product's fault. On Windows and macOS a freed pid can
// name another process for a moment (host/process-owner.js), so a probe the test makes before or after the command proves nothing about it.
//   LEASE_PROBE_LOCK  the lock file          LEASE_PROBE_OUT  the file each decision is appended to, a line each:
//   {"raw":"{\"v\":1,\"pid\":4242,...}","pid":4242,"code":"IN_USE","state":"alive"}
//     code   what the signal-zero probe of the pid answered: IN_USE (it succeeded), or the error's: EPERM, ESRCH
//     state  what the command decided from it (ownerState): alive, gone or unknown. Only `gone` lets the lease be taken over. The two can differ: on
//            Linux a pid that is in use is `gone` all the same when its process started at another time than the holder.
// A decision is the first judgement of the lock's owner after the lock is read (apply-snapshot-store.js acquireLease reads the lock, then asks); any
// other one - of a workspace's owner, say - is not. The probe is made once, and everything is answered to the product unchanged.
const fs = require('node:fs');
const path = require('node:path');
const { PLUGIN_ROOT } = require('./plugin-root.js');

const { LEASE_PROBE_LOCK: lock, LEASE_PROBE_OUT: out } = process.env;
const owner = require(path.resolve(PLUGIN_ROOT, 'scripts', 'host', 'process-owner.js'));
const { readFileSync } = fs;
const { ownerState } = owner;
let held = null;

fs.readFileSync = function read(target, ...rest) {
  const text = Reflect.apply(readFileSync, this, [target, ...rest]);
  if (target === lock) held = String(text);
  return text;
};
owner.ownerState = function judge(stamp, ...rest) {
  const raw = held;
  if (raw === null || JSON.stringify(stamp) !== JSON.stringify(JSON.parse(raw))) return Reflect.apply(ownerState, this, [stamp, ...rest]);
  held = null;
  const { kill } = process;
  let code = null;
  process.kill = function probe(pid, signal) {
    try {
      const answer = Reflect.apply(kill, this, [pid, signal]);
      if (pid === stamp.pid && signal === 0) code = 'IN_USE';
      return answer;
    } catch (error) {
      if (pid === stamp.pid && signal === 0) code = String(error && error.code);
      throw error;
    }
  };
  let judged;
  try { judged = Reflect.apply(ownerState, this, [stamp, ...rest]); } finally { process.kill = kill; }
  fs.appendFileSync(out, `${JSON.stringify({ raw, pid: stamp.pid, code, state: judged.state })}\n`);
  return judged;
};
