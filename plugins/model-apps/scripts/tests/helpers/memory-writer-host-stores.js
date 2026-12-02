'use strict';
// The writer's two host stores (engine/ports/writer.js `stores.viewContinuations`, `stores.managedBindings`) over memory, for the
// in-memory composition (memory-writer-ports.js). Neither has an engine factory yet (their library bindings are folded later), so these
// model what the conformance cases hold (engine/tests/port-conformance/view-continuations.js, managed-bindings.js), no more:
//
//   createMemoryViewContinuations() -> { port, plantUntrusted(dir, file), putDraft(dir, id), holdLease(dir, file) }
//     The records by workspace and file name, kept as JSON text (so a reader never shares an object with the writer). A planted
//     untrusted record throws on every read, as the Node store's does; holdLease makes the record's lease another build's, so a change
//     throws, unasked, as the Node store's does when its lease is not taken. A workspace is "made" by its first write or draft.
//
//   createMemoryManagedBindings() -> { port, plant(scope, { loaded, debt, store }), plantUnreadable(scope) }
//     Discovery answers what was planted for the scope (workspace, environment, app and solution, the names compared without regard to
//     case, as the Node store names its file), else absent. Opening answers the handle planted for the scope, or a frozen stand-in
//     ({ memory: true, scope }) that holds nothing: the store's writes are not modelled. Installing planted debt on a barrier is not
//     modelled either, so opening with a barrier over planted debt throws rather than install nothing in silence.

const { canonicalJson } = require('../../../engine/contract/canonical.js');

const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;
const codedError = (code, message) => Object.assign(new Error(message), { code });

function createMemoryViewContinuations() {
  const records = new Map();
  const untrusted = new Set();
  const drafts = new Set();
  const leased = new Set();
  const made = new Set();
  const at = (dir, name) => `${dir}\u0000${name}`;

  function readRecord(dir, file) {
    if (!dir || !made.has(dir)) return null;
    const key = at(dir, file);
    if (untrusted.has(key)) throw new Error(`${dir}/${file} is not a view create record this build can read`);
    return records.has(key) ? JSON.parse(records.get(key)) : null;
  }

  function changeRecord(dir, file, change) {
    if (!dir) throw new Error('a build workspace is required to persist local page ownership');
    const key = at(dir, file);
    if (leased.has(key)) throw new Error(`another build holds the lease of ${file}`);
    made.add(dir);
    const next = change(readRecord(dir, file));
    if (next === null) return;
    if (next === false) {
      if (!records.delete(key)) throw codedError('ENOENT', `ENOENT: no such file or directory, unlink '${dir}/${file}'`);
    } else records.set(key, JSON.stringify(next));
    if (canonicalJson(readRecord(dir, file)) !== canonicalJson(next || null)) throw new Error('it did not read back as it was written');
  }

  const holdsDraftFile = (dir, id) => Boolean(dir) && drafts.has(at(dir, `views/${id}.json`));

  return {
    port: Object.freeze({ readRecord, changeRecord, holdsDraftFile }),
    plantUntrusted: (dir, file) => { made.add(dir); untrusted.add(at(dir, file)); },
    putDraft: (dir, id) => { made.add(dir); drafts.add(at(dir, `views/${id}.json`)); },
    holdLease: (dir, file) => { leased.add(at(dir, file)); },
  };
}

function createMemoryManagedBindings() {
  const planted = new Map();
  const scopeOf = ({ workspaceDir, environment, appUniqueName, solutionUniqueName }) => JSON.stringify([workspaceDir || null, String(environment), String(appUniqueName).toLowerCase(), String(solutionUniqueName).toLowerCase()]);

  function discover(args = {}) {
    if (!nonempty(args.appUniqueName) || !nonempty(args.solutionUniqueName)) throw codedError('managed-not-settled', 'the managed binding store needs the app and solution unique names');
    const entry = planted.get(scopeOf(args));
    if (!entry) return { absent: true };
    if (entry.unreadable) throw codedError('managed-binding-store-unreadable', 'the managed binding store is not one this build can read');
    return { loaded: entry.loaded, debt: entry.debt };
  }

  function open(args = {}) {
    if (args.existing) return args.existing;
    const found = discover(args);
    const debt = found.absent ? [] : found.debt;
    if (args.barrier && debt.length > 0) throw new TypeError('memory managed bindings: installing planted debt on a barrier is not modelled');
    const entry = planted.get(scopeOf(args));
    const store = entry && entry.store ? entry.store : Object.freeze({ memory: true, scope: scopeOf(args) });
    return { store, debt, absent: Boolean(found.absent) };
  }

  return {
    port: Object.freeze({ open, discover }),
    plant: (scope, { loaded = null, debt = [], store = null } = {}) => { planted.set(scopeOf(scope), { loaded, debt, store }); },
    plantUnreadable: (scope) => { planted.set(scopeOf(scope), { unreadable: true }); },
  };
}

module.exports = { createMemoryViewContinuations, createMemoryManagedBindings };
