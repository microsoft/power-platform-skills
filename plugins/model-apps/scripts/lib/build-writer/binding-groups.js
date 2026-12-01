'use strict';
// The ownership binding groups a build opens, and whether protected configuration is in play.
// Moved from lib/sdk-build.js unchanged.

// The pages lock: two files (one keyed without regard to case, one spelled as every earlier release spells it), each taken through the snapshot
// lease's exclusive create-and-reclaim and reclaimed only from a build that is provably gone; and the build lease an apply holds outside it
// (lib/app-operation-lease.js).
const { applyWorkspaceOf } = require('../app-operation-lease.js');
const { RETRY } = require('../../../engine/transport/retry-policy.js');
const { openManagedContext, isStoreEnvironment, discoverManagedStore, ROW_FAMILIES } = require('../managed-bindings.js');
// The app module's uniquename (engine/contract/app-unique-name.js: the spec's own, else derived from the publisher prefix and display name). Shared
// with the teardown engine and the standalone managed fence so all three agree on the identity.
const { appUniqueName } = require('../../../engine/contract/app-unique-name.js');
const { BuildHalt } = require('./common.js');

// The managed binding store of one apply (lib/managed-bindings.js), through its one opener, openManagedContext. The CLI calls this once
// per invocation and hands the handle to every attempt as `opts.bindingGroups`; a direct runSdkBuild that was handed none calls it
// itself. Opening is the read-only discovery: a workspace with no store file stays inert — nothing is created, nothing is installed
// on the barrier and no request changes — while an existing one installs its debt on `barrier` (a pending attempt's hold; a block for
// an uncertain or corrupt group), whatever the spec declares, so a fresh barrier never erases on-disk debt. A file the build cannot
// trust stops it before any write: it is not an empty store and must not be published past. Only an apply against a target a store
// can be kept for (an https origin; isStoreEnvironment), with an app and a solution to name it by, opens one; a dry run reads and
// validates only. Answers { store, debt, absent } or null.
function openBuildBindingGroups(spec, { apply, env, workspaceDir, appDir, barrier } = {}) {
  const sol = spec && spec.solution;
  if (!apply || !spec.app || !sol || !sol.uniqueName || !isStoreEnvironment(env)) return null;
  try {
    return openManagedContext({ workspaceDir: applyWorkspaceOf({ workspaceDir, appDir }), environment: env, appUniqueName: appUniqueName(spec), solutionUniqueName: sol.uniqueName, barrier: barrier || null });
  } catch (err) {
    throw new BuildHalt(`the managed binding store of this app could not be read (${String((err && err.message) || err).replace(/\s+/g, ' ').slice(0, 300)}); the build stopped before writing anything. Keep this file as it is: it is the record of changes not yet proved and of publishes sent and not confirmed, and a build without it could publish them unproved. Never put back an older copy of it — a backup or a version-control copy, the build's own included, can miss a change or a publish sent after it was made. Only a copy known to hold this file's latest content may take its place (a link, for one, is replaced by the file it points to); when that cannot be known, keep the file and the workspace as they are and do not build, edit or tear down this app from them.`, { phase: 'preflight', code: 'managed-binding-store-unreadable', recoverable: false, retry: RETRY.NEVER, cause: err });
  }
}

// Is protected configuration (`configurationIdentity: "stable-v1"`, lib/configuration-protected.js) in play for this apply? Yes when the
// App Spec opts in, and also when the opt-in is gone but the workspace's binding store still holds state for a configuration family
// (ROW_FAMILIES: a committed group, a pending attempt, or a group it cannot use): removing the opt-in keeps what the store owes, so the
// build must still run the store's debt sweep and its opt-in-removed stop (create-identity-opt-in-required). build-model-app.js asks this
// before it makes the SDK, to decide whether to make the deferred managed-create gate at all.
// The store read is discoverManagedStore: the same read-only, local-only discovery openBuildBindingGroups runs, in a module the build
// has already loaded. It sends no request, creates no file and loads no protected module, so an App Spec without the opt-in whose
// store holds no configuration row (or that has no store) builds exactly as before. A store it cannot read answers yes (fail closed):
// the build then stops on that store before any write anyway (openBuildBindingGroups, managed-binding-store-unreadable).
function protectedConfigurationInPlay(spec, { apply, env, workspaceDir, appDir } = {}) {
  if (!apply || !spec) return false;
  if (spec.configurationIdentity === 'stable-v1') return true;
  const sol = spec.solution;
  if (!spec.app || !sol || !sol.uniqueName || !isStoreEnvironment(env)) return false;
  try {
    const found = discoverManagedStore({ workspaceDir: applyWorkspaceOf({ workspaceDir, appDir }), environment: env, appUniqueName: appUniqueName(spec), solutionUniqueName: sol.uniqueName });
    return !found.absent && found.loaded.units().some((u) => ROW_FAMILIES.includes(u.family));
  } catch {
    return true;
  }
}

module.exports = { openBuildBindingGroups, protectedConfigurationInPlay };
