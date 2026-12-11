// `newId` is the host's entropy (scripts/host/node/ports.js `entropy.uuid` in Node, through the binding scripts/host/creates-passthrough.js):
'use strict';
// The create port every feature helper sends its creates through (its Node binding, which supplies the id source, is
// scripts/host/creates-passthrough.js):
//   creates.run({ kind, key, identity, childKeys }, execute)
// (field-security.js's applyFieldSecurity is the first caller; the build hands the port to the engine as `opts.creates`).
//
// This implementation is a PLAIN PASS-THROUGH, and deliberately nothing more:
//   - it mints the ids the caller asks for before the create is sent — one root id, and one per `childKeys` entry — so a create the
//     SDK accepts a client-minted id for (a field security profile and its permissions, as one deep insert) carries them;
//   - it calls `execute` exactly once, and answers `{ outcome, id, childIds, ids: { id, childIds }, result }`: 'created' — unless the
//     SDK's push facts behind `result` say otherwise (answerOf below: an adopted or unchanged row is 'matched', a refusal 'refused',
//     anything in doubt 'unknown'). The vendored bundle answers no facts, so there it is always 'created';
//   - it keeps no journal, adopts nothing, and never sends a create again. An error from `execute` (including an answer that was
//     lost, so the create's outcome is unknown) is rethrown as the same object, so the build's existing halt and retry policy treats
//     it exactly as it treats any other create (retry-policy.js).
// It therefore gives NO fence: ids are minted afresh on every run, so a whole-build retry after a lost answer to a create can create a
// second row of the same name — the same known limit every other create in the build has (plugins/model-apps/AGENTS.md).
//
// Seam: a durable port (one that records intent before `execute`, resolves an earlier unknown attempt by its reserved id, and can
// answer `outcome: 'unknown'`) is meant to plug in behind this same call shape. Callers already treat any outcome other than
// 'created' as unknown, so they need no change when it does.

const { pushFactsOf, neverResend, createdEvidence, wroteNothing, mayHaveWritten } = require('../support/push-facts.js');
const { requirePorts } = require('../support/required-ports.js');

// `newId` is the host's entropy (scripts/host/node/ports.js `entropy.uuid` in Node, through the binding scripts/host/creates-passthrough.js):
// this module takes no id source of its own, so a host that composes it without one is refused by name (PORT_MISSING) before any create.
// The ports are checked before they are read, so a caller that hands in none (undefined, null) is refused by name as well.
function createPassthroughCreates(ports) {
  requirePorts('createPassthroughCreates', ports, { newId: null });
  const { newId } = ports;
  return {
    async run(request, execute) {
      const { kind, key, childKeys = [] } = request || {};
      if (typeof kind !== 'string' || !kind) throw new TypeError('creates.run: kind must be a non-empty string');
      if (typeof key !== 'string' || !key) throw new TypeError('creates.run: key must be a non-empty string');
      if (!Array.isArray(childKeys) || childKeys.some((k) => typeof k !== 'string' || !k)) throw new TypeError('creates.run: childKeys must be an array of non-empty strings');
      if (new Set(childKeys).size !== childKeys.length) throw new TypeError('creates.run: childKeys must be unique');
      if (typeof execute !== 'function') throw new TypeError('creates.run: execute must be a function');
      const id = newId();
      const childIds = Object.fromEntries(childKeys.map((k) => [k, newId()]));
      // Exactly once, and never inside a catch: whatever execute throws reaches the caller unchanged.
      const result = await execute({ id, childIds });
      return { ...answerOf(result, id), childIds, ids: { id, childIds }, result };
    },
  };
}

// The facts of the completed push behind `result` — the SDK's own row, or the checked push (declared-reconcile.js pushChecked) that
// carries it as `sdkResult` or its failure — or null: the vendored bundle answers none, and nothing changes there.
const own = (value, key) => {
  if (value === null || typeof value !== 'object') return undefined;
  const d = Object.getOwnPropertyDescriptor(value, key);
  return d && Object.prototype.hasOwnProperty.call(d, 'value') ? d.value : undefined;
};
const factsBehind = (result) => pushFactsOf(result) || pushFactsOf(own(result, 'sdkResult')) || pushFactsOf(own(result, 'failure'));

// What the create made, read from those facts only — never from the branch that chose to create: a completed save is a create; an
// adopted or unchanged row wrote nothing, so it is the row found at the id the facts name (`matched`, evidence 'native-match', which
// createThroughPort binds as adopted, never as created — so it gets no created row's origin or removal authority); a refusal that
// wrote nothing is refused; anything else — a partial push even when its first write committed and was recorded, an unknown one, a
// write the workspace did not record — is unknown. Every answer carries the id the facts name and never one minted here: a minted id
// is only what was sent, not where a row is (a command bar's is its table's name). Without facts, execute returning is 'created' at
// the minted id, as it always was.
function answerOf(result, minted) {
  const facts = factsBehind(result);
  if (!facts) return { outcome: 'created', id: minted };
  const at = typeof facts.id === 'string' && facts.id ? facts.id : undefined;
  const final = neverResend(result) || neverResend(own(result, 'sdkResult')) || neverResend(own(result, 'failure'));
  if (createdEvidence(facts) && !final && at) return { outcome: 'created', id: at };
  if (wroteNothing(facts) && !final && at) return { outcome: 'matched', evidence: 'native-match', id: at };
  if (['refused', 'failed', 'notAttempted'].includes(facts.outcome) && !mayHaveWritten(result) && !mayHaveWritten(own(result, 'sdkResult'))) return { outcome: 'refused', id: at };
  return { outcome: 'unknown', id: at };
}

// Whether `creates` protects `kind`. A wiring site asks through this, never through `creates.protects` directly: the port the build
// constructs without createIdentity is the one above, which has only `run`, and a test may inject any `{ run }` double — neither
// protects anything, and a direct call would throw on every such build. Lives here, not in the stable port's module, so a default
// build can call it without loading any of the identity modules.
function portProtects(creates, kind) {
  return Boolean(creates && typeof creates.protects === 'function' && creates.protects(kind));
}

// The ids a protected create would be sent with (creates-port.js identityFor), or null for a kind the port does not protect. A port
// that protects a kind but cannot name its ids is refused, so a protected create never falls back to a name lookup unnoticed.
function portIdentityFor(creates, kind, key) {
  if (!portProtects(creates, kind)) return null;
  if (typeof creates.identityFor !== 'function') throw new TypeError(`creates port: it protects '${kind}' but has no identityFor`);
  return creates.identityFor(kind, key);
}

module.exports = { createPassthroughCreates, portProtects, portIdentityFor };
