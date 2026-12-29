'use strict';
// A `node --require` preload for END-TO-END runs of a command line whose every request the service refuses: 403, in the words of FAKE_REFUSAL - or, for a request whose
// "<METHOD> <decoded path>" one of FAKE_REFUSAL_ROUTES fits ([{ match, status?, body }]), the answer named there. Nothing leaves the machine and no sign-in is read.
// The modules are changed as the command loads them, not loaded here: a module loaded by a preload does not know the command as the process's main module, and
// the guard on stderr is put there by its name (host/output-redaction.js guardCommand).
const Module = require('node:module');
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
const changed = new WeakSet();
const load = Module._load;
Module._load = function loadWithoutSignIn(id, ...rest) {
  const loaded = load.call(this, id, ...rest);
  if (/dataverse-auth(?:\.js)?$/.test(String(id)) && loaded && typeof loaded.getAuthToken === 'function' && !changed.has(loaded)) {
    changed.add(loaded);
    Object.assign(loaded, { getAuthToken: () => TOKEN, getAuthTokenAsync: async () => TOKEN, preflightAuth: async () => ({ ok: true }) });
  }
  return loaded;
};
