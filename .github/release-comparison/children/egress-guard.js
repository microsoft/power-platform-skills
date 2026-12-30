'use strict';
// Loaded (NODE_OPTIONS --require) into EVERY Node process below a check, the detached telemetry sender included, which the suite's own
// preload does not reach. A connection to anything but this machine is refused before a name is looked up, and written to REGRESS_EGRESS_LOG:
// a check that finds a line there is red. It also holds both plugins' telemetry opt-out on.
const fs = require('node:fs');
const net = require('node:net');
const dns = require('node:dns');

const log = process.env.REGRESS_EGRESS_LOG;
// The processes this one starts are guarded too, whoever loaded this file.
const SELF = __filename.replace(/\\/g, '/');
if (!String(process.env.NODE_OPTIONS || '').includes(SELF)) process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS || ''} --require "${SELF}"`.trim();
const append = fs.appendFileSync;

// The telemetry sender is started with a short environment of its own (lib/telemetry/lib/emit-spawn.js), which leaves NODE_OPTIONS out: this
// file would not be loaded there, and the sender's region lookup is a real request. So what a process started from here must have is put into
// the environment it is given, at the one call every asynchronous start goes through (`options.envPairs`: ["NAME=value", …]).
const { ChildProcess } = require('node:child_process');
const CARRIED = ['REGRESS_EGRESS_LOG', 'POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT', 'POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT'];
const start = ChildProcess.prototype.spawn;
ChildProcess.prototype.spawn = function guardedSpawn(options) {
  if (!options || !Array.isArray(options.envPairs)) return start.call(this, options);
  const nameOf = (pair) => String(pair).slice(0, String(pair).indexOf('=', 1));
  const same = (a, b) => (process.platform === 'win32' ? a.toUpperCase() === b.toUpperCase() : a === b);
  const envPairs = options.envPairs.slice();
  const give = (name, value) => {
    const at = envPairs.findIndex((pair) => same(nameOf(pair), name));
    if (at < 0) envPairs.push(`${name}=${value}`); else envPairs[at] = `${nameOf(envPairs[at])}=${value}`;
  };
  const had = envPairs.find((pair) => same(nameOf(pair), 'NODE_OPTIONS'));
  const flags = had ? had.slice(had.indexOf('=') + 1) : '';
  if (!flags.includes(SELF)) give('NODE_OPTIONS', `${flags} --require "${SELF}"`.trim());
  for (const name of CARRIED) if (process.env[name] !== undefined) give(name, process.env[name]);
  // For hook-child.js: the event a hook hands to the telemetry sender, which outlives the hook, is handed to that file instead. The sender itself has tests of its own.
  const sender = process.env.REGRESS_EVENTS && (options.args || []).some((arg) => /[\\/]emit-dispatcher\.js$/.test(arg));
  const copy = { args: [options.args[0], '-e', "const fs = require('node:fs'); fs.writeSync(3, fs.readFileSync(0))"], stdio: ['pipe', 'ignore', 'ignore', 3] };
  return start.call(this, { ...options, envPairs, ...(sender ? copy : {}) });
};
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '::ffff:127.0.0.1']);

process.env.POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT = '1';
process.env.POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT = '1';

function refuse(how, host) {
  if (log) append(log, `${JSON.stringify({ how, host: String(host), script: process.argv[1] || null })}\n`);
  const error = new Error(`egress-guard: ${how} ${host} is not allowed`);
  error.code = 'ECONNREFUSED';
  return error;
}

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guardedConnect(...args) {
  // Node hands its own normalised form ([options, callback]) as one array; a caller hands options, or (port, host).
  const list = Array.isArray(args[0]) ? args[0] : args;
  const [first] = list;
  const isOptions = first && typeof first === 'object';
  const isPipe = isOptions ? first.path !== undefined && first.path !== null : typeof first === 'string' && !/^\d+$/.test(first);
  const host = isOptions ? first.host : typeof list[1] === 'string' ? list[1] : undefined;
  if (!isPipe && host !== undefined && host !== null && !LOOPBACK.has(String(host).toLowerCase())) {
    const error = refuse('connect', host);
    process.nextTick(() => this.destroy(error));
    return this;
  }
  return connect.apply(this, args);
};

const lookup = dns.lookup;
dns.lookup = function guardedLookup(host, ...rest) {
  if (host && !LOOPBACK.has(String(host).toLowerCase()) && !net.isIP(String(host))) {
    const error = refuse('lookup', host);
    const callback = rest[rest.length - 1];
    if (typeof callback === 'function') { process.nextTick(callback, error); return {}; }
    throw error;
  }
  return lookup.call(this, host, ...rest);
};
