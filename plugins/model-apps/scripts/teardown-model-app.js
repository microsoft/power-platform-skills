#!/usr/bin/env node
// app-builder teardown: delete exactly the artifacts an App Spec declares, in dependency-safe order, via the SDK's delete methods - the
// first-class, classifier-safe counterpart to `build-model-app.js`. Auth is the caller's az token (same as the rest of the plugin).
// DRY-RUN BY DEFAULT - it lists what would be deleted and touches nothing; only `--apply` performs deletes. It removes ONLY artifacts
// whose identity is resolved from a name/logical/uniquename the given spec declares, so it can never wildcard-scan an org.
//
// Usage:
//   node scripts/teardown-model-app.js --env <orgUrl> --spec @<app-folder>/app-spec.json [--apply] [--clear-workspace] [--workspace <dir>] [--delete-unproved <ids>] [--approve <digest>]
//        (--workspace names the build's workspace: teardown fences its --changed-only snapshot there, and --clear-workspace removes it after a clean run)
//
// Order: app -> security roles -> dashboards -> command bars -> forms -> charts -> views
//   (then reset enriched default views) -> relationships -> AI row summaries -> tables
//   (reverse-topo) -> web resources (generated icon + page manifest + declared) ->
//   global choices -> solution. Forms/charts/views/relationships are deleted explicitly BEFORE
//   tables (a table delete does not reliably cascade cross-references). Command teardown removes
//   the whole command bar for an entity the spec authored commands on (the SDK models a command bar
//   per entity, not per button). The solution's PUBLISHER is never deleted (it may be shared); the
//   closing summary says so in one line.
const fs = require('node:fs');
const path = require('node:path');
const { lazyFunctions } = require('../engine/support/lazy-functions.js'); const { validateAppSpec, migrateAppSpec, usablePluginVersion, comparablePluginVersion } = lazyFunctions(() => require('./host/app-spec.js'));
const { runTeardown } = lazyFunctions(() => require('./host/sdk-teardown.js'));
const { checkWorkspaceClearable } = require('./host/workspace-paths.js');
const { processSocket } = require('./host/node-transport.js');
const { openStandaloneManagedFence, rereadManagedFence } = lazyFunctions(() => require('./host/managed-standalone-fence.js'));
const { parseArgs, validateFlags, readJsonArg, emitResult } = require('./host/dataverse-auth.js');
const snapStore = require('./host/apply-snapshot-store.js');
const { checkPageOwnershipClearable } = require('./host/page-ownership-records.js');
const { makeTempWorkspace, sdkWorkspace } = require('./host/temp-workspace.js');
const { makeWritesBlocking } = require('./host/output-redaction.js');
const { withAppBuildLease } = require('./host/app-operation-lease.js');
const { assertTeardownClear } = lazyFunctions(() => require('./host/configuration-create-guard.js'));
const { applyOnEngine } = require('./host/teardown-apply-end.js');
const { TEARDOWN_FLAGS, teardownArguments } = require('./host/teardown-arguments.js');
// The teardown itself is the engine's app.teardown (engine/operations/app-teardown.js), run over this machine's ports
// (host/teardown-app-run.js) made of this entry's own modules; its printed lines are engine/teardown/lines.js, whose step printer this
// entry still exports.
const { cliEmit, configurationRefusal } = require('../engine/teardown/lines.js');
const { teardownHostOver } = require('./host/teardown-app-run.js');
const { createNodeEngine, rethrow } = require('./host/engine-node-core.js');

// The highest folder on the way to `dir` that does not exist yet (`dir` itself when only it is missing), or null when `dir` exists: what
// the build lease's mkdir is about to create, so a clean teardown can remove it again (apply-snapshot-store.js removeCreatedDir).
function topmostMissingDir(dir) {
  let missing = null;
  for (let d = path.resolve(dir); !fs.existsSync(d); d = path.dirname(d)) {
    missing = d;
    if (path.dirname(d) === d) break;
  }
  return missing;
}

const TEARDOWN_HOST = teardownHostOver({
  topmostMissingDir, createNodeEngine, rethrow, snapStore, assertTeardownClear, withAppBuildLease, runTeardown,
  openStandaloneManagedFence, rereadManagedFence, validateAppSpec, usablePluginVersion, comparablePluginVersion,
});

// `ending` is the engine route's end under the lease (engine/teardown/apply-end.js leaseSettlement), null for the exported
// teardownModelApp (a caller handing its own SDK), so a caller's `deps` are read exactly as they always were.
function teardownModelApp(spec, opts, deps) {
  return runTeardownApp(spec, opts, deps, null);
}

function runTeardownApp(spec, opts, deps, ending) {
  return TEARDOWN_HOST.runTeardownOnEngine(spec, opts, deps, ending);
}

// The engine route's entry over a socket a test injects (tests/helpers/teardown-socket-child.js): no command
// line, flag or environment variable reaches it. `host` is the fake socket in place of the network (its own `agents` holding its own
// https.Agent, required; optionally its `lookup` and the invocation's `cancel`), each read once as an own property
// (host/injected-socket.js takeSocket); with no such host it refuses. The rest is main()'s (runEntry), which hands the process socket.
function runOnEngine(host) {
  return new Promise((resolve) => { resolve(require('./host/injected-socket.js').takeSocket(host)); }).then((taken) => runEntry(taken));
}

// The engine route's SDK in a throwaway folder: a failed construction (it builds the filesystem adapter) removes the folder quietly,
// so its own error is the one emitted; a made one's folder goes to `keep`, retired by the owner (host/teardown-apply-end.js applyOnEngine).
function sdkOver(env, client, keep) {
  const { createMakerSdk, createNodeWorkspaceStorage } = require('./host/maker-sdk.js'), sdkTempDir = makeTempWorkspace('teardown-'), workspace = sdkWorkspace(sdkTempDir);
  let sdk;
  try { sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(sdkTempDir), instanceUrl: env, httpClient: client }); } catch (error) { workspace.cleanup({ quietly: true }); throw error; }
  return keep(workspace).holdSdk(sdk);
}

// The --clear-workspace step (engine/teardown/apply-end.js), with the entry's own collaborators.
const CLEAR_PARTS = Object.freeze({ snapStore, assertTeardownClear, checkWorkspaceClearable, checkPageOwnershipClearable, assertDashboardRecordsClear: lazyFunctions(() => require('./host/dashboard-create-journal.js')).assertDashboardRecordsClear, assertOrdinaryViewsClear: (dir) => require('./host/ordinary-view-continuation.js').assertClear(dir) });

// --apply runs on the engine route over the process socket (host/node-transport.js processSocket: Node's global https agent, so
// keep-alive, the shared pool and the proxy settings are as before); a preview ignores it.
function main() {
  return runEntry(processSocket());
}
async function runEntry(host) {
  const argv = process.argv.slice(2);
  const { flags, env, specArg, workspaceArg, choice } = teardownArguments(parseArgs(argv), validateFlags(argv, TEARDOWN_FLAGS), { makeWritesBlocking, proc: process });
  const specPath = path.resolve(typeof specArg === 'string' && specArg.startsWith('@') ? specArg.slice(1) : specArg);
  const spec = migrateAppSpec(readJsonArg('@' + specPath));
  const apply = flags.apply === true;
  const allowDestructive = flags['allow-destructive'] === true;
  const workspaceDir = workspaceArg || path.join(path.dirname(specPath), '.maker-workspace');
  // No --apply: the engine's read-only app.teardown.plan answers, the host ignored (host/app-teardown-plan.js: no SDK scratch folder, lease or fence; a
  // refusal is a failed preview, never a fallback). Its lines are written in one go, and emitResult exits: the queued ones are handed on first.
  if (!apply) { const answered = await require('./host/app-teardown-plan.js').planForTeardown({ env, spec, workspaceDir, log: (m) => process.stderr.write(m + '\n'), cliEmit }); if (process.stderr.writableLength) await require('./host/drain-writes.js').drainWrites(process.stderr); return emitResult(...answered); }
  // The managed debt a build of this app left in its workspace, read before the client exists so the client's transport is gated by it from
  // its first request (host/managed-standalone-fence.js); the read that decides is made under the build lease (host/managed-standalone-fence.js rereadManagedFence).
  let managed;
  try {
    managed = { publicationBarrier: openStandaloneManagedFence({ environment: env, workspaceDir, spec }).barrier };
  } catch (error) {
    managed = { managedFenceError: error };
  }
  // #807: a workspace holding configuration create evidence is refused before the destructive client exists. teardownModelApp checks it
  // again under the app's build lease, which is the check that counts; this one only spares the client and its throwaway workspace.
  const refused = configurationRefusal(() => assertTeardownClear(workspaceDir), (m) => process.stderr.write(m + '\n'));
  if (refused) {
    makeWritesBlocking(process.stdout, process.stderr);
    emitResult(false, refused);
    return;
  }
  return applyOnEngine({ env, spec, opts: { apply, allowDestructive, workspaceDir, env, choice, ...managed, pageReaders: require('./host/teardown-records.js').teardownPageReaders({ env, spec, workspaceDir }) }, managed, flags, workspaceDir, host }, {
    openTeardownApply: require('./host/teardown-apply.js').openTeardownApply, sdkOver: (client, keep) => sdkOver(env, client, keep),
    runTeardownApp, clearParts: CLEAR_PARTS, emitResult, makeWritesBlocking, proc: process,
  });
}

if (require.main === module) {
  main().catch((err) => emitResult(false, err));
}
module.exports = { teardownModelApp, cliEmit, main, runOnEngine };
