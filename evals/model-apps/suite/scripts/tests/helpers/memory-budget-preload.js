'use strict';
// Preloaded (`--require`) into the child of helpers/memory-budget.js, before the command line's entry script loads. Three jobs:
//   1. every TLS connection goes to the parent's loopback fake service, whatever host the request named: tls.connect's
//      host and port are rewritten at the call (the agents read `tls.connect` at each call, so the shipped release and this
//      branch are redirected alike). The certificate's names include the service host, and NODE_EXTRA_CA_CERTS trusts it, so
//      the product's own TLS checks run unchanged. A plain (non-TLS) socket to anything but loopback is refused;
//   2. the heap is sampled every 12 ms and at exit, and the highest `heapUsed` seen is written to MEMORY_BUDGET_PEAK — a
//      fatal out-of-memory abort skips the exit sample, so the parent also reads `--trace-gc` lines;
//   3. every process the child starts is handed one more inherited descriptor: the write end of a pipe the parent opened as the
//      child's fd 3 (MEMORY_BUDGET_HOLD). The parent's `close` comes once every holder of that pipe has exited, so it waits for the
//      child AND the processes it started — the detached telemetry sender (lib/telemetry/lib/emit-spawn.js) writes its event under
//      the run's home after the command has exited, and a folder removed before it ends is refused (ENOTEMPTY) or made again;
//   4. nothing else: no product module is loaded or changed here, so what is measured is the command line as a maker runs it.
// Configuration, by environment variable: MEMORY_BUDGET_PORT (the fake's loopback port), MEMORY_BUDGET_PEAK (a file),
// MEMORY_BUDGET_PEAK_RSS (a file for the highest resident set seen; optional), MEMORY_BUDGET_HOLD (the descriptor every process
// the child starts inherits).
const fs = require('node:fs');
const net = require('node:net');
const tls = require('node:tls');
const { ChildProcess } = require('node:child_process');

const port = Number(process.env.MEMORY_BUDGET_PORT);
const peakFile = process.env.MEMORY_BUDGET_PEAK;
const hold = Number(process.env.MEMORY_BUDGET_HOLD);

if (Number.isInteger(hold) && hold > 2) {
  // spawn, execFile and fork all start a process through ChildProcess.prototype.spawn(options), with `stdio` as the caller gave it:
  // a string ('pipe', 'ignore', 'inherit') stands for all three, a shorter array's missing entries are 'pipe'. The held descriptor
  // is appended after whatever the caller asked for (fork's 'ipc' included), so the descriptors the started process uses are unchanged.
  const realSpawn = ChildProcess.prototype.spawn;
  ChildProcess.prototype.spawn = function spawn(options) {
    if (options && typeof options === 'object') {
      const given = options.stdio === undefined || options.stdio === null ? 'pipe' : options.stdio;
      const stdio = typeof given === 'string' ? [given, given, given] : [...given];
      while (stdio.length < 3) stdio.push(undefined);
      stdio.push(hold);
      return realSpawn.call(this, { ...options, stdio });
    }
    return realSpawn.call(this, options);
  };
}

const realTlsConnect = tls.connect;
tls.connect = function connect(...args) {
  // tls.connect(options[, callback]) or tls.connect(port[, host][, options][, callback]): only the options form is used by
  // Node's https agent, which is the path every request of both releases takes.
  const [first, ...rest] = args;
  if (first && typeof first === 'object') {
    const options = { ...first, host: '127.0.0.1', port, lookup: undefined, servername: first.servername || first.host };
    delete options.path;
    return realTlsConnect.call(this, options, ...rest);
  }
  throw new Error('memory-budget preload: an unexpected tls.connect form');
};
const realNetConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function connect(...args) {
  const [first] = args;
  const host = first && typeof first === 'object' ? first.host : typeof args[1] === 'string' ? args[1] : undefined;
  const isPipe = first && typeof first === 'object' && first.path !== undefined;
  if (!isPipe && host !== undefined && host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
    throw new Error(`memory-budget preload: a connection to ${host} is not allowed`);
  }
  return realNetConnect.apply(this, args);
};

// The resident set is sampled beside the heap (MEMORY_BUDGET_PEAK_RSS, when given): a run can hold memory outside the V8 heap
// (buffers, module code), which the heap figure alone does not show.
const rssFile = process.env.MEMORY_BUDGET_PEAK_RSS;
let peak = 0;
let peakRss = 0;
const sample = () => {
  const usage = process.memoryUsage();
  if (usage.heapUsed > peak) peak = usage.heapUsed;
  if (usage.rss > peakRss) peakRss = usage.rss;
};
setInterval(sample, 12).unref();
process.on('exit', () => {
  sample();
  if (peakFile) fs.writeFileSync(peakFile, String(peak));
  if (rssFile) fs.writeFileSync(rssFile, String(peakRss));
});
