'use strict';
// Drives a teardown's apply on the engine route — the command line's (teardown-model-app.js main, host/teardown-apply.js) — in this
// process, through helpers/reach-cli.js runEntry, with only what a maker's machine supplies replaced:
//   - the socket: the process socket main() hands the route (host/node-transport.js processSocket, Node's global agent) is an
//     in-memory https agent (helpers/in-memory-https.js) whose server hands each request to the fake service's
//     `request({ url, method, headers, body })`, the transport shape reach-cli's own stub is given — so a ClientRequest, its
//     framing and the adapter's evidence are all the product's;
//   - the Azure CLI: a fake `az` (helpers/fake-pac.js) first on this process's PATH, answering `account get-access-token` with
//     reach-cli's TOKEN, so the token is read by host/dataverse-auth.js getAuthToken exactly as on a maker's machine (its memo, its
//     `{ fresh: true }` re-read after a 401, the note that keeps it out of what is printed).
// The entry's own Node transport (`nodeTransport`, beside the processSocket it does use) is denied by CALL, not by module: it
// throws, and says so in `denied`, so an apply that reached it fails the case that drove it.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { inMemoryHttps } = require('./in-memory-https.js');
const { installFakePac } = require('./fake-pac.js');
const { TOKEN } = require('./reach-cli.js');

const realTransport = require('../../../../../../plugins/model-apps/scripts/host/node-transport.js');

let az = null;
// Once per process: the fake az is put first on PATH (process.env, which host/process-runner.js resolves `az` against), with the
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
  const fakeAz = installAz();
  const denied = [];
  const wire = [];
  const bridge = inMemoryHttps(async (req) => {
    wire.push({ method: req.method, url: req.url, rawHeaders: req.rawHeaders, ...(req.body === undefined ? {} : { body: req.body.toString('utf8') }) });
    return request({ url: req.url, method: req.method, headers: req.headers, ...(req.body === undefined ? {} : { body: req.body.toString('utf8') }) });
  }, { holdConnection: options.holdConnection || null });
  const deny = (name) => () => {
    denied.push(name);
    throw new Error(`the engine route called ${name}, which it must not reach`);
  };
  const agents = { https: bridge.agent };
  // The engine route's socket in place of the process's (host/node-transport.js processSocket, Node's global agent): this socket's
  // agent, and the invocation's cancel signal when the case has one, as own properties of a frozen host, as processSocket makes it.
  const ownSocket = () => Object.freeze({ agents: Object.freeze({ https: bridge.agent }), ...(options.cancel ? { cancel: options.cancel } : {}) });
  const requires = { './host/node-transport.js': { ...realTransport, nodeTransport: deny('nodeTransport'), processSocket: ownSocket } };
  return {
    // Entered as the command line enters it, through main(), which hands it ownSocket above in place of the process socket.
    enter: undefined,
    requires,
    // the socket itself, for a case that drives the route's client without the entry
    agents,
    denied,
    wire,
    close: bridge.close,
    az: fakeAz,
  };
}

module.exports = { engineRoute, removeAz: () => { if (az) { az.remove(); az = null; } } };
