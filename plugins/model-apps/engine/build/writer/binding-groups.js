'use strict';
// The ownership binding groups a build opens, and whether protected configuration is in play.
// Moved from host/sdk-build.js unchanged, but for the store it opens: the managed binding store of record is the engine's rules
// (engine/managed/managed-bindings.js createManagedBindings: its one opener, openManagedContext, and its read-only discovery,
// discoverManagedStore) over the host's file store - the writer's `stores.managedBindings` port (engine/ports/managed-bindings-store.js;
// on Node scripts/host/node/managed-bindings-store.js) - and whether a target can keep one is read through the host's `url` port.
// Both are taken once: the parser and the store itself by createBindingGroupOpeners, which refuses a host that hands neither
// (PORT_MISSING) before any opener runs; the store's members (each read once) and the rules over them at the first opener that reads the
// store, which refuses a store that lacks a member (PORT_MISSING) before it reads anything, outside its own failure handling. Asking only
// whether a store would be opened (opensStore) loads, reads and makes nothing, so a store a build never opens is never asked for its members. host/build-writer/binding-groups.js is the Node binding.

const { RETRY } = require('../../transport/retry-policy.js');
const { ROW_FAMILIES } = require('../../managed/binding-facts.js');
// The app module's uniquename (engine/contract/app-unique-name.js: the spec's own, else derived from the publisher prefix and display name). Shared
// with the teardown engine and the standalone managed fence so all three agree on the identity.
const { appUniqueName } = require('../../contract/app-unique-name.js');
const { BuildHalt } = require('./common.js');
const { takePorts } = require('../../support/required-ports.js');
const { MANAGED_BINDINGS_STORE_METHODS, takePortsWithStore, takeStoreMembers } = require('../../ports/managed-bindings-store.js');
const { diagnosticText } = require('../../contract/token-shapes.js');

// The workspace the store is kept in: the one the caller names (the lease port answers a named workspace unchanged:
// host/app-operation-lease.js applyWorkspaceOf), else the lease port's answer (`ports`, engine/ports/writer.js) for the app folder. The
// port is taken in two steps. Its shape first (storeWorkspaceOf): a caller that names no workspace and hands no lease port is refused
// (PORT_MISSING) before any read, outside the opener's own failure handling, so it is never mistaken for an unreadable store. Then its
// answer, inside that handling (the opener's try): a workspace the port cannot resolve (an app folder that is not a path) is the
// failure it always was - an unreadable store for openBuildBindingGroups, and "in play" (fail closed) for protectedConfigurationInPlay.
function storeWorkspaceOf({ workspaceDir, ports }, where) {
  if (workspaceDir) return () => workspaceDir;
  const { workspaceOf } = takePorts(where, ports, { leases: ['workspaceOf'] }).leases;
  return (appDir) => workspaceOf({ workspaceDir, appDir });
}

/**
 * The openers over the host's binding file store and URL parser.
 * @param {{ stores: { managedBindings: object }, url: { parse(text: string): object|null } }} host  managedBindings: the file store
 *   (engine/ports/managed-bindings-store.js)
 * @returns {{ openBuildBindingGroups: Function, opensStore: Function, protectedConfigurationInPlay: Function }}
 */
function createBindingGroupOpeners(host) {
  const taken = takePortsWithStore('createBindingGroupOpeners', host, { 'stores.managedBindings': MANAGED_BINDINGS_STORE_METHODS, url: ['parse'] });
  const { parse } = taken.url;
  let rules = null;
  const rulesOf = () => (rules = rules || require('../../managed/managed-bindings.js').createManagedBindings(takeStoreMembers('createBindingGroupOpeners', taken.stores.managedBindings)));

  // A target a store can be kept for: an https origin with no credentials in it (as engine/managed/managed-bindings.js isStoreEnvironment reads it
  // with the WHATWG URL; the url port is that parse, null where it fails).
  function isStoreEnvironment(environment) {
    try {
      const url = parse(environment);
      return Boolean(url) && url.protocol === 'https:' && !url.username && !url.password;
    } catch {
      return false;
    }
  }

  // A target a store can be kept for (isStoreEnvironment), with an app and a solution to name it by: the apply opens the binding store
  // there (openBuildBindingGroups). Answers the solution, else null; the spec is read here exactly as the opener always read it.
  function storeSolution(spec, apply, env) {
    const sol = spec && spec.solution;
    return !apply || !spec.app || !sol || !sol.uniqueName || !isStoreEnvironment(env) ? null : sol;
  }

  // Would openBuildBindingGroups open a store for this apply? The writer's entry asks it, before the lease, to know whether the run's
  // managed table publisher may be made (engine/build/writer/run-form-retirement.js). Reads no file and sends nothing.
  function opensStore(spec, { apply, env } = {}) {
    return storeSolution(spec, apply, env) !== null;
  }

  // The managed binding store of one apply (engine/managed/managed-bindings.js), through its one opener, openManagedContext. The CLI calls this once
  // per invocation and hands the handle to every attempt as `opts.bindingGroups`; a direct runSdkBuild that was handed none calls it
  // itself. Opening is the read-only discovery: a workspace with no store file stays inert - nothing is created, nothing is installed
  // on the barrier and no request changes - while an existing one installs its debt on `barrier` (a pending attempt's hold; a block for
  // an uncertain or corrupt group), whatever the spec declares, so a fresh barrier never erases on-disk debt. A file the build cannot
  // trust stops it before any write: it is not an empty store and must not be published past. Only an apply against a target a store
  // can be kept for (an https origin; isStoreEnvironment), with an app and a solution to name it by, opens one; a dry run reads and
  // validates only. Answers { store, debt, absent } or null.
  function openBuildBindingGroups(spec, { apply, env, workspaceDir, appDir, barrier, ports } = {}) {
    const sol = storeSolution(spec, apply, env);
    if (!sol) return null;
    const storeWorkspace = storeWorkspaceOf({ workspaceDir, ports }, 'openBuildBindingGroups');
    const { openManagedContext } = rulesOf();
    try {
      return openManagedContext({ looksAtPublishes: true, workspaceDir: storeWorkspace(appDir), environment: env, appUniqueName: appUniqueName(spec), solutionUniqueName: sol.uniqueName, barrier: barrier || null });
    } catch (err) {
      throw new BuildHalt(`the managed binding store of this app could not be read (${diagnosticText((err && err.message) || err).replace(/\s+/g, ' ').slice(0, 300)}); the build stopped before writing anything. Keep this file as it is: it is the record of changes not yet proved and of publishes sent and not confirmed, and a build without it could publish them unproved. Never put back an older copy of it \u2014 a backup or a version-control copy, the build's own included, can miss a change or a publish sent after it was made. Only a copy known to hold this file's latest content may take its place (a link, for one, is replaced by the file it points to); when that cannot be known, keep the file and the workspace as they are and do not build, edit or tear down this app from them.`, { phase: 'preflight', code: 'managed-binding-store-unreadable', recoverable: false, retry: RETRY.NEVER, cause: err });
    }
  }

  // Is protected configuration (`configurationIdentity: "stable-v1"`, host/configuration-protected.js) in play for this apply? Yes when the
  // App Spec opts in, and also when the opt-in is gone but the workspace's binding store still holds state for a configuration family
  // (ROW_FAMILIES: a committed group, a pending attempt, or a group it cannot use): removing the opt-in keeps what the store owes, so the
  // build must still run the store's debt sweep and its opt-in-removed stop (create-identity-opt-in-required). build-model-app.js asks this
  // before it makes the SDK, to decide whether to make the deferred managed-create gate at all.
  // The store read is discoverManagedStore: the same read-only, local-only discovery openBuildBindingGroups runs, in a module the build
  // has already loaded. It sends no request, creates no file and loads no protected module, so an App Spec without the opt-in whose
  // store holds no configuration row (or that has no store) builds exactly as before. A store it cannot read answers yes (fail closed):
  // the build then stops on that store before any write anyway (openBuildBindingGroups, managed-binding-store-unreadable).
  function protectedConfigurationInPlay(spec, { apply, env, workspaceDir, appDir, ports } = {}) {
    if (!apply || !spec) return false;
    if (spec.configurationIdentity === 'stable-v1') return true;
    const sol = spec.solution;
    if (!spec.app || !sol || !sol.uniqueName || !isStoreEnvironment(env)) return false;
    const storeWorkspace = storeWorkspaceOf({ workspaceDir, ports }, 'protectedConfigurationInPlay');
    const { discoverManagedStore } = rulesOf();
    try {
      const found = discoverManagedStore({ workspaceDir: storeWorkspace(appDir), environment: env, appUniqueName: appUniqueName(spec), solutionUniqueName: sol.uniqueName });
      return !found.absent && found.loaded.units().some((u) => ROW_FAMILIES.includes(u.family));
    } catch {
      return true;
    }
  }

  return { openBuildBindingGroups, opensStore, protectedConfigurationInPlay };
}

module.exports = { createBindingGroupOpeners };
