'use strict';
// A `node --require` preload for END-TO-END runs of list-connections.js, connector.js and solution-settings.js. It puts the fake Power Platform
// (helpers/fake-power-platform.js) where the network and the Azure CLI would be — in dataverse-auth.js, which every one of them reads its credentials
// and makes its requests through — so a real child process runs the real script, the real vendored bundle, the real az-token HttpClient, the real
// Power Apps service client and the real printer, with no Azure CLI and no network. Whatever is left to real code stays real: the host allowlist, the
// token checks on every request, the redirect and method rules.
//
// FAKE_PLATFORM names a JSON file, the configuration of createCloud() plus:
//   noPowerAppsToken, noDataverseToken   `az` cannot give that token
//   failures: [ { host, pathIncludes, method, status, body } | { host, pathIncludes, method, error } ]   requests the fake answers with that error — `error` is no
//                                       answer at all (a timeout, a dropped connection), as the transport reports it: { error: "<text>" }
//   hooks: [ { pathIncludes, method, writeFile, content } ]   when such a request arrives, write that file (a path relative to the run's folder, which is the
//                                       working directory) before the fake answers — what another program or a person does while a script waits for the service
//   instantWaits                         the wait solution-settings.js makes before it sends a refused import again returns at once, and each wait it asked for
//                                       (its length in milliseconds) is recorded in `state.waits`. That wait is `require('node:timers/promises').setTimeout`: nothing
//                                       else in these scripts uses it, so no other timer changes — the job log's 20-second race, the client's own backoff and every
//                                       timeout stay real. It is replaced here, before the script loads, because the script takes the function when it loads.
//   realDataverseRequest                 dataverse-auth.js's own `dataverseRequest` runs — its token handling, its retries, its handling of an answer — over the fake transport and the
//                                       Dataverse token, instead of the fake answering a script's connection-references read directly. What it asks is answered by the `failures`
//                                       rules (a status and a body) — the fake platform itself answers no connection-references collection.
//   realPrivateFolder                    the settings copy that solution-settings.js gives pac is made by host/private-folder.js as it is — on Windows through whoami, cacls and the Windows PowerShell helper, about a second a copy.
//                                       Without it the copy is made the plain way (helpers/plain-private-file.js), which is all a run that is not about the copy needs.
// FAKE_PLATFORM_LOG names a file the requests, the state and the Azure CLI token reads ({ dataverse, powerApps }: one per call of getAuthToken[Async] /
// getPowerAppsToken[Async], that is one per `az` process a real run would start) are written to when the process exits. The connection-references read a
// script makes through `dataverseRequest` is answered without a token read here, so these counts are the reads of the SDK path and its preflight alone.
//
// The scripts send their Dataverse requests through the Node socket an entry script composes (host/node-transport.js), so that is replaced too: it hands
// each request to `auth.makeRequest` when the request is made — the fake transport, or whatever a later preload wrapped it in (fake-stray-output-preload.js).
//
// This file must be loaded before the script: scripts destructure what they need from dataverse-auth.js and host/node-transport.js when they load, which is
// after a preload.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');

const auth = require(path.resolve(PLUGIN_ROOT, 'scripts', 'host', 'dataverse-auth.js'));
const { createCloud } = require('./fake-power-platform.js');

const config = JSON.parse(fs.readFileSync(process.env.FAKE_PLATFORM, 'utf8'));
const failures = config.failures || [];
const hooks = config.hooks || [];
const matches = (rule, entry) => (!rule.host || rule.host === entry.host)
  && (!rule.pathIncludes || entry.path.includes(rule.pathIncludes))
  && (!rule.method || rule.method === entry.method);
const cloud = createCloud({
  ...config,
  override: (entry) => {
    for (const hook of hooks.filter((h) => matches(h, entry))) fs.writeFileSync(hook.writeFile, hook.content);
    const hit = failures.find((f) => matches(f, entry));
    return hit ? (hit.error !== undefined ? { error: hit.error } : { statusCode: hit.status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(hit.body) }) : undefined;
  },
});

const tokenReads = { dataverse: 0, powerApps: 0 };
if (!config.realPrivateFolder) require('./plain-private-file.js').install();
if (config.instantWaits) {
  cloud.state.waits = [];
  require('node:timers/promises').setTimeout = async (ms) => { cloud.state.waits.push(ms); };
}
auth.makeRequest = cloud.request;
const nodeSocket = require(path.resolve(PLUGIN_ROOT, 'scripts', 'host', 'node-transport.js'));
nodeSocket.nodeTransport = () => ({ request: (opts) => auth.makeRequest(opts) });
// The engine's port for an operation the command line runs through the engine (teardown-model-app.js's plan: host/app-teardown-plan.js),
// over the same fake transport and signed with the fake's Azure CLI token, read as the older client read it: once, and again for a
// fresh one after a 401 (request-http.js) — the run's own token source would start the real `az` for that fresh token. Its reading
// stays the Node socket's: every case here is answered with a status, and a status is read alike by either reading.
const { requestHttp } = require(path.resolve(PLUGIN_ROOT, 'scripts', 'host', 'request-http.js'));
nodeSocket.nodeEngineHttp = () => requestHttp({ request: (opts) => auth.makeRequest(opts), getToken: (origin, options) => auth.getAuthToken(origin, options) });
// The process socket (host/node-transport.js processSocket), which the build's plan host (host/build-plan-host.js) and its write parts
// send over through the product's own evidenced port: an in-memory https agent whose server hands each request to the same fake transport,
// so a dry run reads the fake platform with the product's port, framing and evidence, never the network. A fake's `{ error }` (no answer at
// all) is the connection reset with no status line, as a dropped connection reaches that port.
nodeSocket.processSocket = (() => {
  let socket = null;
  const answer = async (req) => {
    const res = await auth.makeRequest({ url: req.url, method: req.method, headers: req.headers, ...(req.body === undefined ? {} : { body: req.body.toString('utf8') }) });
    return res && res.error !== undefined ? { reset: true } : res;
  };
  return () => {
    if (!socket) socket = require('./in-memory-https.js').inMemoryHttps(answer);
    return Object.freeze({ agents: Object.freeze({ https: socket.agent }) });
  };
})();
auth.getAuthToken = () => { tokenReads.dataverse += 1; return config.noDataverseToken ? null : cloud.tokens.dataverse; };
auth.getAuthTokenAsync = async () => auth.getAuthToken();
auth.getPowerAppsToken = () => { tokenReads.powerApps += 1; return config.noPowerAppsToken ? null : cloud.tokens.powerApps; };
auth.getPowerAppsTokenAsync = async () => auth.getPowerAppsToken();
const realDataverseRequest = auth.dataverseRequest;
auth.dataverseRequest = config.realDataverseRequest
  ? (envUrl, method, apiPath, body, opts = {}) => realDataverseRequest(envUrl, method, apiPath, body, { getToken: () => cloud.tokens.dataverse, ...opts, request: cloud.request })
  : async (envUrl, method, apiPath) => cloud.dataverseCollection(apiPath);

process.on('exit', () => {
  if (process.env.FAKE_PLATFORM_LOG) fs.writeFileSync(process.env.FAKE_PLATFORM_LOG, JSON.stringify({ requests: cloud.requests, state: cloud.state, tokenReads }));
});
