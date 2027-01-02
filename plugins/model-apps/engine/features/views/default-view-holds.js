'use strict';
// THE DEFAULT-VIEW HOLD, KEPT ACROSS INVOCATIONS. On an SDK that answers typed push outcomes, a table whose default-view enrichment
// left a view that may hold a write the workspace did not record is held: never enriched again, never published, until the view is
// fetched again and reviewed (engine/features/views/default-view-enrich-step.js). The publication barrier holds it for one invocation
// only; a new CLI run starts with an empty barrier, and would send that write again, publish the table, or let a teardown delete the
// table's relationships around the view. So the hold is also written to the workspace, and every later run of that workspace against
// the same environment reads it back:
//   - a build loads it into its barrier before its first phase (host/sdk-build.js createCallInputs), so the table is neither enriched
//     nor published, in this attempt or any later one;
//   - a teardown stops, not ok, before its first step (host/sdk-teardown.js runTeardown), cause `write-unrecorded`
//     (engine/teardown/delete-outcomes.js), so nothing is reset, published or deleted.
// The next build of an app that has the table reads the view before its first phase, and lets the hold go when the saved row is exactly what was sent, or
// when the maker approves going on from what is there (default-view-release.js). So what was sent is kept beside the hold.
//
// The file, `<workspace>/default-view-holds.json`, keyed by the environment's origin fingerprint so one workspace that builds into two
// environments holds each apart:
//   { "version": 1, "holds": { "<sha256 of the environment origin>": { "<table logical name>": ["<view id>", ...] } },
//     "sent": { "<the same>": { "<view id>": { "name": "Active Loans", "fetchxml": "<fetch ...>", "layoutxml": "<grid ...>", ... } } } }
// `sent` has no entry for a view whose save is not known for certain, nor in a file an earlier version wrote; one that reads the file leaves it alone.
// Only an SDK that answers typed outcomes reaches this module (sdk-build.js and sdk-teardown.js load it behind that check), so
// today's bundle reads and writes no such file.
const { createPageOwnershipRecords } = require('../../state/page-ownership-records.js');
const { holdDefaultViews } = require('./default-view-enrich-step.js');

const FILE = 'default-view-holds.json';
// The columns a build set out to give a table's default views, written before it makes them and taken out once every one of the views has been seen to (default-view-additions.js): a build that stops in
// between, for whatever reason, leaves the columns in the table, where the next one could not tell them from some that somebody took out of the views. A file of its own: an earlier version reads the
// one above, and a teardown stops at what it finds there.
//   { "version": 1, "tables": { "<environment's fingerprint>": { "contoso_item": { "columns": ["contoso_size"], "given": { "<view id>": ["contoso_size"] } } } } }
const OWED_FILE = 'default-view-columns.json';
// How often a hold is merged again, on a store that compares and sets, when another build changed the file between this one's read and
// its write, and how long it waits between two tries the store answered busy: state/record-lease.js's bound, the one the other
// workspace records use.
const { LEASE_ATTEMPTS, LEASE_WAIT_MS } = require('../../state/record-lease.js');

// The holds' logic over the workspace's files (`files`, and its compare-and-set when the store has one; `locks` for the pause between
// two tries; `redact.text`, the host's token scrub of the text written; and the page-ownership records' `url` for the environment's fingerprint);
// scripts/host/default-view-holds.js binds it to Node.
function createDefaultViewHolds(ports) {
  const { files, locks, redact } = ports;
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
    return parseAll(root, text);
  }
  function parseAll(root, text) {
    const parsed = JSON.parse(text);
    if (!parsed || parsed.version !== 1 || parsed.holds === null || typeof parsed.holds !== 'object' || Array.isArray(parsed.holds)) {
      throw new Error(`${files.join(root, FILE)} is not a default-view hold record this plugin wrote; fix or remove it after reviewing the views it names`);
    }
    return parsed;
  }

  /** The held tables of `workspaceDir` for `environment`: { [logical]: [viewId, ...] }. */
  function readDefaultViewHolds(workspaceDir, environment) {
    const { holds } = readAll(workspaceRoot(workspaceDir));
    // No hold kept at all is no hold for any environment, so the environment's key is not asked for: every typed build reads this
    // before its first phase, and the engine route's tests run against a loopback origin no workspace record can be keyed by.
    if (!Object.keys(holds).length) return {};
    const held = holds[environmentFingerprint(environment)];
    return held && typeof held === 'object' ? { ...held } : {};
  }

  // Whether the files port can compare-and-set a record natively: it has readVersioned ({ text, version } | null) and writeIfVersion
  // (writes only over that version; answers { kind: 'done' | 'conflict' | 'busy' }). A port that lacks them claims nothing, and the
  // hold is recorded as it always was. The Node port does not claim it for this file: the lock that made its compare and its write one
  // step on disk opened a new way to lose a hold or to block every later one each time it was patched, so it was taken out, and that
  // route is the released one again.
  const comparesAndSets = typeof files.readVersioned === 'function' && typeof files.writeIfVersion === 'function';

  // One environment's entry of `holds` with this hold merged in, and what each view was sent: an entry that says otherwise is of an earlier save.
  function merge(all, key, logical, ids, sentOf) {
    const held = all.holds[key] || (all.holds[key] = {});
    held[logical] = [...new Set([...(Array.isArray(held[logical]) ? held[logical] : []), ...ids])].sort();
    for (const id of ids) {
      const row = sentOf(id);
      if (row) ((all.sent ||= {})[key] ||= {})[String(id).toLowerCase()] = row; else if (all.sent && all.sent[key]) delete all.sent[key][String(id).toLowerCase()];
    }
  }

  function recordDefaultViewHold(workspaceDir, environment, logical, ids, sentOf = () => null) {
    const root = workspaceRoot(workspaceDir, true);
    if (!comparesAndSets) {
      // The released read-merge-write: one read, one atomic replace - the same file calls, bytes and errors as before the split. Two
      // builds of different apps in one workspace that merge at the same moment can still lose one's hold (the later replace wins); that
      // needs a lock design of its own, and is not patched here.
      const all = readAll(root);
      merge(all, environmentFingerprint(environment), logical, [...ids], sentOf);
      files.writeAtomic(files.join(root, FILE), redact.text(`${JSON.stringify(all, null, 2)}\n`));
      return;
    }
    // A store that compares and sets natively: read the file and its version, merge this hold in, and write only if the file is still at
    // that version. A build that lost the race merges again onto what the other one wrote, so neither one's hold is lost. Bounded: a file
    // still changing (or still busy) after LEASE_ATTEMPTS tries fails the record, as any other write error does.
    const file = files.join(root, FILE);
    // The environment and the ids are taken on the first try, after the file is read and parsed, in the order the released merge takes
    // them: a damaged file is still the first error, then the environment. `ids` may be any iterable, read once - so it is kept as an
    // array, and a merge made again after a conflict still holds every id.
    let key;
    let idList;
    let outcome;
    for (let attempt = 1; ; attempt += 1) {
      const current = files.readVersioned(file);
      const all = current ? parseAll(root, current.text) : { version: 1, holds: {} };
      if (idList === undefined) {
        key = environmentFingerprint(environment);
        idList = [...ids];
      }
      merge(all, key, logical, idList, sentOf);
      outcome = files.writeIfVersion(file, redact.text(`${JSON.stringify(all, null, 2)}\n`), { ifVersion: current ? current.version : null });
      if (outcome.kind === 'done' || attempt >= LEASE_ATTEMPTS) break;
      if (outcome.kind === 'busy') locks.pauseSync(LEASE_WAIT_MS);
    }
    if (outcome.kind !== 'done') {
      throw new Error(`the default-view hold of ${logical} could not be recorded in ${file}: ${outcome.kind === 'busy' ? 'the store kept it busy' : 'another build kept changing it'}; run the build again`);
    }
  }

  // One view's hold taken out, with what it was sent. Written as a hold is recorded without a compare: a hold another build adds at this very moment can be lost, as above.
  function releaseDefaultViewHold(workspaceDir, environment, logical, id) {
    const root = workspaceRoot(workspaceDir);
    const all = readAll(root);
    const key = environmentFingerprint(environment);
    const held = all.holds[key];
    if (!held || !Array.isArray(held[logical])) return;
    held[logical] = held[logical].filter((one) => String(one).toLowerCase() !== String(id).toLowerCase());
    if (!held[logical].length) delete held[logical];
    if (!Object.keys(held).length) delete all.holds[key];
    if (all.sent && all.sent[key]) delete all.sent[key][String(id).toLowerCase()];
    files.writeAtomic(files.join(root, FILE), redact.text(`${JSON.stringify(all, null, 2)}\n`));
  }

  /** The views held for `environment`, each with what it was sent: [{ logical, id, sent }]; `sent` is null where the record does not say. */
  function heldViews(workspaceDir, environment) {
    const tables = Object.entries(readDefaultViewHolds(workspaceDir, environment)).filter(([, ids]) => Array.isArray(ids) && ids.length);
    if (!tables.length) return [];
    const sent = (readAll(workspaceRoot(workspaceDir)).sent || {})[environmentFingerprint(environment)] || {};
    const own = (id) => (Object.prototype.hasOwnProperty.call(sent, id) && sent[id] && Object.keys(sent[id]).length ? sent[id] : null);
    return tables.flatMap(([logical, ids]) => ids.map((id) => ({ logical, id: String(id).toLowerCase(), sent: own(String(id).toLowerCase()) })));
  }

  // Nobody's change depends on this record: where it cannot be read or written the build goes on, and a view that is left without a column is named (default-view-additions.js leftWords).
  const owedOf = (root) => {
    try {
      const all = JSON.parse(files.readText(files.join(root, OWED_FILE)));
      return all && all.version === 1 && all.tables && typeof all.tables === 'object' ? all : { version: 1, tables: {} };
    } catch { return { version: 1, tables: {} }; }
  };
  function owedColumns(workspaceDir, environment) {
    const at = (all, logical) => ((all.tables[environmentFingerprint(environment)] || {})[logical]) || null;
    const change = (logical, edit) => {
      try {
        const root = workspaceRoot(workspaceDir, true);
        const all = owedOf(root);
        const one = at(all, logical) || { columns: [], given: {} };
        const before = JSON.stringify(one);
        edit(one);
        if (JSON.stringify(one) === before) return;
        const tables = (all.tables[environmentFingerprint(environment)] ||= {});
        if (one.columns.length) tables[logical] = one; else delete tables[logical];
        files.writeAtomic(files.join(root, OWED_FILE), redact.text(`${JSON.stringify(all, null, 2)}\n`));
      } catch { /* see above */ }
    };
    const with_ = (list, more) => [...new Set([...(list || []), ...more])].sort();
    return {
      /** `isNew`: the table does not have them yet, so no view can. Else they are what a build that stopped had meant to give them. */
      owe: (logical, columns, { isNew = true } = {}) => change(logical, (one) => {
        one.columns = with_(one.columns, columns);
        if (isNew) for (const id of Object.keys(one.given)) one.given[id] = one.given[id].filter((name) => !columns.includes(name));
      }),
      /** Those the view `id` never got from a build. */
      owed(logical, id) {
        try {
          const one = at(owedOf(workspaceRoot(workspaceDir)), logical);
          return one ? one.columns.filter((name) => !(one.given[String(id).toLowerCase()] || []).includes(name)) : [];
        } catch { return []; }
      },
      /** Whether anything is written down of the table: then it says which view got what, and nothing else has to. */
      knows(logical) { try { return !!at(owedOf(workspaceRoot(workspaceDir)), logical); } catch { return false; } },
      /** `columns`: those of the build that says so. Another app of the folder can be at the same table, and its columns are not this build's to settle. */
      given: (logical, id, columns) => change(logical, (one) => { const key = String(id).toLowerCase(); one.given[key] = with_(one.given[key], one.columns.filter((name) => columns.includes(name))); }),
      paid: (logical, columns) => change(logical, (one) => { one.columns = one.columns.filter((name) => !columns.includes(name)); }),
    };
  }

  /** The enrichment step's `holds` port: an applied build records each hold; a dry run, which sends nothing, records none, and a run with
   * no workspace has nowhere a later run would read it from (its barrier still holds the table for the invocation). `held` and `release` are the release's
   * (default-view-release.js). */
  function defaultViewHolds({ workspaceDir, environment, apply }) {
    const columns = apply === true && environment && workspaceDir ? owedColumns(workspaceDir, environment) : { owe() {}, owed: () => [], knows: () => false, given() {}, paid() {} };
    return Object.freeze({
      record: (logical, ids, sentOf) => {
        if (apply === true && environment && workspaceDir) recordDefaultViewHold(workspaceDir, environment, logical, ids, sentOf);
      },
      held: () => (apply === true && environment && workspaceDir ? heldViews(workspaceDir, environment) : []),
      release: (logical, id) => releaseDefaultViewHold(workspaceDir, environment, logical, id),
      ...columns,
    });
  }

  /** Loads the workspace's holds for `environment` into an invocation's barrier, as the step's own hold; answers the barrier. */
  function holdPersistedDefaultViews(barrier, { workspaceDir, environment }) {
    if (!environment) return barrier;
    for (const [logical, ids] of Object.entries(readDefaultViewHolds(workspaceDir, environment))) holdDefaultViews(barrier, logical, ids);
    return barrier;
  }

  /** Stops a teardown run guard (engine/teardown/run-guard.js) on every held view of the workspace for `environment`, and tells the maker,
   * through the run's warnings (`ctx`: its `warnings` list and `warn`), what releases each hold: a build. */
  function stopHeldTeardown(guard, { workspaceDir, environment }, ctx = {}) {
    if (!environment) return;
    // A table whose list was emptied by hand holds nothing (the build holds it only for a listed view), so it neither stops nor warns.
    const held = Object.entries(readDefaultViewHolds(workspaceDir, environment)).filter(([, ids]) => Array.isArray(ids) && ids.length);
    const entries = held.flatMap(([logical, ids]) => ids.map((id) => ({ step: `default-view reset of ${logical}`, id, outcome: 'unresolved', cause: 'write-unrecorded' })));
    if (entries.length) guard.stop(entries);
    for (const [logical, ids] of held) {
      const message = `default-view reset of ${logical} was not started: the teardown stopped before its first step because view${ids.length > 1 ? 's' : ''} ${ids.join(', ')} may hold a write the workspace did not record. Build the app again first: that build reads the view${ids.length > 1 ? 's' : ''} and settles this, or says what it needs. Then run the teardown again`;
      if (Array.isArray(ctx.warnings)) ctx.warnings.push(message);
      if (typeof ctx.warn === 'function') ctx.warn(message);
    }
  }

  return { readDefaultViewHolds, defaultViewHolds, holdPersistedDefaultViews, stopHeldTeardown };
}

module.exports = { createDefaultViewHolds };
