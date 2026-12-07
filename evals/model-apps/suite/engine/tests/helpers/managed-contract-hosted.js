'use strict';
// Runs the managed feature contract's scenarios (managed-contract-vectors.js) on the engine's own instance of the contract inside
// the bare-V8 realm (helpers/hosted-realm.js), handed what a host without Node hands it (engine/managed/managed-feature-contract.js,
// the head of the file):
//   receiptStore      a store with no async context: `read` answers undefined and `run` refuses (RUN_SCOPE_MISSING), as
//                     every host's does (engine/context/run-scope-gates.js NO_AMBIENT_SLOT), so a run carries its receipt on its requests;
//   defaultTransport  none: every scenario hands the observer its memory transport, so asking for the default is a scenario's mistake;
//   sleep, newToken   the hosted clock's timer and a v4 UUID from the hosted entropy's bytes;
//   workflowEffect    the engine's own withWorkflowEffectView (engine/managed/workflow-effect-context.js);
//   checkDeclaration  the declaration check bound to a redaction that hides V.TOKEN, a host's own;
//   answers           the answer rules over the engine's SHA-256, UTF-8 decoding and the host's url parse (`parse`, handed in
//                     from the test as helpers/node-url-facts.js answers it, since the realm has no URL); which bodies are bytes
//                     the rules decide themselves (any Uint8Array), as they do on Node.
const { createManagedFeatureContract } = require('../../../../../../plugins/model-apps/engine/managed/managed-feature-contract.js');
const { createDashboardCreateAnswers } = require('../../../../../../plugins/model-apps/engine/managed/dashboard-create-answers.js');
const { withWorkflowEffectView } = require('../../../../../../plugins/model-apps/engine/managed/workflow-effect-context.js');
const { declarationChecker } = require('../../../../../../plugins/model-apps/engine/managed/binding-facts.js');
const { sha256Hex } = require('../../../../../../plugins/model-apps/engine/support/sha256.js');
const { decodeUtf8, UTF8_MODES } = require('../../../../../../plugins/model-apps/engine/support/utf8.js');
const { uuidV4FromBytes } = require('../../../../../../plugins/model-apps/engine/ports/entropy.js');
const { createHostedClock, createHostedEntropy } = require('./hosted-ports.js');
const { createMemoryManagedStore } = require('./memory-managed-store.js');
const V = require('./managed-contract-vectors.js');

const TOKEN = 'hosted-secret-token';
const redactToken = (text) => String(text).split(TOKEN).join('[redacted]');

const noAmbientReceipts = () => ({
  read: () => undefined,
  run() {
    throw Object.assign(new Error('run scope missing: this host has no async context, so a gate cannot open an ambient scope; the run must send through a scoped view that carries its facets'), { code: 'RUN_SCOPE_MISSING' });
  },
});

function hostedContract(parse, clock = createHostedClock()) {
  const entropy = createHostedEntropy();
  const absolutePathname = (text) => {
    const facts = parse(String(text));
    if (!facts) throw new TypeError('not an absolute URL');
    return facts.pathname;
  };
  const answers = createDashboardCreateAnswers({
    sha256Hex,
    bytesText: (bytes) => decodeUtf8(bytes, UTF8_MODES.REPLACE),
    absolutePathname,
  });
  return createManagedFeatureContract({
    receiptStore: noAmbientReceipts,
    defaultTransport() { throw Object.assign(new Error('a hosted scenario hands its observer a transport'), { code: 'PORT_MISSING' }); },
    sleep: (ms) => clock.port.sleep(ms).then(() => undefined),
    newToken: () => uuidV4FromBytes(entropy.port.bytes(16)),
    workflowEffect: { withWorkflowEffectView },
    checkDeclaration: declarationChecker(redactToken),
    answers,
  });
}

// `parse(text)` → the url-facts of an absolute URL, or null (helpers/node-url-facts.js, handed in by the test through realm-copy).
async function hostedAnswers(parse) {
  const M = hostedContract(parse);
  const answers = await V.contractAnswers(M);
  // The ambient receipt is the one thing this host cannot open: refused before anything is sent or recorded.
  let ambient;
  try {
    const observer = M.createAttemptSendObserver();
    observer.wrap(async () => { throw new Error('nothing is sent'); });
    observer.withDashboardCreateReceipt({ store: createMemoryManagedStore(), token: 'attempt-9', sendEpoch: 1, rootId: V.DASH, bodySha256: 'f'.repeat(64) }, () => 'ran');
    ambient = 'opened';
  } catch (e) {
    ambient = e.code || e.name;
  }
  return { contract: answers, ambient };
}

// The plain-Uint8Array receipt and answers (V.bytesAnswers) on this host, to be compared with Node's.
const hostedBytes = (parse) => V.bytesAnswers(hostedContract(parse));

// The publication, confirmation, settle wait and workflow effect scenarios (V.publicationAnswers, V.workflowEffectAnswers) on this
// host: the wait with no sleep of the caller's is the hosted clock's timer, so the scenario moves that clock past it.
async function hostedCoverage(parse) {
  const clock = createHostedClock();
  const M = hostedContract(parse, clock);
  return { publication: await V.publicationAnswers(M, (ms) => clock.advance(ms)), workflowEffect: await V.workflowEffectAnswers(M) };
}

// `hostedContract` is also the contract instance other bare-V8 proofs hand in to an engine module that takes it as a port
// (helpers/stable-publication-hosted.js, helpers/form-layout-hosted.js, helpers/dashboard-hosted.js).
module.exports = { hostedContract, hostedAnswers, hostedBytes, hostedCoverage };
