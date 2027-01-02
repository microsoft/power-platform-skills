'use strict';
// The read-only side of the managed binding store that verify and the explicit managed download read about the declared families.
// Nothing here writes, binds, clears a debt or publishes. It takes the store's readers and none of its writers (the `bindings` port:
// managed-bindings discoverManagedStore, managedManifestView, readManagedManifest, isStoreEnvironment, storeFileName), the store's
// codes (`codes`, read at the call), the fingerprint a store file is named by (`fingerprint`, page-ownership-records
// environmentFingerprint) and the host's path math (`files`: resolve, basename, dirname).
//
// Why the form helper's oracle needs more than the manifest view: verifyDeclaredForm and hydrateDeclaredForm
// (engine/features/forms/form-layout-reconcile.js) hold a stored form to the children of the group's last proof and restore the declaration
// the group keeps, both in the group's consumer state (`consumerState.children`, `consumerState.declaration`), which
// managedManifestView leaves out. They take the group of a snapshot unit, never store.readGroup: verify and download read
// a discovery of the store, not an open store.
//
// The store-file reader and the verify manifest serve every declared family; a family's own read and restore is beside its feature
// (engine/features/forms/declared-form-io.js, engine/features/dashboards/declared-dashboard-io.js, ...).
const { takePorts } = require('../support/required-ports.js');
const { resumableCreate } = require('./binding-facts.js');

const FORM = 'form';
// engine/features/dashboards/dashboard-reconcile.js KIND; kept as a literal so verify's manifest read does not load the dashboard helper.
const DASHBOARD = 'dashboard';
// The declared workflow families (engine/features/process-flows/rule-settlement.js, bpf-settlement.js), as literals for the same reason.
const RULE = 'rule';
const BPF = 'bpf';
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const codeError = (code, message) => Object.assign(new Error(message), { code });
// What the readers may take: each store reader and path function (spec null: a function called with its group as `this`), and the
// codes object (spec []: read as itself).
const PORTS = {
  'bindings.discoverManagedStore': null,
  'bindings.managedManifestView': null,
  'bindings.readManagedManifest': null,
  'bindings.isStoreEnvironment': null,
  'bindings.storeFileName': null,
  codes: [],
  fingerprint: null,
  'files.resolve': null,
  'files.basename': null,
  'files.dirname': null,
};

// The readers, over the host's ports. Each port is taken (engine/support/required-ports.js) once, where a reader first USES it and no
// sooner, as the module read each one before it moved: at the line that called it. So a verify of an environment no store is kept for
// takes only isStoreEnvironment and managedManifestView, and the store's codes are taken only for a unit with an attempt pending. A
// host that lacks one is refused by name (PORT_MISSING) at that use, where the module met the missing member before. (`codes` handed
// as null is refused as missing there: a TypeError, as reading `null.pending` threw before the move.)
function createDeclaredStoreRead(ports) {
  const taken = new Map();
  const port = (name) => {
    if (!taken.has(name)) {
      const got = takePorts('createDeclaredStoreRead', ports, { [name]: PORTS[name] });
      const dot = name.indexOf('.');
      taken.set(name, dot === -1 ? got[name] : got[name.slice(0, dot)][name.slice(dot + 1)]);
    }
    return taken.get(name);
  };
  const bindings = (member) => port(`bindings.${member}`);
  const files = (member) => port(`files.${member}`);

  // The committed groups of one family in a discovered store, by key. A unit with an attempt pending, or one whose stored record
  // is not usable, is not committed: it proves nothing yet and is listed apart (`pending`, `invalid`), never read as settled.
  function committedUnits(loaded, family) {
    const groups = new Map();
    const pending = [];
    const invalid = [];
    if (!loaded) return { groups, pending, invalid };
    for (const unit of loaded.units()) {
      if (unit.family !== family) continue;
      if (unit.invalid) invalid.push({ key: unit.key, reason: String(unit.invalid) });
      else if (unit.attempt) pending.push({ key: unit.key, code: port('codes').pending });
      else if (unit.group && unit.group.family === family) groups.set(unit.key, unit.group);
    }
    return { groups, pending, invalid };
  }

  /**
   * What verify reads for one workspace: managedManifestView of the store found there, with each committed FORM or DASHBOARD
   * group also carrying its `consumerState` and `publication` - read from the SAME discovery, so the view and the group state
   * are one revision. A declared dashboard's oracle (engine/features/dashboards/dashboard-reconcile.js committedProjectionInput) reads
   * its managed tiles and catalog seed from the consumer state, as the form's reads its children. Like readManagedManifest: no store,
   * or a target no store can be kept for, is an empty view, and a store that cannot be trusted is one invalid entry
   * (readManagedManifest builds it), never an error of the verify run.
   */
  function readVerifyManifest(args) {
    if (!bindings('isStoreEnvironment')(args && args.environment)) return bindings('managedManifestView')(null);
    let found;
    // Taken before the `try`, so a host that lacks it is refused by name rather than read as a store that could not be read.
    const discover = bindings('discoverManagedStore');
    try {
      found = discover(args);
    } catch {
      return bindings('readManagedManifest')(args);
    }
    if (found.absent) return bindings('managedManifestView')(null);
    const view = bindings('managedManifestView')(found.loaded);
    // A pending business rule's or process flow's entry carries the row its attempt holds (`root`, the id reserved before anything
    // was sent; null when the attempt names none), so verify checks that row's presence and state by its id and never lets a
    // same-named row stand in for it (verify-spec.js boundWorkflowOf). `unsentCreate`: all the attempt holds is a create that is proved never to have been
    // carried out, as where the environment answered that it cannot host the rule. The other families' pending entries are unchanged.
    const pendingRoots = new Map();
    const unsentCreates = new Set();
    for (const unit of found.loaded.units()) {
      if ((unit.family === RULE || unit.family === BPF) && unit.attempt && !unit.invalid) {
        pendingRoots.set(`${unit.family}\u0000${unit.key}`, unit.attempt.root || (unit.group && unit.group.root) || null);
        if ((unit.effects || []).length && resumableCreate(unit.group, unit.attempt, unit.effects)) unsentCreates.add(`${unit.family}\u0000${unit.key}`);
      }
    }
    for (const p of view.pending) {
      const k = `${p.family}\u0000${p.key}`;
      if (pendingRoots.has(k)) p.root = clone(pendingRoots.get(k));
      if (unsentCreates.has(k)) p.unsentCreate = true;
    }
    const committed = { [FORM]: committedUnits(found.loaded, FORM).groups, [DASHBOARD]: committedUnits(found.loaded, DASHBOARD).groups };
    for (const g of view.groups) {
      const full = committed[g.family] ? committed[g.family].get(g.key) : null;
      if (full) {
        g.consumerState = clone(full.consumerState);
        g.publication = clone(full.publication);
      }
    }
    return view;
  }

  /**
   * The explicit download's source (--include-managed --managed-manifest <file>): the groups of one `family` (a declared form's,
   * by default, or a declared dashboard's) in ONE binding store file, read only. The file must be the store a build keeps for
   * THIS environment, app and solution: its name is derived from
   * the three (managed-bindings storeFileName) and its envelope names them (parseEnvelope refuses another's). A copy of
   * another app's store, a manifest view saved to a file, or any other JSON is refused, so the flag can never lend one app's
   * declarations to another - and reading it creates no authority: the download writes no store and binds nothing.
   * Answers { groups: Map<key, group>, pending: [{key, code}], invalid: [{key, reason}] }; throws `managed-manifest-unusable`.
   */
  function readManagedFormFile({ file, environment, appUniqueName, solutionUniqueName }, family = FORM) {
    if (typeof file !== 'string' || file === '') throw codeError('managed-manifest-unusable', '--managed-manifest needs the path of the managed binding store file');
    if (!bindings('isStoreEnvironment')(environment)) throw codeError('managed-manifest-unusable', `no managed binding store is kept for ${environment}`);
    if (!appUniqueName || !solutionUniqueName) throw codeError('managed-manifest-unusable', 'the app and its solution must be known to read its managed binding store');
    const full = files('resolve')(file);
    const expected = bindings('storeFileName')(port('fingerprint')(environment), appUniqueName, solutionUniqueName);
    if (files('basename')(full).toLowerCase() !== expected.toLowerCase()) {
      throw codeError('managed-manifest-unusable', `${files('basename')(full)} is not the managed binding store of app ${appUniqueName} in solution ${solutionUniqueName} on this environment (that file is named ${expected}, in the build's .maker-workspace folder)`);
    }
    let found;
    // Both taken before the `try`, so a host that lacks one is refused by name rather than worded as a store that could not be read.
    const discover = bindings('discoverManagedStore');
    const dirname = files('dirname');
    try {
      found = discover({ workspaceDir: dirname(full), environment, appUniqueName, solutionUniqueName });
    } catch (e) {
      throw codeError('managed-manifest-unusable', `the managed binding store ${full} could not be read: ${(e && e.message) || e}`);
    }
    if (found.absent) throw codeError('managed-manifest-unusable', `the managed binding store ${full} was not found`);
    return committedUnits(found.loaded, family);
  }

  return { committedUnits, readVerifyManifest, readManagedFormFile };
}

module.exports = { createDeclaredStoreRead };
