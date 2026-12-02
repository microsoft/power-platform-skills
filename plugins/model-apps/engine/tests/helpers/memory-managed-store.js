'use strict';
// An in-memory stand-in for a managed build's binding store and publication barrier (lib/managed-bindings.js
// openManagedContext), for the managed feature contract's scenarios (managed-contract-vectors.js): runManagedFeature and the
// send observer reach the store only through the members below, so a scenario can run on the engine alone, in the bare-V8
// realm, and be compared with the same scenario run on the library route. It keeps only what the contract reads back — a
// group's committed record, its pending attempt (phase, epoch, send window, acknowledgement) and its workflow effects — and
// records every call in `trace`, in order, with the arguments that decide it: the receipts each step reads and writes.
// It is not the real store: no file, no lease, no size budget, no validation beyond the epoch fence and the token check the
// contract relies on. The real store's own rules are pinned by its own tests.

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const refused = (code, message) => Object.assign(new Error(message), { code });

function createMemoryManagedStore({ name = 'store' } = {}) {
  const trace = [];
  const groups = new Map();
  let tokens = 0;
  let dispatches = 0;
  const note = (call, detail) => { trace.push(detail === undefined ? `${name}.${call}` : `${name}.${call} ${JSON.stringify(detail)}`); };
  const slot = (family, key) => {
    const k = `${family}/${key}`;
    if (!groups.has(k)) groups.set(k, { family, key, committed: null, pending: null, effects: [] });
    return groups.get(k);
  };
  const byToken = (token) => {
    for (const g of groups.values()) if (g.pending && g.pending.token === token) return g;
    throw refused('managed-not-settled', `no pending attempt ${token}`);
  };
  const fenced = (g, epoch) => {
    if (epoch !== undefined && epoch !== g.pending.epoch) throw refused('managed-binding-generation-conflict', `epoch ${epoch} is not the attempt's ${g.pending.epoch}`);
  };

  const store = {
    trace,
    readGroup(family, key) {
      const g = slot(family, key);
      note('readGroup', `${family}/${key}`);
      return { committed: clone(g.committed), pending: clone(g.pending), effects: clone(g.effects) };
    },
    prepareAttempt(o) {
      const g = slot(o.family, o.key);
      if (o.replaces && !(g.pending && g.pending.token === o.replaces.token)) throw refused('managed-binding-generation-conflict', 'the attempt it replaces is gone');
      tokens += 1;
      const token = `attempt-${tokens}`;
      g.pending = {
        token, family: o.family, key: o.key, baseGeneration: o.baseGeneration, root: clone(o.root), expected: null, knownScopes: clone(o.knownScopes),
        declarationSha256: o.declarationSha256, ...(o.declaration !== undefined ? { declaration: clone(o.declaration) } : {}), publication: clone(o.publication),
        phase: 'prepared', epoch: 0, sendWindow: null, acknowledgedRoot: false, savedObservation: null,
      };
      note('prepareAttempt', { family: o.family, key: o.key, baseGeneration: o.baseGeneration, root: o.root && o.root.id, replaces: o.replaces ? o.replaces.token : null, token });
      return token;
    },
    markSending(token, expected, opts = {}) {
      const g = byToken(token);
      g.pending.expected = clone(expected);
      g.pending.phase = 'sending';
      g.pending.epoch += 1;
      if (opts.observed) g.pending.sendWindow = { possible: 0 };
      note('markSending', { token, observed: !!opts.observed, claim: opts.claim, epoch: g.pending.epoch });
      return { epoch: g.pending.epoch };
    },
    noteAttemptDispatch(token, epoch) {
      const g = byToken(token);
      fenced(g, epoch);
      if (g.pending.sendWindow) g.pending.sendWindow.possible += 1;
      note('noteAttemptDispatch', { token, epoch, possible: g.pending.sendWindow ? g.pending.sendWindow.possible : null });
    },
    noteAttemptNotStarted(token, epoch) {
      const g = byToken(token);
      fenced(g, epoch);
      if (g.pending.sendWindow && g.pending.sendWindow.possible > 0) g.pending.sendWindow.possible -= 1;
      note('noteAttemptNotStarted', { token, epoch, possible: g.pending.sendWindow ? g.pending.sendWindow.possible : null });
    },
    noteSaved(token, saved) {
      const g = byToken(token);
      g.pending.acknowledgedRoot = saved.acknowledgedRoot === true;
      g.pending.savedObservation = clone(saved.proof);
      note('noteSaved', { token, acknowledgedRoot: g.pending.acknowledgedRoot });
    },
    commitGroup(c) {
      const g = byToken(c.token);
      const generation = g.committed ? g.committed.generation + 1 : 1;
      g.committed = { generation, root: g.pending.root, records: clone(c.records), publication: clone(c.publication), originalDeclaration: clone(g.pending.declaration) };
      g.pending = null;
      note('commitGroup', { token: c.token, baseGeneration: c.baseGeneration, generation, adoptionApproved: c.adoptionApproved });
      return clone(g.committed);
    },
    retireUnsentAttempt({ token }) {
      const g = byToken(token);
      g.pending = null;
      note('retireUnsentAttempt', { token });
    },
    noteDashboardCreateDispatch(token, { sendEpoch, bodySha256 }) {
      dispatches += 1;
      const dispatchToken = `create-dispatch-${dispatches}`;
      note('noteDashboardCreateDispatch', { token, sendEpoch, bodySha256: bodySha256.slice(0, 12), dispatchToken });
      return { dispatchToken };
    },
    noteDashboardCreateAnswer(token, { sendEpoch, dispatchToken }) {
      note('noteDashboardCreateAnswer', { token, sendEpoch, dispatchToken });
    },
    snapshot() {
      const units = [...groups.values()].map((g) => ({ family: g.family, key: g.key, group: clone(g.committed), attempt: clone(g.pending), effects: clone(g.effects), invalid: false }));
      note('snapshot');
      return { units: () => units };
    },
    // Seeds a committed group as an earlier run left it (a scenario's starting state); not a store call.
    seed(family, key, committed) { slot(family, key).committed = clone(committed); },
    // The publication barrier's members the contract calls, traced the same way.
    registerKnown(scopes, ids) { note('registerKnown', { scopes: scopes.length, ids }); },
    hold(token, scopes, ids, why) { note('hold', { token, ids, why }); },
    release(token) { note('release', { token }); },
    quarantine(scopes, ids, why) { note('quarantine', { ids, why }); },
    blockScope(scope, why) { note('blockScope', { scope, why }); },
  };
  return store;
}

module.exports = { createMemoryManagedStore };
