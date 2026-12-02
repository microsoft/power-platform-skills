'use strict';
// The managed settlements a run host without the Node library bindings hands the writer's parts (engine/ports/writer.js
// WRITER_DEFAULTS: managedContract, formSettlement, workflowSettlement), all made over ONE managed feature contract and ONE workflow
// effect kit, both made from the run's own ports — so the contract's halt-once memory and confirmation table, and the effect
// context's gate, are this run host's, never another's and never a second of its own.
//
//   createRunSettlements({ clock, entropy, url, hash, redact, ambient? }) -> { managedContract, formSettlement, workflowSettlement,
//                                                                              effectGates, made() }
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
//     effectGates { createRunWorkflowEffectGate({ store }) }: the store gate of this run host's ONE kit, for its transport
//               (engine/transport/run-transport.js `effectGates`), which then screens the run's workflow writes with this kit and
//               makes none of its own
//     made()    { contract, workflowEffectContext } once the contract is made (a settlement member's first call), else null —
//               also while only a gate has made the kit and the effect context: the instances themselves, for a proof that counts them
//
// Lazy, as every default is: nothing is made when this is called. Its ports are taken here, once (engine/support/required-ports.js
// takePorts: a missing one, or a getter that throws, is refused by name, PORT_MISSING, before anything is made), and only what was
// taken is called later. The first gate makes the kit and the effect context, once; the first call of any settlement member makes
// them, if no gate did, and the contract, once; every member after that is a function of those same instances. A build that settles
// nothing and screens nothing makes none.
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
const { PORT_MISSING, takePorts } = require('../support/required-ports.js');
const { createCancelController } = require('../ports/cancel.js');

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
  // An `ambient` the host does not name is the default; one it names must be whole. `in` reads no getter, so the port is still read
  // once, by takePorts; a host whose `in` throws (a revoked Proxy) is read as naming it, and the take then refuses it by name.
  const names = (key) => { try { return host !== null && typeof host === 'object' && key in host; } catch { return true; } };
  const ports = takePorts('createRunSettlements', host, {
    clock: ['sleep'], entropy: ['bytes'], url: ['parse'], hash: ['sha256Hex'], redact: null, ...(names('ambient') ? { ambient: ['open'] } : {}),
  });
  const { clock, entropy, url, hash, redact } = ports;
  const ambient = ports.ambient || NO_AMBIENT;

  const newToken = () => uuidV4FromBytes(entropy.bytes(16));
  const bytesText = (bytes) => decodeUtf8(bytes, UTF8_MODES.REPLACE);
  const sha256Hex = (data) => hash.sha256Hex(data);
  let effects = null;
  const effectsOf = () => {
    if (effects) return effects;
    const kit = effectGate.createWorkflowEffectKit({
      sha256Hex,
      newToken,
      // The text of a body as a run transport's own kit read it (engine/transport/run-transport.js, before it took this one): a text
      // as it came, no body as no text, a view of bytes from any realm (a hosted run's buffers are not this realm's Uint8Array) as
      // its text, and any other value refused by the decoder (SUPPORT_NOT_BYTES) — the client only ever hands a text or bytes.
      decodeText: (raw) => (typeof raw === 'string' ? raw : raw === null || raw === undefined ? '' : bytesText(raw) || ''),
      pathnameOf: (text) => { const facts = url.parse(String(text), PATH_BASE); return facts ? facts.pathname : null; },
    });
    effects = Object.freeze({ kit, workflowEffectContext: effectContext.createWorkflowEffectContext({ kit, ambient: ambient.open() }) });
    return effects;
  };

  let made = null;
  const instances = () => {
    if (made) return made;
    const contract = contractModule.createManagedFeatureContract({
      // A slot of its own per observer (the contract asks once per createAttemptSendObserver), as the Node host makes a new store
      // per observer (lib/managed-feature-contract.js receiptStore).
      receiptStore: () => ambient.open(),
      defaultTransport() { throw Object.assign(new Error('a run host hands every send observer its own transport'), { code: PORT_MISSING }); },
      // The clock port's sleep as the port declares it (engine/ports/clock.js: `sleep(ms, { cancel })`). Nothing cancels a settle
      // wait — the Node host's timer could not be cleared either — so each takes a signal of its own that is never cancelled
      // (engine/build/writer/pages-shared-scan.js). It answers undefined, as the Node host's wait does, not the clock's outcome.
      sleep: (ms) => Promise.resolve(clock.sleep(ms, { cancel: createCancelController().signal })).then(() => undefined),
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
    const { kit, workflowEffectContext } = effectsOf();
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
    // The kit's store gate with no ambient fallback, as the context makes it (createRunWorkflowEffectGate): what the transport's own
    // kit made (`createWorkflowEffectGate({ store })`).
    effectGates: Object.freeze({ createRunWorkflowEffectGate: (options) => effectsOf().workflowEffectContext.createRunWorkflowEffectGate(options) }),
    // Null until the contract is made: a gate alone makes the kit and the effect context, not the contract.
    made: () => (made ? Object.freeze({ contract: made.contract, workflowEffectContext: made.workflowEffectContext }) : null),
  });
}

module.exports = { createRunSettlements };
