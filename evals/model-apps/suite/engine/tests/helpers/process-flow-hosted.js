'use strict';
// Builds the declared rule and process flow settlements from the engine's own factories (engine/features/process-flows) inside the
// bare-V8 realm (helpers/hosted-realm.js), handed what a host without Node hands them, and answers process-flow-vectors.js on them.
//   contract        the engine's managed feature contract (engine/managed/managed-feature-contract.js) over in-memory receipts
//                   with no async context, the hosted clock and entropy, the engine's own withWorkflowEffectView, a declaration
//                   check with the host's redaction and the answer rules over the engine's SHA-256 and UTF-8;
//   workflowEffect  withWorkflowEffectView, and requestBodySha256 from the engine's workflow effect kit
//                   (engine/context/workflow-effect-gate.js createWorkflowEffectKit) over the same SHA-256 and UTF-8;
//   url             `{ parse }`, handed in by the test (helpers/node-url-facts.js), since the realm has no URL.
// ONE drive is made and handed to both settlements, as the Node host shares its one driver.
const { createManagedFeatureContract } = require('../../../../../../plugins/model-apps/engine/managed/managed-feature-contract.js');
const { createDashboardCreateAnswers } = require('../../../../../../plugins/model-apps/engine/managed/dashboard-create-answers.js');
const { withWorkflowEffectView } = require('../../../../../../plugins/model-apps/engine/managed/workflow-effect-context.js');
const { createWorkflowEffectKit } = require('../../../../../../plugins/model-apps/engine/context/workflow-effect-gate.js');
const { declarationChecker } = require('../../../../../../plugins/model-apps/engine/managed/binding-facts.js');
const { sha256Hex } = require('../../../../../../plugins/model-apps/engine/support/sha256.js');
const { decodeUtf8, UTF8_MODES } = require('../../../../../../plugins/model-apps/engine/support/utf8.js');
const { uuidV4FromBytes } = require('../../../../../../plugins/model-apps/engine/ports/entropy.js');
const { HTTP_SEND_HISTORY } = require('../../../../../../plugins/model-apps/engine/transport/http-client.js');
const { createIntentCatalog } = require('../../../../../../plugins/model-apps/engine/contract/creates-catalog.js');
const { createWorkflowDrive, completionBytesFor } = require('../../../../../../plugins/model-apps/engine/features/process-flows/workflow-drive.js');
const { createRuleSettlement } = require('../../../../../../plugins/model-apps/engine/features/process-flows/rule-settlement.js');
const { createBpfSettlement } = require('../../../../../../plugins/model-apps/engine/features/process-flows/bpf-settlement.js');
const { createHostedClock, createHostedEntropy } = require('./hosted-ports.js');
const { createMemoryManagedStore } = require('./memory-managed-store.js');
const V = require('./process-flow-vectors.js');

const noAmbientReceipts = () => ({
  read: () => undefined,
  run() {
    throw Object.assign(new Error('run scope missing: this host has no async context'), { code: 'RUN_SCOPE_MISSING' });
  },
});

function hostedSettlements(parse) {
  const clock = createHostedClock();
  const entropy = createHostedEntropy();
  const newToken = () => uuidV4FromBytes(entropy.port.bytes(16));
  const bytesText = (bytes) => decodeUtf8(bytes, UTF8_MODES.REPLACE);
  // The library kit reads a request's path against a fixed base (scripts/host/workflow-effect-context.js pathnameOf), so a
  // relative path is read the same way here; the answer rules read only absolute URLs (as managed-contract-hosted.js does).
  const pathnameOf = (text) => {
    const facts = parse(String(text), 'https://contoso.crm.dynamics.com');
    return facts ? facts.pathname : null;
  };
  const absolutePathname = (text) => {
    const facts = parse(String(text));
    if (!facts) throw new TypeError('not an absolute URL');
    return facts.pathname;
  };
  const contract = createManagedFeatureContract({
    receiptStore: noAmbientReceipts,
    defaultTransport() { throw Object.assign(new Error('a hosted scenario hands its own transport'), { code: 'PORT_MISSING' }); },
    sleep: (ms) => clock.port.sleep(ms).then(() => undefined),
    newToken,
    workflowEffect: { withWorkflowEffectView },
    checkDeclaration: declarationChecker((text) => String(text)),
    answers: createDashboardCreateAnswers({ sha256Hex, bytesText, absolutePathname }),
  });
  const kit = createWorkflowEffectKit({ sha256Hex, newToken, decodeText: (raw) => (raw instanceof Uint8Array ? bytesText(raw) : String(raw)), pathnameOf });
  const workflowEffect = { withWorkflowEffectView, requestBodySha256: kit.requestBodySha256 };
  const url = { parse };
  const drive = createWorkflowDrive({ contract, workflowEffect, url });
  const rule = createRuleSettlement({ contract, workflowEffect, drive, url });
  const bpf = createBpfSettlement({ contract, workflowEffect, drive });
  return { rule, bpf, contract, workflowEffect, url };
}

// `parse(text)` → the url-facts of an absolute URL, or null (helpers/node-url-facts.js, handed in through realm-copy).
async function hostedAnswers(parse) {
  const { rule, bpf, contract, workflowEffect, url } = hostedSettlements(parse);
  return {
    pure: V.pureAnswers({ completionBytesFor, isAvailabilityRefusal: rule.isAvailabilityRefusal, HTTP_SEND_HISTORY }),
    settle: await V.settleAnswers({ settleDeclaredRule: rule.settleDeclaredRule, settleDeclaredBpf: bpf.settleDeclaredBpf, createIntentCatalog, createMemoryManagedStore }),
    handIns: await V.handInAnswers({ createWorkflowDrive, createRuleSettlement, createBpfSettlement, contract, workflowEffect, url }),
  };
}

module.exports = { hostedAnswers };
