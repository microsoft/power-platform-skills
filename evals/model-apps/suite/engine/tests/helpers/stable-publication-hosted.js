'use strict';
// Runs the stable creates' publication scenarios (stable-publication-vectors.js) on the engine's own modules inside the bare-V8 realm
// (helpers/hosted-realm.js), each handed the managed feature contract as a port: the engine's own instance of the contract, made
// as a host without Node makes it (managed-contract-hosted.js hostedContract: in-memory receipts, the hosted clock and entropy, a
// url parse handed in from the test). One instance serves the publisher and the recovery, as one instance serves a Node run.
//   publisher        engine/managed/managed-scope-publisher.js over that contract: a view's table routed, read, published once
//                    and confirmed; a refused PublishXml and the halt it makes; a wiring with a part missing; no store;
//   recovery         engine/managed/view-publication-recovery.js over that contract: a lost view publish proved, unproved, unreadable;
//   publisherEdges, recoveryEdges  the same modules' edge scenarios (stable-publication-vectors.js publisherEdgeAnswers, recoveryEdgeAnswers);
//   intents, bytes   engine/managed/stable-create-facts.js: the catalog intents a stable create starts from and the completion
//                    bound of its change, for the keys the test hands in (`cases`, as the record holds them).
const { managedScopePublisher } = require('../../../../../../plugins/model-apps/engine/managed/managed-scope-publisher.js');
const { viewPublicationRecovery } = require('../../../../../../plugins/model-apps/engine/managed/view-publication-recovery.js');
const { stableIntents, SHIPPED_KINDS, PROOF_SCHEMA, FAMILY, completionBytesFor } = require('../../../../../../plugins/model-apps/engine/managed/stable-create-facts.js');
const { hostedContract } = require('./managed-contract-hosted.js');
const V = require('./stable-publication-vectors.js');

// `parse(text)` → the url-facts of an absolute URL, or null (helpers/node-url-facts.js, handed in by the test through realm-copy).
async function hostedStablePublication(parse, cases) {
  const contract = hostedContract(parse);
  const publisher = managedScopePublisher({ contract });
  const recovery = viewPublicationRecovery({ contract });
  const parts = { view: FAMILY.view.mod.PARTS, chart: FAMILY.chart.mod.PARTS };
  return {
    publisher: await V.publisherAnswers(publisher),
    recovery: await V.recoveryAnswers({ ...publisher, ...recovery }),
    intents: V.intentAnswers({ stableIntents, SHIPPED_KINDS, PROOF_SCHEMA }),
    parts,
    bytes: cases.map((c) => completionBytesFor(c.kind, c.key, c.table, c.app === '<undefined>' ? undefined : c.app, parts[c.parts])),
    publisherEdges: await V.publisherEdgeAnswers(publisher),
    recoveryEdges: await V.recoveryEdgeAnswers({ ...publisher, ...recovery }),
  };
}

module.exports = { hostedStablePublication };
