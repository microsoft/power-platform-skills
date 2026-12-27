'use strict';
// Preloaded (`--require`) into a command that may take over a lease whose holder a test killed: writes down what the liveness probe answered AT
// the decision, for the test to tell a refusal caused by a reused pid from one that is the product's fault. On Windows and macOS a freed pid can
// name another process for a moment (host/process-owner.js), so a probe the test makes before or after the command proves nothing about it.
//   LEASE_PROBE_LOCK  the lock file          LEASE_PROBE_OUT  the file each decision is appended to, a line each:
//   {"raw":"{\"v\":1,\"pid\":4242,...}","pid":4242,"code":"IN_USE"}     code: IN_USE (the probe succeeded), or the error's: EPERM, ESRCH
// A decision is the first signal-zero probe of the pid the lock names after the lock is read (apply-snapshot-store.js acquireLease reads the lock,
// then asks); any other probe - of a workspace's owner, say - is not one. The probe is made once and answered to the product unchanged.
const fs = require('node:fs');

const { LEASE_PROBE_LOCK: lock, LEASE_PROBE_OUT: out } = process.env;
const readFileSync = fs.readFileSync;
const kill = process.kill;
let held = null;

fs.readFileSync = function read(target, ...rest) {
  const text = Reflect.apply(readFileSync, this, [target, ...rest]);
  if (target === lock) held = String(text);
  return text;
};
process.kill = function probe(pid, signal) {
  const raw = held;
  let named = null;
  if (raw !== null && signal === 0) { try { named = JSON.parse(raw).pid; } catch { /* a lock that names nobody is not judged by a pid */ } }
  if (named === null || named !== pid) return Reflect.apply(kill, this, [pid, signal]);
  held = null;
  const say = (code) => fs.appendFileSync(out, `${JSON.stringify({ raw, pid, code })}\n`);
  try {
    const answer = Reflect.apply(kill, this, [pid, signal]);
    say('IN_USE');
    return answer;
  } catch (error) {
    say(String(error && error.code));
    throw error;
  }
};
