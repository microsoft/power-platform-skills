'use strict';
// Drives a model-apps command line's real main() in this process (helpers/cli-harness.js loadCli) over a fake Dataverse, with
// only the edges a maker's machine supplies replaced: the socket (host/node-transport.js answers from `request`) and the az
// token and back-off of the HTTP client (host/sdk-http-client.js keeps its retries, change sets and scrubber). Everything between
// — the entry's argument handling, its fences and barriers, the SDK and the engine — is the production code, so a gate the
// entry wires is the gate this drive meets. No child process is started, so there is none to reap.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const { loadCli } = require('./cli-harness.js');
const { installDouble } = require('./scoped-double.js');

const SCRIPTS = path.join(PLUGIN_ROOT, 'scripts');
// The plugin this suite sits beside is today's layout, or — when the suite is copied into an older release's checkout for the publish
// route trace (helpers/publish-route-trace.js) — that release's, whose host modules are under scripts/lib/ and which has no engine
// host and no request port (helpers/plugin-layout.js). In today's layout every name below is the one it always was.
const LAYOUT = require('./plugin-layout.js').layoutOf(PLUGIN_ROOT);
const hostName = (file) => `./${LAYOUT.rel(`scripts/host/${file}`).slice('scripts/'.length)}`;
const realHttp = require(LAYOUT.file('scripts/host/sdk-http-client.js'));
// A token long enough for the client's scrubber, never sent anywhere: the transport is the fake.
const TOKEN = 'fake-token-0123456789abcdef';

/**
 * @param {string} script  the entry, relative to scripts/ (e.g. 'teardown-model-app.js')
 * @param {{ argv: string[], request: Function, requires?: object, env?: object, auth?: object, deps?: object, enter?: Function }} opts  `request({ url, method, headers, body })`
 *   is the fake's transport; `requires` adds stubs for edges a test must also replace (keyed as the entry requires them);
 *   `env` is added to the entry's process.env (the telemetry opt-outs are always set); `auth` replaces exports of the entry's own
 *   host/dataverse-auth.js (e.g. `preflightAuth`, the identity check against a real tenant), keeping the emitter it prints through;
 *   `deps` is handed to main() as its one argument (none is handed when it is absent, as the command line's guard calls it);
 *   `enter(exports)`, when given, is called INSTEAD of main(): a test-only entry the script exports (teardown-model-app.js
 *   runOnEngine), run in the same sandbox and with the same failure handler; `until`, when given, is a promise the run is raced
 *   against: when it settles first the run is left as it is, still pending, and `pending: true` is returned with what it printed so far.
 * @returns {Promise<{ exitCode: number|null, thrown: Error|null, payload: object|null, stdout: string, stderr: string, processStderr: string, pending?: boolean }>}
 *   `exitCode` is what process.exit was called with, or null when main() returned without calling it (exit code 0);
 *   `thrown` is the error main() rejected with (which the entry's own failure handler then printed); `payload` is the JSON
 *   document the entry printed (host/dataverse-auth.js emits it); `stderr` is the entry's progress log followed by what
 *   host/dataverse-auth.js wrote to stderr; `processStderr` is what the other modules wrote to this process's stderr meanwhile.
 */
async function runEntry(script, { argv, request, requires = {}, env = {}, auth: authOverrides = {}, deps, enter, until }) {
  const auth = loadCli(LAYOUT.file('scripts/host/dataverse-auth.js'));
  // The build runs on the host its invocation chooses, and the hosts' own sends reach `request` too (engineRouteOver), unless the
  // caller names a host module of its own. A release has no engine host: every send it makes is Node's https.request (releaseRouteOver).
  const ownHost = ['../engine/build/host-select.js', './host/engine-build-host.js', './host/build-plan-host.js'].some((name) => Object.hasOwn(requires, name));
  const route = !LAYOUT.modern ? releaseRouteOver(request) : script === 'build-model-app.js' && !ownHost ? engineRouteOver(request) : null;
  const cli = loadCli(path.join(SCRIPTS, script), {
    argv,
    env: { PATH: path.dirname(process.execPath), POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', ...env },
    requires: {
      [hostName('dataverse-auth.js')]: { ...auth.exports, ...authOverrides },
      ...(LAYOUT.modern ? { './host/node-transport.js': { nodeTransport: () => ({ request }), processSocket: unsuppliedSocket } } : {}),
      [hostName('sdk-http-client.js')]: { ...realHttp, createAzHttpClient: (environment, options = {}) => realHttp.createAzHttpClient(environment, { ...options, getToken: () => TOKEN, sleep: async () => {} }) },
      ...(route ? route.requires : {}),
      ...requires,
    },
  });
  const onReject = entryGuard(script, cli, auth);
  // Only the entry and host/dataverse-auth.js get a sandboxed process; every other module (host/entity-provision.js, say) writes to
  // this process's own stderr. Those writes are part of what the command line prints, so they are collected while main() and its
  // failure handler run (the node:test runner reports over its own channel, not this stream) and returned as `processStderr`.
  let processStderr = '';
  const realWrite = process.stderr.write;
  process.stderr.write = function collect(chunk, ...rest) {
    processStderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    const done = rest.find((arg) => typeof arg === 'function');
    if (done) done();
    return true;
  };
  let thrown = null;
  let pending = false;
  try {
    const running = enter !== undefined ? enter(cli.exports) : deps === undefined ? cli.main() : cli.main(deps);
    if (until === undefined) await running;
    else pending = (await Promise.race([Promise.resolve(running).then(() => false), Promise.resolve(until).then(() => true)])) === true;
  } catch (error) {
    // The sandboxed process.exit throws `{ exitCode }` (cli-harness.js); anything else is main() rejecting, which the command line
    // hands to its own failure handler, as `main().catch(...)` does under `require.main === module`.
    if (!isExit(error)) {
      thrown = error;
      try { await onReject(error); } catch (exit) { if (!isExit(exit)) throw exit; }
    }
  } finally {
    process.stderr.write = realWrite;
    // A run left pending (`until`) still sends on the route's socket, so the route outlives this call: the caller's `release` ends it.
    if (route && !pending) route.close();
  }
  const stdout = auth.stdoutText() + cli.stdoutText();
  let payload = null;
  try { payload = JSON.parse(auth.stdoutText()); } catch { payload = null; }
  // An entry exits either itself or through host/dataverse-auth.js (its error emitter calls process.exit), and each was loaded with
  // a sandboxed process of its own; `null` means neither exited, which is the command line's exit code 0.
  const exitCode = cli.exitCode !== null ? cli.exitCode : auth.exitCode;
  return { exitCode, thrown, payload, stdout, stderr: cli.stderrText() + auth.stderrText(), processStderr, ...(until === undefined ? {} : { pending }),
    // `engineHost`: whether the build reached the engine host's parts; null when the route is not this helper's (another entry, a
    // caller's own host module).
    engineHost: route ? route.reached() : null, ...(route && pending ? { release: () => route.close() } : {}) };
}

const isExit = (error) => Boolean(error) && typeof error.exitCode === 'number';

// The build's hosts send on a socket they take themselves (host/build-write-parts.js, host/build-plan-host.js: processSocket), not on
// the entry's transport replaced above, so a build run loads each host over an in-memory https agent
// (helpers/in-memory-https.js) answered by the same `request`: a ClientRequest, its framing and the adapter's evidence stay the
// product's own, and a lost answer (`{ error, code }`) is the connection dropped with none. The parts read their tokens from the
// real host/dataverse-auth.js, which answers TOKEN meanwhile; Node's global agent refuses every connection, so a send that ignored the
// socket fails here instead of leaving the machine. `close` puts both back.
function engineRouteOver(request) {
  const https = require('node:https');
  const realAuth = require(path.join(SCRIPTS, 'host', 'dataverse-auth.js'));
  const { inMemoryHttps } = require('./in-memory-https.js');
  const { engineHostOver } = require('./engine-host-fixture.js');
  const bridge = inMemoryHttps(async (req) => {
    const res = await request({ url: req.url, method: req.method, headers: req.headers, body: req.body });
    if (res && res.error) return { reset: true };
    const body = res.body === undefined || res.body === null ? '' : Buffer.isBuffer(res.body) || typeof res.body === 'string' ? res.body : JSON.stringify(res.body);
    return { statusCode: res.statusCode, headers: res.headers || {}, body };
  });
  const socket = Object.freeze({ agents: Object.freeze({ https: bridge.agent }) });
  const engine = engineHostOver(socket);
  const realTransport = require(path.join(SCRIPTS, 'host', 'node-transport.js'));
  const plan = loadCli(path.join(SCRIPTS, 'host', 'build-plan-host.js'), { requires: { './node-transport.js': { ...realTransport, processSocket: () => socket } } });
  // Two routes may be open at once (a run left pending with `until` beside another, or beside an engine answer) and closed in either
  // order, so each double is put back only while it is still this route's, and an ended one passes every call on (helpers/scoped-double.js).
  const doubles = [
    installDouble(https.globalAgent, 'createConnection', () => () => { throw new Error('reach-cli: the build opened a connection on Node\'s global agent'); }),
    installDouble(realAuth, 'getAuthToken', () => () => TOKEN),
    installDouble(realAuth, 'getPowerAppsTokenAsync', () => async () => TOKEN),
  ];
  let open = true;
  return {
    requires: { './host/engine-build-host.js': engine.exports, './host/build-plan-host.js': plan.exports },
    reached: () => engine.log.parts.length > 0,
    close() {
      if (!open) return;
      open = false;
      for (const double of doubles) double.release();
      bridge.close();
    },
  };
}

// An older release's route (helpers/plugin-layout.js): its one sender, scripts/lib/dataverse-auth.js makeRequest, calls Node's
// `https.request({ method, headers, hostname, port, path, timeout }, cb)` itself when it sends, so that call is answered by `request`
// (helpers/release-node-request.js) while the route is open, and Node's global agent refuses every connection as above. Its tokens are
// TOKEN: the HTTP client's through the entry's stub, every other through the exports doubled here and the fake Azure CLI the set-up
// child puts on its PATH (route-oracle-recorder.js seedInputs). A release has no engine host, so `reached` says null: not the question.
function releaseRouteOver(request) {
  const https = require('node:https');
  const realAuth = require(LAYOUT.file('scripts/host/dataverse-auth.js'));
  const { createReleaseRequest } = require('./release-node-request.js');
  const refuse = () => { throw new Error('reach-cli: the release sent a request in a form its sender never uses'); };
  const serve = async (req) => {
    const res = await request(req);
    if (res && res.error) return res;
    const body = res.body === undefined || res.body === null ? '' : Buffer.isBuffer(res.body) || typeof res.body === 'string' ? res.body : JSON.stringify(res.body);
    return { statusCode: res.statusCode, headers: res.headers || {}, body };
  };
  const doubles = [
    installDouble(https, 'request', () => createReleaseRequest({ origin: null, serve, refuse })),
    installDouble(https.globalAgent, 'createConnection', () => () => { throw new Error('reach-cli: the build opened a connection on Node\'s global agent'); }),
    ...['getAuthToken', 'getAuthTokenAsync', 'getPowerAppsToken', 'getPowerAppsTokenAsync'].filter((name) => typeof realAuth[name] === 'function')
      .map((name) => installDouble(realAuth, name, () => (name.endsWith('Async') ? async () => TOKEN : () => TOKEN))),
  ];
  let open = true;
  return {
    requires: {},
    reached: () => null,
    close() {
      if (!open) return;
      open = false;
      for (const double of doubles) double.release();
    },
  };
}

// The process socket (host/node-transport.js processSocket: Node's global agent, the real network) is never this helper's to hand
// out. teardown-model-app.js main() takes one on every run and a preview ignores it, so a stand-in is made; an apply that reaches
// for its agent is refused there — before host/teardown-apply.js reads a token, so the real Azure CLI is not started either. A case
// that drives the teardown's apply passes its own socket (helpers/teardown-engine-route.js engineRoute) in `requires`.
function unsuppliedSocket() {
  return { get agents() { throw new Error('reach-cli: no process socket is supplied here; drive a teardown apply over helpers/teardown-engine-route.js'); } };
}

// The harness never runs the entry's `if (require.main === module) { main().catch(HANDLER); }` block, so the handler is emulated
// here — and only for a guard written exactly as one of the two forms the plugin's entries use today, e.g.
//   main().catch(reportMainFailure);                     build-model-app.js (prints the halt, exit 1)
//   main().catch((err) => emitResult(false, err));       teardown-model-app.js, verify-model-app.js
// so an entry whose guard changes fails here instead of being driven through a handler it no longer has.
const GUARDS = [
  { form: /if \(require\.main === module\) \{\s*main\(\)\.catch\(reportMainFailure\);\s*\}/, handler: (cli) => cli.exports.reportMainFailure },
  { form: /if \(require\.main === module\) \{\s*main\(\)\.catch\(\(err\) => emitResult\(false, err\)\);\s*\}/, handler: (cli, auth) => (err) => auth.exports.emitResult(false, err) },
];
function entryGuard(script, cli, auth) {
  const source = fs.readFileSync(path.join(SCRIPTS, script), 'utf8');
  const guard = GUARDS.find((g) => g.form.test(source));
  if (!guard) throw new Error(`${script}: its require.main guard is not one this helper knows how to emulate`);
  const handler = guard.handler(cli, auth);
  if (typeof handler !== 'function') throw new Error(`${script}: the failure handler its guard names is not exported`);
  return handler;
}

module.exports = { runEntry, engineRouteOver, TOKEN };
