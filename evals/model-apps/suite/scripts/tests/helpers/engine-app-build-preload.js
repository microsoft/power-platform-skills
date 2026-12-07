'use strict';
// Preloaded into a run of the build command (scripts/build-model-app.js) to send its apply through the Node engine host's `app.build`
// (host/engine-node-host.js createNodeEngine with its default ports, host/build-apply-node.js) instead of the command's own call of the
// apply (engine/build/apply-run.js runApplyCommand). Everything before the apply — the flags, the spec, the checks, the options — is the
// command's own, so the request is what the command would hand the apply, and the printing and the exit after it are the command's.
//
// The lease is the operation's (`files.appLease`), as a host that calls app.build holds none: the command's own taking of it, the one
// call that names no `buildLease` (main), is let through without one. A call that names one (the build entry's buildModelApp, borrowing
// the operation's lease) is the real lease's. Only the entry's own requires are answered here; every other module is the real one.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');

const fold = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const ENTRY = fold(path.join(PLUGIN_ROOT, 'scripts', 'build-model-app.js'));
const HOST = path.join(PLUGIN_ROOT, 'scripts', 'host', 'engine-node-host.js');

// The command's apply input, as the engine's request: the options are the command's, less the lease (the operation's own), the two
// members only a dry run honours (app.build refuses them in any value; the command sets `livePlan` on every run), and the environment,
// workspace and language the request names at its top level, which the operation hands the apply itself: were they repeated here, a
// run that lost them on the way would still pass.
// What went through the engine — each run's op and whether its envelope was ok — goes to a sidecar beside the recorder's events file,
// outside the run folder the recording lists (as helpers/apply-capture-probe.js leaves its table), so a pin can show the apply was
// the engine's and not the command's own.
const config = global.__modelAppsRouteOracleConfig || {};
const served = [];
process.on('exit', () => { if (config.events) fs.writeFileSync(path.join(path.dirname(config.events), 'engine-app-build.json'), JSON.stringify(served)); });

function runThroughEngine({ env, spec, languageCode, changedOnly, workspaceDir, acknowledgeQuarantined, opts }) {
  const { buildLease, livePlan, previewPush, env: _env, workspaceDir: _workspaceDir, languageCode: _languageCode, ...options } = opts;
  const { createNodeEngine, rethrow } = require(HOST);
  const input = { spec, env, workspaceDir, languageCode, changedOnly, ...(acknowledgeQuarantined !== undefined ? { acknowledgeQuarantined } : {}), options };
  return createNodeEngine({ env: process.env, defaults: true }).run({ op: 'app.build', input }).then((envelope) => {
    served.push({ op: envelope.op, ok: envelope.ok, ...(envelope.ok ? {} : { code: envelope.error && envelope.error.code }) });
    return envelope.ok ? envelope.result : rethrow(revived(envelope));
  });
}

// The apply's requests are signed with the run's tokens (the host's default Azure CLI source here), and a run that holds a token hands
// its failure back as the engine's scrubbed copy (engine/redaction.js: an Error becomes a plain object of its name, message and own
// fields), as every operation that signs does. The command's printer is handed an Error made of those fields again, so what it prints
// is what it prints for the error itself; nothing of the copy is changed.
function revived(envelope) {
  const cause = envelope.error && envelope.error.cause;
  if (cause === null || typeof cause !== 'object' || cause instanceof Error || typeof cause.message !== 'string') return envelope;
  const { name, message, ...fields } = cause;
  const error = Object.assign(new Error(message), fields);
  if (typeof name === 'string') Object.defineProperty(error, 'name', { value: name, writable: true, configurable: true, enumerable: false });
  return { ...envelope, error: { ...envelope.error, cause: error } };
}

const load = Module._load;
Module._load = function loadThroughEngine(request, parent, isMain) {
  const from = parent && parent.filename ? fold(parent.filename) : null;
  if (from === ENTRY && request === '../engine/build/apply-run.js') return { runApplyCommand: (input) => runThroughEngine(input) };
  if (from === ENTRY && request === './host/app-operation-lease.js') {
    const real = Reflect.apply(load, this, [request, parent, isMain]);
    const withAppBuildLease = (lease, body) => (Object.prototype.hasOwnProperty.call(lease, 'buildLease') ? real.withAppBuildLease(lease, body) : body(undefined));
    return { ...real, withAppBuildLease };
  }
  return Reflect.apply(load, this, [request, parent, isMain]);
};
