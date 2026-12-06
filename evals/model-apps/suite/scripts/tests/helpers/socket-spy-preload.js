'use strict';
// A `node --require` preload that shows which socket an entry script's requests actually went out on. It replaces Node's own
// `https.request` — the one function both sockets call to send to a Dataverse environment — with a spy that:
//   - names the socket from the caller's stack: the Node http adapter (scripts/host/node/http.js) or the built-in socket
//     (scripts/host/dataverse-auth.js makeRequest); any other caller is 'other';
//   - sends the request on, over TLS, to a loopback HTTPS server (SOCKET_SPY_PORT) with the same method, path and headers, so
//     the script runs to its end against a fake environment with no network and no name lookup. The server presents the test's
//     own certificate (SOCKET_SPY_CA, a PEM file), trusted by these forwarded requests alone: verification stays on and nothing
//     global changes. It must be TLS, because the adapter judges dispatch by the socket's 'secureConnect' for an https URL.
// Both sockets reach Node through `require('node:https').request` at call time (node/http.js reads the module's property per
// request; makeRequest requires the module inside the call), so replacing the export here is what each of them calls.
// When SOCKET_SPY_LOG names a file, the list of { socket, method, host, authority, path, via } is written there as the process exits:
// `host` is the host the request was addressed to (before it was forwarded), `authority` that host with its port when one was given,
// `via` the listed module of the stack that sent on
// the built-in socket (architecture-baselines/builtin-socket.json) when it is one of LISTED_CALLERS, else null.
const fs = require('node:fs');
const https = require('node:https');

const port = Number(process.env.SOCKET_SPY_PORT);
const ca = process.env.SOCKET_SPY_CA ? fs.readFileSync(process.env.SOCKET_SPY_CA) : undefined;
const forwardRequest = https.request;
const sent = [];

// Modules listed in builtin-socket.json that send on the built-in socket from inside an entry script's process.
const LISTED_CALLERS = ['/scripts/lib/telemetry/skill-completed.js', '/scripts/host/power-apps-service-client.js'];

function viaOf(stack) {
  const at = String(stack).replace(/\\/g, '/');
  return LISTED_CALLERS.find((file) => at.includes(file)) || null;
}

function socketOf(stack) {
  const lines = String(stack).split('\n').slice(2);
  for (const line of lines) {
    const at = line.replace(/\\/g, '/');
    if (at.includes('/scripts/host/node/http.js')) return 'adapter';
    if (at.includes('/scripts/host/dataverse-auth.js')) return 'builtin';
  }
  return 'other';
}

https.request = function spiedRequest(target, options, callback) {
  // The two call forms Node accepts: (url, options?, callback?) and (options, callback?).
  let opts = options;
  let cb = callback;
  if (typeof opts === 'function') { cb = opts; opts = {}; }
  const url = typeof target === 'string' || target instanceof URL ? new URL(String(target)) : null;
  const merged = url ? { ...(opts || {}) } : { ...target };
  const path = url ? url.pathname + url.search : merged.path || '/';
  const stack = new Error().stack;
  const host = url ? url.hostname : String(merged.hostname || merged.host || '').replace(/:\d+$/, '');
  const authority = url ? url.host : merged.hostname && merged.port ? `${merged.hostname}:${merged.port}` : String(merged.host || merged.hostname || '');
  sent.push({ socket: socketOf(stack), method: merged.method || 'GET', host, authority, path, via: viaOf(stack) });
  const forward = {
    host: '127.0.0.1', port, path, method: merged.method || 'GET', headers: merged.headers, ca, servername: 'localhost',
    ...(merged.timeout !== undefined ? { timeout: merged.timeout } : {}),
  };
  return forwardRequest(forward, cb);
};

if (process.env.SOCKET_SPY_LOG) {
  process.on('exit', () => { fs.writeFileSync(process.env.SOCKET_SPY_LOG, JSON.stringify(sent)); });
}
