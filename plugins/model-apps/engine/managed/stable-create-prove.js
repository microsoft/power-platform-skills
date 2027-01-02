'use strict';
// The proof of one stable view or chart attempt (creates-stable-build.js `settle` and `recoverUndeclared`), cut from that file so
// each stays within the size budget. Pure: the SDK reads, the binding store and the binding store's facts are what it is handed.
//   proverFor({ sdk, store, bindings }, { kind, key, label, client, scope }) -> async ({ expected, applied }) -> the proof
//     bindings()  the managed binding store's facts (CODES, rootCreateAcknowledged), asked for once per prover, as the build
//                 read them from managed-bindings.js where it made one.

const { normalizeGuid, projectionBaseline } = require('../contract/declared-reconcile.js');
const { FAMILY, PROOF_SCHEMA, committedRecord } = require('./stable-create-facts.js');
const { diagnosticText } = require('../contract/token-shapes.js');
const { familiesOf } = require('../support/sdk-families.js'); // the SDK's members where the SDK places them

const coded = (code, message, extra) => Object.assign(new Error(message), { code }, extra || {});
// One view or chart attempt's proof: a fresh read must hold exactly the projection the attempt expected; then both layers are read
// (shared reader) and the group owes its table's publish of the saved one (paid via publishManagedScope), except a chart already live
// as saved: `not-needed` (a 404 never equals). Shared by `settle` and `recoverUndeclared`: both prove by the one recorded expectation.
// A create a look found exactly as it was sent, and a row taken over as it was shown (`takeOver`, where nothing was sent for it), are compared again in that very read of the
// saved layer, so what is owed a publish is the row that was compared (sent-creates.js exactRead).
function proverFor({ sdk, store, bindings }, { kind, key, label, client, scope, takeOver = null, unsent = () => false }) {
  const { CODES, rootCreateAcknowledged } = bindings();
  const { readSavedQueryLayers } = require('./savedquery-published.js');
  const fam = FAMILY[kind];
  return async ({ expected, applied: sent }) => {
    const id = normalizeGuid(expected.rootId);
    let fresh;
    try {
      await familiesOf(sdk).session.fetchArtifact(kind, id, { overwrite: true });
      fresh = await familiesOf(sdk).session.getArtifact(kind, id);
    } catch (err) {
      throw coded(CODES.completion, `${label}: ${id} could not be read back to prove the change (${diagnosticText((err && err.message) || err).slice(0, 200)}); it stays pending and its table is not published`, { cause: err });
    }
    const live = fresh ? fam.mod.liveFull(fresh) : null;
    const baseline = live ? projectionBaseline(live) : null;
    if (!baseline || baseline.intentSha256 !== expected.sentProjectionSha256) {
      if ((store.readGroup(kind, key).pending || {}).foundRow) throw coded(CODES.completion, `${label}: ${require('./sent-creates.js').CHANGED_SINCE}`);
      throw coded(CODES.completion, `${label}: the ${kind} ${id} does not hold what its recorded change expected; it stays pending and its table is not published. Run the build again with the declaration that change was made for (it is then proved and committed), or restore the ${kind} on the service to that content`);
    }
    const g = store.readGroup(kind, key);
    const S = g.pending && (g.pending.foundRow || g.pending.replaced) ? require('./sent-creates.js') : null;
    const exact = S && (S.exactCreate(client, g.pending) || (takeOver && unsent() ? S.exactRead(client, g.pending, takeOver.names, takeOver.matches) : null));
    const layers = await readSavedQueryLayers(kind, exact ? exact.client : client, { root: { id } });
    if (exact && !exact.same()) throw coded(CODES.completion, `${label}: ${S.CHANGED_SINCE}`);
    const rec = committedRecord(g.committed, kind, key);
    // Own-create evidence only: this run's acknowledged create, or the attempt's durable create acknowledgement
    // (rootCreateAcknowledged reads the attempt and its saved observation, and never counts an edit's).
    const ack = (sent && sent.created === true) || (!!g.pending && rootCreateAcknowledged(g.pending));
    const env = store.snapshot().envelope;
    return {
      acknowledgedRoot: ack,
      records: [{ formatVersion: 1, appUniqueName: env.appUniqueName, environmentFingerprint: env.environmentFingerprint, kind, key, id, origin: rec ? rec.origin : ack ? 'created' : 'adopted', intentSha256: baseline.intentSha256, partsSha256: { ...baseline.partsSha256 } }],
      proof: { savedSha256: baseline.intentSha256, semanticSha256: baseline.intentSha256, preservationSha256: expected.preservationSha256, expectedChildrenSha256: null },
      consumerState: { baseline: { intentSha256: baseline.intentSha256 } },
      publication: { scope, state: kind === 'chart' && layers.publishedSha256 === layers.savedSha256 ? 'not-needed' : 'owed', desiredSha256: layers.savedSha256, dispatchToken: null },
      proofSchema: PROOF_SCHEMA[kind],
    };
  };
}

module.exports = { proverFor };
