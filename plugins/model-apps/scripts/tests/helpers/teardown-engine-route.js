'use strict';
// Drives a teardown's apply on the engine route — the command line's (teardown-model-app.js main, host/teardown-apply.js) — in this
// process, through helpers/reach-cli.js runEntry, with only what a maker's machine supplies replaced:
//   - the socket: the process socket main() hands the route (host/node-transport.js processSocket, Node's global agent) is an
//     in-memory https agent (helpers/in-memory-https.js) whose server hands each request to the fake service's
//     `request({ url, method, headers, body })`, the transport shape reach-cli's older route is given — so a ClientRequest, its
//     framing and the adapter's evidence are all the product's;
//   - the Azure CLI: a fake `az` (helpers/fake-pac.js) first on this process's PATH, answering `account get-access-token` with
//     reach-cli's TOKEN, so the token is read by lib/dataverse-auth.js getAuthToken exactly as on a maker's machine (its memo, its
//     `{ fresh: true }` re-read after a 401, the note that keeps it out of what is printed).
// The older route's two senders are denied by CALL, not by module: `nodeTransport` and `createAzHttpClient` as the entry requires
// them throw, and say so in `denied`, so an engine route that reached either fails the case that drove it. overSocket drives
// either route over the same socket, for the cases that compare the two wires byte for byte.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { inMemoryHttps } = require('./in-memory-https.js');
const { installFakePac } = require('./fake-pac.js');
const { TOKEN } = require('./reach-cli.js');

const realHttp = require('../../lib/sdk-http-client.js');
const realTransport = require('../../host/node-transport.js');

let az = null;
// Once per process: the fake az is put first on PATH (process.env, which lib/process-runner.js resolves `az` against), with the
// configuration its program reads. Removed with the process's other leftovers by the caller's `after`.
function installAz() {
  if (az) return az;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teardown-engine-az-'));
  const fake = installFakePac(dir, { name: 'az', responses: [{ match: ['account', 'get-access-token'], status: 0, stdout: `${TOKEN}\n` }] });
  const before = { PATH: process.env.PATH, FAKE_PAC_CONFIG: process.env.FAKE_PAC_CONFIG };
  process.env.PATH = `${dir}${path.delimiter}${process.env.PATH || ''}`;
  process.env.FAKE_PAC_CONFIG = fake.configPath;
  const restore = () => {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  az = { dir, calls: fake.calls, remove: () => { restore(); fs.rmSync(dir, { recursive: true, force: true }); } };
  return az;
}

/**
 * The engine route over the fake service, as runEntry's `requires` (its `enter` is main(), the command line's).
 * @param {(req: { url: string, method: string, headers: object, body?: string }) => Promise<object>} request the fake service
 * @param {{ cancel?: object, holdConnection?: Function }} [options] `cancel`: the invocation's cancel signal (host/teardown-apply.js
 *   overrides); `holdConnection`: helpers/in-memory-https.js's
 * @returns {{ enter: Function|undefined, requires: object, denied: string[], wire: object[], close: () => void, az: object }}
 *   `wire`: each request as the in-memory server read it, `{ method, url, rawHeaders, body }`
 */
function engineRoute(request, options = {}) {
  return overSocket('engine', request, options);
}

/**
 * Either route of the apply over the SAME in-memory socket: the older route's own Node transport (host/node-transport.js
 * nodeTransport, given the agent through its test-only overrides) or the engine route's adapter (main(), handed this socket in
 * place of the process socket). What
 * the server reads is then the product's bytes on both routes, so the two wires can be compared header by header. The route not
 * taken is denied by call: on the older route, `openTeardownApply`; on the engine route, the older route's two senders.
 * @param {'older'|'engine'} route
 */
function overSocket(route, request, options = {}) {
  const fakeAz = installAz();
  const denied = [];
  const wire = [];
  const bridge = inMemoryHttps(async (req) => {
    wire.push({ method: req.method, url: req.url, rawHeaders: req.rawHeaders, ...(req.body === undefined ? {} : { body: req.body.toString('utf8') }) });
    return request({ url: req.url, method: req.method, headers: req.headers, ...(req.body === undefined ? {} : { body: req.body.toString('utf8') }) });
  }, { holdConnection: options.holdConnection || null });
  const deny = (name) => () => {
    denied.push(name);
    throw new Error(`the ${route} route called ${name}, which is the other route's`);
  };
  const agents = { https: bridge.agent };
  // The engine route's socket in place of the process's (host/node-transport.js processSocket, Node's global agent): this socket's
  // agent, and the invocation's cancel signal when the case has one, as own properties of a frozen host, as processSocket makes it.
  const ownSocket = () => Object.freeze({ agents: Object.freeze({ https: bridge.agent }), ...(options.cancel ? { cancel: options.cancel } : {}) });
  const requires = route === 'engine'
    ? {
      './host/node-transport.js': { ...realTransport, nodeTransport: deny('nodeTransport'), processSocket: ownSocket },
      './lib/sdk-http-client.js': { ...realHttp, createAzHttpClient: deny('createAzHttpClient') },
    }
    : {
      './host/node-transport.js': { ...realTransport, nodeTransport: (env, overrides = {}) => realTransport.nodeTransport(env, { ...overrides, agents }) },
      // The client as the command line makes it — reach-cli's own stub answers a fixed token and skips every wait — so the older
      // route reads its token from the same fake Azure CLI and waits as the engine route does.
      './lib/sdk-http-client.js': realHttp,
      './host/teardown-apply.js': { openTeardownApply: deny('openTeardownApply') },
    };
  return {
    // The engine route is entered as the command line enters it, through main() (which hands it ownSocket above in place of the
    // process socket); the older route through its own test entry (runOlder).
    enter: route === 'engine' ? undefined : (exported) => exported.runOlder(),
    requires,
    // the socket itself, for a case that drives a route's client without the entry
    agents,
    denied,
    wire,
    close: bridge.close,
    az: fakeAz,
  };
}

module.exports = { engineRoute, overSocket, removeAz: () => { if (az) { az.remove(); az = null; } } };
