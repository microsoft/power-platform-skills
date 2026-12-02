'use strict';
// Preloaded (`--require`) into the child of helpers/memory-budget.js, before the command line's entry script loads. Three jobs:
//   1. every TLS connection goes to the parent's loopback fake service, whatever host the request named: tls.connect's
//      host and port are rewritten at the call (the agents read `tls.connect` at each call, so the shipped release and this
//      branch are redirected alike). The certificate's names include the service host, and NODE_EXTRA_CA_CERTS trusts it, so
//      the product's own TLS checks run unchanged. A plain (non-TLS) socket to anything but loopback is refused;
//   2. the heap is sampled every 12 ms and at exit, and the highest `heapUsed` seen is written to MEMORY_BUDGET_PEAK — a
//      fatal out-of-memory abort skips the exit sample, so the parent also reads `--trace-gc` lines;
//   3. nothing else: no product module is loaded or changed here, so what is measured is the command line as a maker runs it.
// Configuration, by environment variable: MEMORY_BUDGET_PORT (the fake's loopback port), MEMORY_BUDGET_PEAK (a file).
const fs = require('node:fs');
const net = require('node:net');
const tls = require('node:tls');

const port = Number(process.env.MEMORY_BUDGET_PORT);
const peakFile = process.env.MEMORY_BUDGET_PEAK;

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

let peak = 0;
const sample = () => {
  const used = process.memoryUsage().heapUsed;
  if (used > peak) peak = used;
};
setInterval(sample, 12).unref();
process.on('exit', () => {
  sample();
  if (peakFile) fs.writeFileSync(peakFile, String(peak));
});
