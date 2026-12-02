'use strict';
// The managed settlements a run host without the Node library bindings hands the writer's parts (engine/ports/writer.js
// WRITER_DEFAULTS: managedContract, formSettlement, workflowSettlement), all made over ONE managed feature contract and ONE workflow
// effect kit, both made from the run's own ports — so the contract's halt-once memory and confirmation table, and the effect
// context's gate, are this run host's, never another's and never a second of its own.
//
//   createRunSettlements({ clock, entropy, url, hash, redact, ambient? }) -> { managedContract, formSettlement, workflowSettlement,
//                                                                              made() }
//     clock     { sleep(ms) }          the wait between a publish's read-backs (the contract's `sleep`)
//     entropy   { bytes(n) }           a dispatch token none was handed: a lowercase v4 UUID, as the Node host mints one
//     url       { parse(text, base?) } a request's path (the effect kit) and an answer's absolute URL (the answer rules)
//     hash      { sha256Hex(data) }    the effect kit's body hashes and the answer rules'
//     redact    (text) -> text         the host's output redaction, which the declaration check words its refusals through
//     ambient   { open() }           async contexts, when the host has them: each `open()` answers a NEW slot { read(), run(value, fn) }
//               of its own (as `new AsyncLocalStorage()` does), one per send observer's create receipts and one for the run host's
//               workflow effect — never a shared slot, so no observer reads another's receipt and no run host another's effect.
//               None by default: every slot's `read` answers nothing and its `run` refuses (RUN_SCOPE_MISSING), so a run carries
//               its receipt and its effect on the requests it sends
//     made()    { contract, workflowEffectContext } once made, else null: the instances themselves, for the host's transport (it
//               screens the run's workflow writes with this context's gate) and for a proof that counts them
//
// Lazy, as every default is: nothing is made when this is called. The first call of any member makes the contract, the kit and the
// effect context, once; every member after that is a function of those same instances. A build that settles nothing makes none.
// The Node host does not use this: it hands the library bindings' single process-wide instances (scripts/lib/sdk-build.js
// nodeWriterDefaults), so a test's replacement of a library export is still reached there.

// Each factory is reached through its module object when the instances are made, not taken at load, so a proof can stand a recorder
// in for one and see what each member is handed.
const contractModule = require('../managed/managed-feature-contract.js');
const effectGate = require('../context/workflow-effect-gate.js');
const effectContext = require('../managed/workflow-effect-context.js');
const { createDashboardCreateAnswers } = require('../managed/dashboard-create-answers.js');
const { declarationChecker } = require('../managed/binding-facts.js');
const publisherModule = require('../managed/managed-scope-publisher.js');
const formModule = require('../features/forms/form-layout-reconcile.js');
const driveModule = require('../features/process-flows/workflow-drive.js');
const ruleModule = require('../features/process-flows/rule-settlement.js');
const bpfModule = require('../features/process-flows/bpf-settlement.js');
const { decodeUtf8, UTF8_MODES } = require('../support/utf8.js');
const { uuidV4FromBytes } = require('../ports/entropy.js');
const { PORT_MISSING } = require('../support/required-ports.js');

// The effect kit reads a request's path against a fixed base, as the Node host's kit does (scripts/lib/workflow-effect-context.js
// pathnameOf): a relative path and an absolute one of the same row read alike, and only the path is ever compared.
const PATH_BASE = 'https://contoso.crm.dynamics.com';

const NO_SLOT = Object.freeze({
  read: () => undefined,
  run() {
    throw Object.assign(new Error('run scope missing: this host has no async context, so a gate cannot open an ambient scope; the run must send through a scoped view that carries its facets'), { code: 'RUN_SCOPE_MISSING' });
  },
});
const NO_AMBIENT = Object.freeze({ open: () => NO_SLOT });

function createRunSettlements(host) {
  const { clock, entropy, url, hash, redact, ambient = NO_AMBIENT } = host || {};
  const missing = [['clock.sleep', clock && clock.sleep], ['entropy.bytes', entropy && entropy.bytes], ['url.parse', url && url.parse],
    ['hash.sha256Hex', hash && hash.sha256Hex], ['redact', redact], ['ambient.open', ambient && ambient.open]]
    .filter(([, fn]) => typeof fn !== 'function').map(([name]) => name);
  if (missing.length) throw Object.assign(new TypeError(`createRunSettlements: the host must supply ${missing.join(', ')}`), { code: PORT_MISSING, ports: Object.freeze(missing) });

  let made = null;
  const instances = () => {
    if (made) return made;
    const newToken = () => uuidV4FromBytes(entropy.bytes(16));
    const bytesText = (bytes) => decodeUtf8(bytes, UTF8_MODES.REPLACE);
    const sha256Hex = (data) => hash.sha256Hex(data);
    const contract = contractModule.createManagedFeatureContract({
      // A slot of its own per observer (the contract asks once per createAttemptSendObserver), as the Node host makes a new store
      // per observer (lib/managed-feature-contract.js receiptStore).
      receiptStore: () => ambient.open(),
      defaultTransport() { throw Object.assign(new Error('a run host hands every send observer its own transport'), { code: PORT_MISSING }); },
      sleep: (ms) => Promise.resolve(clock.sleep(ms)).then(() => undefined),
      newToken,
      workflowEffect: { withWorkflowEffectView: effectContext.withWorkflowEffectView },
      checkDeclaration: declarationChecker(redact),
      answers: createDashboardCreateAnswers({
        sha256Hex,
        bytesText,
        absolutePathname: (text) => {
          const facts = url.parse(String(text));
          if (!facts) throw new TypeError('not an absolute URL');
          return facts.pathname;
        },
      }),
    });
    const kit = effectGate.createWorkflowEffectKit({
      sha256Hex,
      newToken,
      decodeText: (raw) => (raw instanceof Uint8Array ? bytesText(raw) : String(raw)),
      pathnameOf: (text) => { const facts = url.parse(String(text), PATH_BASE); return facts ? facts.pathname : null; },
    });
    const workflowEffectContext = effectContext.createWorkflowEffectContext({ kit, ambient: ambient.open() });
    const workflowEffect = { withWorkflowEffectView: effectContext.withWorkflowEffectView, requestBodySha256: kit.requestBodySha256 };
    // ONE drive for both settlements, as the Node host shares its one driver (lib/rule-settlement.js, lib/bpf-settlement.js).
    const drive = driveModule.createWorkflowDrive({ contract, workflowEffect, url });
    made = Object.freeze({
      contract,
      workflowEffectContext,
      publisher: publisherModule.managedScopePublisher({ contract }),
      form: formModule.createFormLayoutSettlement(contract),
      rule: ruleModule.createRuleSettlement({ contract, workflowEffect, drive, url }),
      bpf: bpfModule.createBpfSettlement({ contract, workflowEffect, drive }),
    });
    return made;
  };
  // A member hands its settlement EVERY argument it is called with, as many as it was given (a part passes the lease's bound runner
  // second: engine/build/writer/business-rules.js), and calls it as the part's own call of the library export did: a bare function
  // (`this` undefined) where the part destructured it, a method of its instance where the part called it on its module
  // (`require('../managed-scope-publisher.js').createManagedTablePublisher(...)`).
  const bare = (of, name) => function forwarded(...args) { const settle = of()[name]; return settle(...args); };
  const method = (of, name) => function forwarded(...args) { return of()[name](...args); };

  return Object.freeze({
    managedContract: Object.freeze({
      confirmUncertainPublication: bare(() => instances().contract, 'confirmUncertainPublication'),
      createManagedTablePublisher: method(() => instances().publisher, 'createManagedTablePublisher'),
    }),
    formSettlement: Object.freeze({ reconcileDeclaredForm: bare(() => instances().form, 'reconcileDeclaredForm') }),
    workflowSettlement: Object.freeze({
      settleDeclaredRule: bare(() => instances().rule, 'settleDeclaredRule'),
      settleDeclaredBpf: bare(() => instances().bpf, 'settleDeclaredBpf'),
    }),
    made: () => (made ? Object.freeze({ contract: made.contract, workflowEffectContext: made.workflowEffectContext }) : null),
  });
}

module.exports = { createRunSettlements };
