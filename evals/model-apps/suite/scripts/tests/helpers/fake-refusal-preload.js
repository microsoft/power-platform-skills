'use strict';
// A `node --require` preload for END-TO-END runs of a command line whose every request the service refuses: 403, in the words of FAKE_REFUSAL - or, for a request whose
// "<METHOD> <decoded path>" one of FAKE_REFUSAL_ROUTES fits ([{ match, status?, body }]), the answer named there. Nothing leaves the machine.
// NO SIGN-IN OF THIS MACHINE is read: `az` and `pac` are answered where every command starts them, the exports of host/process-runner.js - `az account get-access-token` with a
// token made here, and anything else as a program that is not installed. (Replacing getAuthToken in host/dataverse-auth.js alone is not enough: that module and
// host/node/engine-node-tokens.js call their own.) A start of either that goes around those exports ends the command with the status STARTED_A_CLI, which the tests refuse,
// so a test that needs a real sign-in fails on a signed-in machine as it does in CI. AZURE_CONFIG_DIR names no folder, so no profile of `az` is read either.
// The modules are changed as the command loads them, not loaded here: a module loaded by a preload does not know the command as the process's main module, and
// the guard on stderr is put there by its name (host/output-redaction.js guardCommand).
const Module = require('node:module');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

const said = process.env.FAKE_REFUSAL || 'refused';
const routes = JSON.parse(process.env.FAKE_REFUSAL_ROUTES || '[]').map((route) => ({ ...route, re: new RegExp(route.match) }));

function request(first, second, third) {
  const options = typeof first === 'string' || first instanceof URL ? { path: `${new URL(first).pathname}${new URL(first).search}`, ...(typeof second === 'object' ? second : {}) } : first;
  const callback = typeof second === 'function' ? second : third;
  const req = new EventEmitter();
  for (const name of ['setTimeout', 'setHeader', 'setNoDelay', 'destroy', 'abort']) req[name] = () => req;
  req.write = () => true;
  req.end = () => {
    setImmediate(() => {
      const asked = `${String(options.method || 'GET').toUpperCase()} ${decodeURIComponent(String(options.path || '/'))}`;
      const route = routes.find((candidate) => candidate.re.test(asked)) || { status: 403, body: { error: { code: '0x80040220', message: said } } };
      const res = new PassThrough();
      res.statusCode = route.status || 200;
      res.headers = { 'content-type': 'application/json; odata.metadata=minimal' };
      res.rawHeaders = Object.entries(res.headers).flat();
      res.complete = false;
      res.on('end', () => { res.complete = true; });
      if (callback) callback(res);
      req.emit('response', res);
      res.end(Buffer.from(JSON.stringify(route.body)));
    });
    return req;
  };
  // The port of host/node/http.js hands a request over once it has a socket that is connected.
  setImmediate(() => req.emit('socket', { destroyed: false, connecting: false }));
  return req;
}
for (const mod of [http, https]) mod.request = request;

const TOKEN = 'stand-in-token-0000000000';
const STARTED_A_CLI = 97;
process.env.AZURE_CONFIG_DIR = path.join(__dirname, 'no-such-azure-profile');

// Every program and argument of a start, a `.cmd` run through cmd.exe and the runner's own helper process (`node process-runner.js <flag> az ...`) included:
//   C:\...\wbin\az.cmd   "C:\...\az.cmd" account get-access-token   az
const isCli = (word) => /(?:^|[\\/"\s])(?:az|pac)(?:\.(?:cmd|exe|bat|dll))?(?=["\s]|$)/i.test(String(word));
for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) {
  const start = childProcess[name];
  childProcess[name] = function startNoCli(file, args, ...rest) {
    if ([file, ...(Array.isArray(args) ? args : [])].some(isCli)) {
      fs.writeSync(2, `fake-refusal-preload: the command started a real CLI: ${[file].concat(args).join(' ')}\n`);
      process.exit(STARTED_A_CLI);
    }
    return start.call(this, file, args, ...rest);
  };
}

// The answer of `az` or `pac` for a call of the runner: the token, or a throw as of a program that is not on PATH; undefined for any other program.
function answered(name, args) {
  if (name !== 'az' && name !== 'pac') return undefined;
  if (name === 'az' && args[0] === 'account' && args[1] === 'get-access-token') return TOKEN;
  throw Object.assign(new Error(`spawn ${name} ENOENT: not found on PATH`), { code: 'ENOENT' });
}
function result(name, args) {
  try {
    const stdout = answered(name, args);
    return stdout === undefined ? undefined : { status: 0, signal: null, stdout, stderr: '' };
  } catch (error) {
    return { status: null, signal: null, stdout: '', stderr: '', error };
  }
}
function withoutClis(runner) {
  const { runSync, execFileAsync, spawnResultSync, spawnResultTree } = runner;
  return {
    // (A replaced runSync also keeps host/node/engine-node-tokens.js from starting the token's read ahead: process-runner.js openTree.)
    runSync: (name, args, ...rest) => answered(name, args) ?? runSync(name, args, ...rest),
    spawnResultSync: (name, args, ...rest) => result(name, args) ?? spawnResultSync(name, args, ...rest),
    spawnResultTree: async (name, args, ...rest) => result(name, args) ?? spawnResultTree(name, args, ...rest),
    execFileAsync: (name, args, options, callback, ...rest) => {
      const settled = result(name, args);
      if (settled === undefined) return execFileAsync(name, args, options, callback, ...rest);
      setImmediate(() => callback(settled.error || null, settled.stdout, settled.stderr));
      return new EventEmitter();
    },
  };
}

const changed = new WeakSet();
const load = Module._load;
Module._load = function loadWithoutSignIn(id, ...rest) {
  const loaded = load.call(this, id, ...rest);
  const replaced = /process-runner(?:\.js)?$/.test(String(id)) ? withoutClis : /dataverse-auth(?:\.js)?$/.test(String(id)) ? () => ({ preflightAuth: async () => ({ ok: true }) }) : null;
  if (replaced !== null && loaded && !changed.has(loaded)) {
    changed.add(loaded);
    Object.assign(loaded, replaced(loaded));
  }
  return loaded;
};
