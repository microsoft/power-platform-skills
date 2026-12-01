'use strict';
// THE DEFAULT-VIEW HOLD, KEPT ACROSS INVOCATIONS. On an SDK that answers typed push outcomes, a table whose default-view enrichment
// left a view that may hold a write the workspace did not record is held: never enriched again, never published, until the view is
// fetched again and reviewed (engine/features/views/default-view-enrich-step.js). The publication barrier holds it for one invocation
// only; a new CLI run starts with an empty barrier, and would send that write again, publish the table, or let a teardown delete the
// table's relationships around the view. So the hold is also written to the workspace, and every later run of that workspace against
// the same environment reads it back:
//   - a build loads it into its barrier before its first phase (lib/sdk-build.js createCallInputs), so the table is neither enriched
//     nor published, in this attempt or any later one;
//   - a teardown stops, not ok, before its first step (lib/sdk-teardown.js runTeardown), cause `write-unrecorded`
//     (engine/teardown/delete-outcomes.js), so nothing is reset, published or deleted.
// The hold is released by hand, as a page create answered final is (page-ownership-records.js recordPageVerdict): once the view was
// fetched with overwrite and reviewed, its entry is removed from the file. Nothing here removes one.
//
// The file, `<workspace>/default-view-holds.json`, keyed by the environment's origin fingerprint so one workspace that builds into two
// environments holds each apart:
//   { "version": 1, "holds": { "<sha256 of the environment origin>": { "<table logical name>": ["<view id>", ...] } } }
// Only an SDK that answers typed outcomes reaches this module (sdk-build.js and sdk-teardown.js load it behind that check), so
// today's bundle reads and writes no such file.
const { createPageOwnershipRecords } = require('./page-ownership-records.js');
const { holdDefaultViews } = require('../../../engine/features/views/default-view-enrich-step.js');

const FILE = 'default-view-holds.json';

// The holds' logic over the workspace's files (`files`, and the page-ownership records' `url` for the environment's fingerprint);
// scripts/lib/default-view-holds.js binds it to Node.
function createDefaultViewHolds(ports) {
  const { files } = ports;
  const { environmentFingerprint, workspaceRoot } = createPageOwnershipRecords(ports);
  // Fail closed: a file this run cannot read is never read as "no holds", which would release every held table.
  function readAll(root) {
    if (!root) return { version: 1, holds: {} };
    let text;
    try {
      text = files.readText(files.join(root, FILE));
    } catch (error) {
      if (error.code === 'ENOENT') return { version: 1, holds: {} };
      throw error;
    }
    const parsed = JSON.parse(text);
    if (!parsed || parsed.version !== 1 || parsed.holds === null || typeof parsed.holds !== 'object' || Array.isArray(parsed.holds)) {
      throw new Error(`${files.join(root, FILE)} is not a default-view hold record this plugin wrote; fix or remove it after reviewing the views it names`);
    }
    return parsed;
  }

  /** The held tables of `workspaceDir` for `environment`: { [logical]: [viewId, ...] }. */
  function readDefaultViewHolds(workspaceDir, environment) {
    const held = readAll(workspaceRoot(workspaceDir)).holds[environmentFingerprint(environment)];
    return held && typeof held === 'object' ? { ...held } : {};
  }

  function recordDefaultViewHold(workspaceDir, environment, logical, ids) {
    const root = workspaceRoot(workspaceDir, true);
    const all = readAll(root);
    const key = environmentFingerprint(environment);
    const held = all.holds[key] || (all.holds[key] = {});
    held[logical] = [...new Set([...(Array.isArray(held[logical]) ? held[logical] : []), ...ids])].sort();
    files.writeAtomic(files.join(root, FILE), `${JSON.stringify(all, null, 2)}\n`);
  }

  /** The enrichment step's `holds` port: an applied build records each hold; a dry run, which sends nothing, records none, and a run with
   * no workspace has nowhere a later run would read it from (its barrier still holds the table for the invocation). */
  function defaultViewHolds({ workspaceDir, environment, apply }) {
    return Object.freeze({
      record: (logical, ids) => {
        if (apply === true && environment && workspaceDir) recordDefaultViewHold(workspaceDir, environment, logical, ids);
      },
    });
  }

  /** Loads the workspace's holds for `environment` into an invocation's barrier, as the step's own hold; answers the barrier. */
  function holdPersistedDefaultViews(barrier, { workspaceDir, environment }) {
    if (!environment) return barrier;
    for (const [logical, ids] of Object.entries(readDefaultViewHolds(workspaceDir, environment))) holdDefaultViews(barrier, logical, ids);
    return barrier;
  }

  /** Stops a teardown run guard (engine/teardown/run-guard.js) on every held view of the workspace for `environment`, and tells the maker,
   * through the run's warnings (`ctx`: its `warnings` list and `warn`), where each hold is kept and how to release it. */
  function stopHeldTeardown(guard, { workspaceDir, environment }, ctx = {}) {
    if (!environment) return;
    // A table whose list was emptied by hand holds nothing (the build holds it only for a listed view), so it neither stops nor warns.
    const held = Object.entries(readDefaultViewHolds(workspaceDir, environment)).filter(([, ids]) => Array.isArray(ids) && ids.length);
    const entries = held.flatMap(([logical, ids]) => ids.map((id) => ({ step: `default-view reset of ${logical}`, id, outcome: 'unresolved', cause: 'write-unrecorded' })));
    if (entries.length) guard.stop(entries);
    for (const [logical, ids] of held) {
      const message = `default-view reset of ${logical} was not started: the teardown stopped before its first step because view${ids.length > 1 ? 's' : ''} ${ids.join(', ')} may hold a write the workspace did not record. It is held in ${files.join(workspaceRoot(workspaceDir), FILE)}: fetch ${ids.length > 1 ? 'each' : 'the'} view with overwrite and review it, then remove the ${logical} entry from that file and run the teardown again`;
      if (Array.isArray(ctx.warnings)) ctx.warnings.push(message);
      if (typeof ctx.warn === 'function') ctx.warn(message);
    }
  }

  return { readDefaultViewHolds, defaultViewHolds, holdPersistedDefaultViews, stopHeldTeardown };
}

module.exports = { createDefaultViewHolds };
