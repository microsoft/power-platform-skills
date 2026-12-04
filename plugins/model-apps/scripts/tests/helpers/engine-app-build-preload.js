'use strict';
// Preloaded into a run of the build command (scripts/build-model-app.js) to send its apply through the Node engine host's `app.build`
// (host/engine-node-host.js createNodeEngine with its default ports, host/build-apply-node.js) instead of the command's own call of the
// apply (engine/build/apply-run.js runApplyCommand). Everything before the apply — the flags, the spec, the checks, the options — is the
// command's own, so the request is what the command would hand the apply, and the printing and the exit after it are the command's.
//
// The lease is the operation's (`files.appLease`), as a host that calls app.build holds none: the command's own taking of it, the one
// call that names no `buildLease` (main), is let through without one. A call that names one (the build entry's buildModelApp, borrowing
// the operation's lease) is the real lease's. Only the entry's own requires are answered here; every other module is the real one.
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');

const fold = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const ENTRY = fold(path.join(__dirname, '..', '..', 'build-model-app.js'));
const HOST = path.join(__dirname, '..', '..', 'host', 'engine-node-host.js');

// The command's apply input, as the engine's request: the options are the command's, less the lease (the operation's own) and the two
// members only a dry run honours (app.build refuses them in any value; the command sets `livePlan` on every run).
// What went through the engine — each run's op and whether its envelope was ok — goes to a sidecar beside the recorder's events file,
// outside the run folder the recording lists (as helpers/apply-capture-probe.js leaves its table), so a pin can show the apply was
// the engine's and not the command's own.
const config = global.__modelAppsRouteOracleConfig || {};
const served = [];
process.on('exit', () => { if (config.events) fs.writeFileSync(path.join(path.dirname(config.events), 'engine-app-build.json'), JSON.stringify(served)); });

function runThroughEngine({ env, spec, languageCode, changedOnly, workspaceDir, acknowledgeQuarantined, opts }) {
  const { buildLease, livePlan, previewPush, ...options } = opts;
  const { createNodeEngine, rethrow } = require(HOST);
  const input = { spec, env, workspaceDir, languageCode, changedOnly, ...(acknowledgeQuarantined !== undefined ? { acknowledgeQuarantined } : {}), options };
  return createNodeEngine({ env: process.env, defaults: true }).run({ op: 'app.build', input }).then((envelope) => {
    served.push({ op: envelope.op, ok: envelope.ok, ...(envelope.ok ? {} : { code: envelope.error && envelope.error.code }) });
    return envelope.ok ? envelope.result : rethrow(envelope);
  });
}

const load = Module._load;
Module._load = function loadThroughEngine(request, parent, isMain) {
  const from = parent && parent.filename ? fold(parent.filename) : null;
  if (from === ENTRY && request === '../engine/build/apply-run.js') return { runApplyCommand: (input) => runThroughEngine(input) };
  if (from === ENTRY && request === './lib/app-operation-lease.js') {
    const real = Reflect.apply(load, this, [request, parent, isMain]);
    const withAppBuildLease = (lease, body) => (Object.prototype.hasOwnProperty.call(lease, 'buildLease') ? real.withAppBuildLease(lease, body) : body(undefined));
    return { ...real, withAppBuildLease };
  }
  return Reflect.apply(load, this, [request, parent, isMain]);
};
