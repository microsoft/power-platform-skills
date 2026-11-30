'use strict';
// The one way a test answers the build command's engine route (the product's only build route for an apply). The engine host does not
// send through the HTTP client or the SDK the command's own requires make: its root's parts send on a socket of their own
// (host/build-write-parts.js), with the credentials they read from lib/dataverse-auth.js. A double at the SDK or client level is never
// reached there, so a test answers at the socket instead:
//   - `socket` is an in-memory https agent (helpers/in-memory-https.js) whose server hands every request, as the parts framed it, to the
//     test's `answer(req)` ({ url, method, headers, body } → { statusCode, headers?, body? }, the shape route-oracle-org.js makeOrg and
//     its strict org answer);
//   - `host()` makes the command's module map entry for the engine host: the production host loaded over that socket
//     (helpers/engine-host-fixture.js engineHostOver), so a command loaded with it reaches the engine host by the product's own selection;
//   - `install()` answers the credential reads the parts make (lib/dataverse-auth.js getAuthToken, and getPowerAppsTokenAsync when the
//     root asks with its abort signal) with a token named for the audience, and refuses every connection on Node's global agent, so a
//     send that ignored the socket fails without leaving the machine; `restore()` puts all three back. Each install is undone by its own
//     restore, in any order: an ended install passes every read on to what answered before it.
const https = require('node:https');
const http = require('node:http');
const realAuth = require('../../lib/dataverse-auth.js');
const { inMemoryHttps } = require('./in-memory-https.js');
const { engineHostOver } = require('./engine-host-fixture.js');

const realSdkBuild = require('../../lib/sdk-build.js');
const { entriesOver } = require('../../lib/sdk-build-entry.js');

const POWER_APPS = 'https://service.powerapps.com/';

// A test's build body is a `runSdkBuild` in the command's './lib/sdk-build.js'. The old host called that export; the engine route calls
// the body its entry closes over (createEngineEntry, lib/sdk-build-entry.js entriesOver), so on that route the same body is handed to
// the entry the way build-halt-settlement.test.js's engine arm hands it — unless the test made its own entry.
function engineBody(requires) {
  const sdk = requires['./lib/sdk-build.js'];
  if (!sdk || sdk.runSdkBuild === realSdkBuild.runSdkBuild || sdk.createEngineEntry !== realSdkBuild.createEngineEntry) return requires;
  return { ...requires, './lib/sdk-build.js': { ...sdk, createEngineEntry: entriesOver(sdk.runSdkBuild).createEngineEntry } };
}
const tokenFor = (audience) => `token-for-${String(audience).replace(/[^a-z0-9.]+/gi, '-')}`;

// Every global-agent guard an install made, with its liveness and the connection it replaced: a restore walks past the ended ones.
const GUARDS = new WeakMap();
function liveConnection(guard) {
  let next = GUARDS.get(guard).previous;
  while (GUARDS.has(next) && !GUARDS.get(next).own.live) next = GUARDS.get(next).previous;
  return next;
}

/**
 * @param {(req: { url: string, method: string, headers: object, body: string|undefined }, text: string|undefined) => (object|Promise<object>)} answer
 * @param {{ trace?: string[], makerSdk?: object }} [options] `trace`: handed to the engine host fixture, which notes `parts`, `root` and
 *   the bases in it; `makerSdk`: the lib/maker-sdk.js module the host's bases part makes its SDKs with (engine-host-fixture.js)
 */
function engineAnswer(answer, { trace, makerSdk } = {}) {
  const wire = [];
  const bridge = inMemoryHttps(async (req) => {
    const text = req.body === undefined ? undefined : req.body.toString('utf8');
    wire.push({ method: req.method, url: req.url, headers: req.headers, body: text });
    const res = await answer({ url: req.url, method: req.method, headers: req.headers, body: text }, text);
    // The socket's own non-answers (helpers/in-memory-https.js) pass as they are. A transport failure written the way the command's
    // transport answers one (lib/dataverse-auth.js makeRequest: an `error`, no status) is what Node reports on the socket for it:
    //   { error: 'Response aborted before it completed', code: 'ECONNRESET', incompleteResponse: true, statusCode: 201 }
    //     → the status line and a chunk that never ends (the body cut after the headers);
    //   { error: 'Request timed out' } → no answer, the client's idle timer firing;
    //   { error: 'socket hang up', code: 'ECONNRESET' } (any other) → the connection destroyed with no answer.
    if (res && (res.reset === true || res.idleTimeout === true || typeof res.raw === 'string')) return res;
    if (res && res.error !== undefined && res.incompleteResponse === true && res.statusCode) {
      return { raw: `HTTP/1.1 ${res.statusCode} ${http.STATUS_CODES[res.statusCode] || 'Status'}\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\n` };
    }
    if (res && res.error !== undefined && res.code === undefined && /timed out/i.test(String(res.error))) return { idleTimeout: true };
    if (res && res.statusCode === undefined && res.error !== undefined) return { reset: true };
    return { statusCode: res.statusCode, headers: res.headers || {}, body: Buffer.isBuffer(res.body) ? res.body : res.body === undefined ? '' : String(res.body) };
  });
  const socket = Object.freeze({ agents: Object.freeze({ https: bridge.agent }) });
  const tokens = [];
  const ambientSockets = { attempts: 0 };
  let installed = null;
  function install() {
    if (installed) return;
    const globalConnection = https.globalAgent.createConnection;
    const getAuthToken = realAuth.getAuthToken;
    const getPowerAppsTokenAsync = realAuth.getPowerAppsTokenAsync;
    const own = { live: true };
    // Like the token doubles below, the guard is put back only while it is still this install's, and an ended guard passes every
    // connection on: two answers live at once may be restored in either order, and the first restored must not drop the other's guard.
    const refuse = function refuseConnection(...args) {
      if (!own.live) return Reflect.apply(globalConnection, this, args);
      ambientSockets.attempts += 1;
      throw new Error('the engine route opened a connection on Node\'s global agent');
    };
    GUARDS.set(refuse, { own, previous: globalConnection });
    https.globalAgent.createConnection = refuse;
    const authToken = function authToken(audience, options) {
      if (!own.live) return Reflect.apply(getAuthToken, this, [audience, options]);
      tokens.push({ audience, fresh: Boolean(options && options.fresh) });
      return tokenFor(audience);
    };
    // The root's Power Apps reads pass its own abort signal (host/build-write-parts.js); a read with none is not the root's, and goes on
    // to whatever answered before, so this double never stands in for a read another caller makes.
    const powerAppsToken = function powerAppsToken(options, ...rest) {
      if (!own.live || !(options && options.signal)) return Reflect.apply(getPowerAppsTokenAsync, this, [options, ...rest]);
      tokens.push({ audience: POWER_APPS, fresh: Boolean(options.fresh) });
      return Promise.resolve(tokenFor(POWER_APPS));
    };
    realAuth.getAuthToken = authToken;
    realAuth.getPowerAppsTokenAsync = powerAppsToken;
    installed = { own, refuse, getAuthToken, getPowerAppsTokenAsync, authToken, powerAppsToken };
  }
  function restore() {
    if (!installed) return;
    const { own, refuse, getAuthToken, getPowerAppsTokenAsync, authToken, powerAppsToken } = installed;
    installed = null;
    own.live = false;
    // What this guard replaced may itself be a guard that has ended since (another answer restored first): skip past those, so the
    // last restore leaves the global agent exactly as it was before either install.
    if (https.globalAgent.createConnection === refuse) https.globalAgent.createConnection = liveConnection(refuse);
    // Put back only what is still this install's: another double (a test's t.mock.method) may have replaced it since, and whichever
    // is restored last must not reinstate one that has ended — so an ended double passes every read on instead.
    if (realAuth.getAuthToken === authToken) realAuth.getAuthToken = getAuthToken;
    if (realAuth.getPowerAppsTokenAsync === powerAppsToken) realAuth.getPowerAppsTokenAsync = getPowerAppsTokenAsync;
  }
  return {
    socket, wire, tokens, ambientSockets, connections: bridge.connections,
    // A fresh engine host over the socket, and the command's module map entry for it: one per command a test loads.
    host: () => {
      const fixture = engineHostOver(socket, { ...(trace ? { trace } : {}), ...(makerSdk ? { makerSdk } : {}) });
      return { fixture, modules: { './host/engine-build-host.js': fixture.exports } };
    },
    install, restore,
    close() { restore(); bridge.close(); },
  };
}

module.exports = { engineAnswer, engineBody, tokenFor, POWER_APPS };
