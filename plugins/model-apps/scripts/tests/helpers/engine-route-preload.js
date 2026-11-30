'use strict';
// `--require`d into a route-oracle run after the recorder (record-route-oracle.js --preload): a witness notes which build route the
// run's selection chose, whether it was handed a host, whether the root's own port carried its sends, and who loaded the engine host,
// its parts and the build root (helpers/engine-edges.js recordEdges: each through its one lazy edge, once).
//
// The route is the product's own selection, exactly as a maker's run has it: this preload never names a host or changes the
// selection's input. Nothing else of the run is touched: no answer, socket, module or option is replaced.
//
// THE SELECTION. host/build-host-select.js selectBuildHost is wrapped as the module loads, before build-model-app.js destructures it:
// the wrapper notes whether a host was named, then calls the real selection and
// notes what it chose (or the code it threw), handing back its answer unchanged.
//
// THE WITNESS. A module that loaded proves nothing about where an apply sent, so the witness counts sends instead: the root's
// write parts make the evidenced port of each invocation (host/build-write-parts.js, through host/node-transport.js
// `evidencedEngineHttp`), and so does the plan host for a plan or a preview (host/build-plan-host.js), and that port's own record
// lists every attempt made through it. The export is wrapped here, before the
// write parts load and destructure it, and hands back the port and its evidence unchanged, so the root's `covers` check and every
// send are the product's own. At exit the witness reads each port's attempts and writes
//   <work>/route-witness.json   { "selections": [{ "named": false, "route": "engine" }],
//                                 "ports": [{ "attempts": 3, "requests": ["GET /api/data/v9.0/…", …] }],
//                                 "edges": [{ "target": "host", "frames": [{ "fn": "engine", "file": "scripts/build-model-app.js" }, …] }, …],
//                                 "ambient": { "clients": 0, "builds": 0 } }
// beside the recorder's own files, outside the run folder, so it is never one of the run's files. Its write is still a mark in the
// stream (the recorder marks every write, on any path), so a test that compares such a run's lines takes that one line out first.
//
// THE CLOCK. The HTTP client's backoff waits elapse on a logical clock, and what each asked to wait is written to
// <work>/route-sleeps.json (helpers/route-parity-clock.js); installed first, before anything here loads the node clock. With the
// evidence sidecar on, every jitter draw and wait (the whole build's too) is written there as well, and the draws a today's run
// made (runEntry supply) are the ones this run draws, each at its own source.
const fs = require('node:fs');
const path = require('node:path');

const { WITNESS } = require('./route-witness.js');
const edges = require('./engine-edges.js').recordEdges();

const config = global.__modelAppsRouteOracleConfig;
if (!config || typeof config.events !== 'string') throw new Error('engine-route-preload: load it after the route oracle\'s recorder, in a run it started');

require('./route-parity-clock.js').installRouteClock({ Module: require('node:module'), pluginDir: config.pluginDir, workDir: path.dirname(config.events), logical: true, epoch: require('./route-oracle-recorder.js').FIXED.time, globals: globalThis, evidence: global.__modelAppsRouteOracleEvidence || null, supply: config.supply || null });

const selections = [];
const SELECTOR = path.join(__dirname, '..', '..', 'host', 'build-host-select.js');
const PLAN_HOST = path.join(__dirname, '..', '..', 'host', 'build-plan-host.js');
// TODAY'S CONSTRUCTION. A plan or a preview on the plan host makes no ambient build and no az client of today's: every read goes
// through the plan host's engine session. Both constructors are counted as their modules load (before build-model-app.js
// destructures them), each call handed to the real one with its arguments and its answer unchanged, so a run that constructs
// today's client again is seen even if it sends nothing through it.
const ambient = { clients: 0, builds: 0 };
const COUNTED = [
  { file: path.join(__dirname, '..', '..', 'lib', 'sdk-http-client.js'), name: 'createAzHttpClient', count: 'clients' },
  { file: path.join(__dirname, '..', '..', 'host', 'ambient-build-host.js'), name: 'makeAmbientBuild', count: 'builds' },
];
// The plan host's identity, read off the module cache only: the selection's own `plan` callback loads it, and this never calls it.
const planHostOf = () => { const m = require.cache[PLAN_HOST]; return m && m.exports ? m.exports.planBuildHost : undefined; };
const routeOf = (host, hosts) => (host === hosts.ambient ? 'ambient' : host !== undefined && host === planHostOf() ? 'plan' : 'engine');
// Windows paths compare without case (route-oracle-recorder.js runEntry folds them the same way).
const fold = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const Module = require('node:module');
const loadModule = Module._load;
let selectorWrapped = false;
const counted = new Set();
Module._load = function witnessedLoad(request, parent, isMain) {
  const exported = loadModule.apply(this, arguments);
  if (!exported || typeof exported !== 'object') return exported;
  const wanted = COUNTED.filter((c) => !counted.has(c.file) && typeof exported[c.name] === 'function');
  if ((selectorWrapped || typeof exported.selectBuildHost !== 'function') && !wanted.length) return exported;
  let resolved = null;
  try { resolved = Module._resolveFilename(request, parent, isMain); } catch { /* the load above already answered */ }
  if (!resolved) return exported;
  for (const c of wanted) {
    if (fold(resolved) !== fold(c.file)) continue;
    counted.add(c.file);
    const real = exported[c.name];
    exported[c.name] = function countedConstruction(...args) { ambient[c.count] += 1; return real.apply(this, args); };
    // The ambient host's frozen `{ make }` holds the real constructor, captured before this ran; the entry calls through it, so it is
    // replaced by one over the counted constructor (the same object everywhere: no module has destructured it yet).
    if (c.count === 'builds' && exported.ambientBuildHost) exported.ambientBuildHost = Object.freeze({ ...exported.ambientBuildHost, make: exported[c.name] });
  }
  if (selectorWrapped || typeof exported.selectBuildHost !== 'function' || fold(resolved) !== fold(SELECTOR)) return exported;
  selectorWrapped = true;
  const select = exported.selectBuildHost;
  exported.selectBuildHost = function witnessedSelect(input, hosts) {
    const noted = { named: Object.prototype.hasOwnProperty.call(input, 'host') };
    try {
      const host = select.call(this, input, hosts);
      selections.push({ ...noted, route: routeOf(host, hosts) });
      return host;
    } catch (error) {
      selections.push({ ...noted, route: { threw: (error && error.code) || null } });
      throw error;
    }
  };
  return exported;
};

const transport = require(path.join(__dirname, '..', '..', 'host', 'node-transport.js'));
const evidenced = transport.evidencedEngineHttp;
const made = [];
const evidenceOut = global.__modelAppsRouteOracleEvidence || null;
transport.evidencedEngineHttp = function witnessedEngineHttp(...args) {
  const result = evidenced.apply(this, args);
  const index = made.push(result.evidence);
  if (!evidenceOut) return result;
  const evidence = enteredEvidence(result.evidence, index);
  // The plan host's port (host/build-plan-host.js): no write root reads its attempts, so no reader is ever registered on its
  // evidence and its sends would have no entry to stand at. On a run the selection put on the plan host, the port made is that
  // session's, and the preload registers the entry reader itself, answering null — exactly what the port records with no reader —
  // so each read's entry is observed at the like boundary and nothing of the send, its record or the plan host changes.
  const last = selections[selections.length - 1];
  if (last && last.route === 'plan') evidence.offers(() => null);
  return { ...result, evidence };
};

// THE PORT ENTRY (evidence sidecar on only). Today's recorder records a send where the SDK enters its port, synchronously; the
// engine's recorded send is the bridge's, at the request's hand-over to its connected socket (route-parity-node-request.js), a
// later turn. To compare the two at a like boundary, the engine port's own synchronous entry is observed too: the root's reader of
// each attempt's logical send (`evidence.offers(take)`) is the first thing the port's send runs, once per physical attempt
// (node-transport.js evidencedEngineHttp), so it is wrapped — it calls the root's reader first and hands its answer back
// unchanged — and writes, synchronously through the sidecar's writer,
//   {"ev":"port-entry","port":1,"attempt":3,"o":17,"at":212}
// `attempt` is the port's own attempt number (its record's), `o` the recorder offer whose context the entry runs in, `at` the
// number of stream lines written by then (with `held` the lines a derived view's call holds, if one is). The registration keeps
// the product's contract: one reader, answered with the root's own reader, a second refused by the product's own `offers`.
// Nothing is scheduled, and the port, its `covers` and its record are the product's.
function enteredEvidence(evidence, port) {
  const position = global.__modelAppsRouteParityPosition;
  const offers = function offers(take) {
    if (typeof take !== 'function' || typeof position !== 'function') return evidence.offers(take);
    evidence.offers(function entered(call) {
      const attempt = evidence.attempts().length + 1;
      try {
        return take(call);
      } finally {
        const p = position();
        evidenceOut({ ev: 'port-entry', port, attempt, o: p.o, at: p.at, ...(p.held === null ? {} : { held: p.held }) });
      }
    });
    return take;
  };
  return Object.freeze({ ...evidence, offers });
}

// THE PORT SNAPSHOT (evidence sidecar on only). A run the recorder cuts with an unhandled SIGINT ends at once and never reaches the
// exit below, so its ports' record would be lost exactly where it matters most. The recorder therefore calls the cut hook
// synchronously before it delivers that SIGINT (route-oracle-recorder.js cancel), and the exit below calls it again: each writes
// every port's real record as it stands, through the recorder's own synchronous sidecar writer, e.g.
//   {"ev":"port-snapshot","at":"cut","pid":4242,"ports":[{"attempts":[{"attempt":1,"offer":1,"request":"POST /api/data/v9.0/x",
//     "accepted":true,"delivery":"unknown"}]}]}
// An attempt's `offer` (the root's opaque token, compared by reference) is written as a number local to this process, given in the
// order the snapshots first meet each token; null stays null. Nothing here handles the signal, delays the cut or reads an offer.
const offerIds = new Map();
const offerId = (offer) => {
  if (offer === null || offer === undefined) return null;
  if (!offerIds.has(offer)) offerIds.set(offer, offerIds.size + 1);
  return offerIds.get(offer);
};
const snapshot = (at) => evidenceOut && evidenceOut({
  ev: 'port-snapshot', at, pid: process.pid,
  ports: made.map((evidence) => ({ attempts: evidence.attempts().map((a) => ({ attempt: a.attempt, offer: offerId(a.offer), request: a.request, accepted: a.accepted, delivery: a.delivery })) })),
});
if (evidenceOut) global.__modelAppsRouteParityCut = () => snapshot('cut');

process.on('exit', () => {
  const ports = made.map((evidence) => {
    const attempts = evidence.attempts();
    return { attempts: attempts.length, requests: attempts.map((a) => a.request) };
  });
  snapshot('exit');
  fs.writeFileSync(path.join(path.dirname(config.events), WITNESS), JSON.stringify({ selections, ports, edges, ambient }));
});
