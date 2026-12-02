'use strict';
// Scenarios of the declared business rule and process flow settlements (engine/features/process-flows), run on Node through the
// library bindings and in the bare-V8 realm through the engine's own factories (helpers/process-flow-hosted.js), so the two
// can be compared. Plain data and closures only: this file is loaded in the realm as well, so it requires nothing.
//
// Each settlement runs over an in-memory managed store (memory-managed-store.js, given the envelope the settlements read the app
// and environment from) and a scripted SDK: every member it is asked for is logged with its arguments, and one the scenario does
// not script throws. So a scenario shows, for both hosts, the decision the settlement makes from what it reads (create, refuse a
// row it does not own, adopt with approval, refuse a local copy it cannot compare), the SDK calls in order, the store calls that
// decision makes and the halt it ends in. No write reaches a transport here: the effect records of a write and its retries are
// pinned on Node by workflow-settlement-golden.test.js.

const ORIGIN = 'https://contoso.crm.dynamics.com';
const APP = 'contoso_app';
const SOL = 'contoso_solution';

const RULE = {
  name: 'Hide fax', entity: 'account', reconcile: 'declared',
  conditions: [{ key: 'by-name', field: 'name', operator: 'Equals', value: 'A' }],
  actions: [{ key: 'hide-fax', type: 'SetVisibility', field: 'fax', visible: false }],
};
const FLOW = {
  name: 'Ticket flow', entity: 'account', reconcile: 'declared',
  stages: [
    { key: 'qualify', name: 'Qualify', steps: [{ key: 'name', name: 'Name', field: 'name', required: true }] },
    { key: 'close', name: 'Close', steps: [{ key: 'fax', name: 'Fax', field: 'fax' }] },
  ],
};

// The completion reservation counts UTF-8 bytes (non-ASCII, astral, a lone surrogate JSON writes escaped); the availability
// refusal of a rule create is recognised by the path of the URL it answered (absolute, relative, a query, another member, junk).
const BYTE_VECTORS = [[{ a: 'plain' }], [{ a: 'café — ✓' }], [{ a: '😀'.repeat(3) }], [{ a: '\ud800x' }], [undefined, 'x', [1, { b: null }]], [{ deep: { er: { est: ['ü'] } } }]];
const MEMBER = 'Microsoft.Dynamics.CRM.CreateProcessWithWfomJson';
const URL_VECTORS = [
  `${ORIGIN}/api/data/v9.2/workflows(00000000-0000-0000-0000-000000000000)/${MEMBER}`, `/api/data/v9.2/workflows(00000000-0000-0000-0000-000000000000)/${MEMBER}`,
  `${MEMBER}`, `${ORIGIN}/api/data/v9.2/workflows/${MEMBER}?x=1#f`, `${ORIGIN}/api/data/v9.2/workflows/Microsoft.Dynamics.CRM.UpdateProcessWithWfomJson`,
  `${ORIGIN}/api/data/v9.2/workflows/${MEMBER}/`, 'http://[bad', 'https://maker:secret@contoso.crm.dynamics.com/x/' + MEMBER, '', null, undefined, 42, `  /${MEMBER}  `,
  `${ORIGIN}/api/data/v9.2/workflows/Microsoft.Dynamics.CRM.CreateProcessWithWfomJson%2F`, `${ORIGIN}/a/../${MEMBER}`, `${ORIGIN}/a/%2e%2e/${MEMBER}`,
];

// A URL no string conversion reads (a direct caller's error may carry one): the released check answered false for each.
const UNREADABLE_URLS = [
  ['no prototype', () => Object.create(null)],
  ['a toString that throws', () => ({ toString() { throw new Error('no text'); } })],
  ['no toString or valueOf', () => ({ toString: null, valueOf: null })],
];

// `S`: { completionBytesFor, isAvailabilityRefusal, HTTP_SEND_HISTORY } of the host under test.
function pureAnswers(S) {
  const refusal = (url) => Object.assign(new Error('HTTP 400'), {
    code: 'CONNECTION_ERROR', statusCode: 400, url,
    cause: { error: { code: '0x80040216', message: 'off' }, [S.HTTP_SEND_HISTORY]: { sends: 1, earlierAmbiguous: false } },
  });
  const answer = (make) => {
    try {
      return S.isAvailabilityRefusal(refusal(make()));
    } catch (err) {
      return { threw: String(err && err.name) };
    }
  };
  return {
    completionBytes: BYTE_VECTORS.map((parts) => S.completionBytesFor(parts)),
    availability: URL_VECTORS.map((url) => [String(url), S.isAvailabilityRefusal(refusal(url))]),
    unreadableUrls: UNREADABLE_URLS.map(([name, make]) => [name, answer(make)]),
  };
}

const halt = (phase, label, code, { cause } = {}) => Object.assign(new Error(`${label}: ${code}`), { name: 'BuildHalt', phase, code, cause });

function errorOf(err) {
  const chain = [];
  for (let e = err; e && chain.length < 8; e = e.cause) chain.push({ name: e.name, code: e.code === undefined ? null : e.code, message: String(e.message) });
  return chain;
}

// An SDK that answers only the members `answers` scripts: every member read is a function that logs its call; an unscripted
// one throws, so the settlement stops at its first other read or write. `then` and symbols are absent, so the SDK is not
// mistaken for a promise or an iterable.
function scriptedSdk(log, answers = {}) {
  return new Proxy({}, {
    get(_t, name) {
      if (typeof name !== 'string' || name === 'then') return undefined;
      return async (...args) => {
        log.push(`sdk.${name} ${JSON.stringify(args)}`);
        if (typeof answers[name] === 'function') return answers[name](...args);
        throw Object.assign(new Error(`offline: ${name}`), { code: 'OFFLINE' });
      };
    },
  });
}
// A clean local copy (the SDK's own diff finds no change) and the `workflows` reads answered with `rows`.
const reads = (rows) => ({ diffArtifact: () => ({ changes: [] }), queryRecords: () => rows.map((r) => ({ ...r })) });

// The memory store with the envelope the settlements read (`store.snapshot().envelope`: the app and environment of a record).
function withEnvelope(store) {
  return {
    ...store,
    snapshot() {
      const s = store.snapshot();
      return { ...s, envelope: { appUniqueName: APP, environmentFingerprint: 'env-1' } };
    },
  };
}

// `S`: { settleDeclaredRule, settleDeclaredBpf, createIntentCatalog, createMemoryManagedStore } of the host under test.
async function settleAnswers(S) {
  const families = {
    // `id`: the row id the catalog derives for each key (a name-keyed uuidV5, the same on every host).
    rule: { catalogKind: 'businessRule', key: 'account/Hide fax', id: 'bc6a3a1b-17e9-5bc5-946d-1d26056183ba', declared: RULE, settle: (declared, extra) => S.settleDeclaredRule({ rule: declared, ...extra }) },
    bpf: { catalogKind: 'bpf', key: 'account/Ticket flow', id: '158f29fc-0622-55ab-a0c7-9277b6fee69e', declared: FLOW, settle: (declared, extra) => S.settleDeclaredBpf({ flow: declared, ensureMembership: async () => {}, ...extra }) },
  };
  const out = {};
  for (const [family, f] of Object.entries(families)) {
    const cases = {
      'not declared': { declared: { ...f.declared, reconcile: undefined } },
      'no store': { store: null },
      'the local copy cannot be compared': {},
      'no row: the create is staged, the SDK stages nothing': { sdk: reads([]) },
      'a row of its id, active, its body unreadable': { sdk: reads([{ workflowid: f.id, statecode: 1, statuscode: 2 }]) },
      'a row of its id, draft, adoption approved, its body unreadable': { sdk: reads([{ workflowid: f.id, statecode: 0, statuscode: 1 }]), approvals: new Set([`${family}:${f.key}`]) },
    };
    for (const [name, c] of Object.entries(cases)) {
      const log = [];
      const memory = S.createMemoryManagedStore({ name: 'store' });
      const store = 'store' in c ? c.store : withEnvelope(memory);
      const declared = c.declared || f.declared;
      const catalog = S.createIntentCatalog([{ catalogKind: f.catalogKind, key: f.key, scope: { kind: 'table', solution: SOL, table: 'account' }, declaration: f.declared }]);
      let outcome;
      try {
        outcome = { result: JSON.parse(JSON.stringify(await f.settle(declared, { sdk: scriptedSdk(log, c.sdk), store, catalog, halt, instanceUrl: ORIGIN, approvals: c.approvals }))) };
      } catch (err) {
        outcome = { halt: errorOf(err) };
      }
      out[`${family}: ${name}`] = { ...outcome, sdk: log, store: memory.trace.slice() };
    }
  }
  return out;
}

// The call surface of the three factories (`S`: { createWorkflowDrive, createRuleSettlement, createBpfSettlement, contract,
// workflowEffect, url } of the host under test, each hand-in group whole). Answers, as data:
//   refusals  each host a factory must refuse, with the members its ONE refusal names (all of them, in one pass) and the calls it
//             made (none): `contract.withWorkflowEffect` left out, null, or read through a getter that throws;
//   reads     how often the driver factory reads the contract's withWorkflowEffect (once, at the factory, never at a send);
//   receiver  the `this` each settlement calls the handed driver factory with (none: the released modules called it bare).
async function handInAnswers(S) {
  const calls = [];
  const spy = (name) => function spied() { calls.push(name); };
  const refuse = (factory, host) => {
    try {
      factory(host);
      return 'accepted';
    } catch (err) {
      return { name: String(err && err.name), code: err && err.code, ports: err && err.ports ? [...err.ports] : null, message: String(err && err.message) };
    }
  };
  const effectAs = (holder) => ({ contract: holder, workflowEffect: S.workflowEffect, url: S.url });
  const refusals = {
    'drive: withWorkflowEffect left out': refuse(S.createWorkflowDrive, effectAs({ runManagedFeature: spy('runManagedFeature') })),
    'drive: withWorkflowEffect null': refuse(S.createWorkflowDrive, effectAs({ withWorkflowEffect: null })),
    'drive: withWorkflowEffect a getter that throws': refuse(S.createWorkflowDrive, effectAs({ get withWorkflowEffect() { throw new Error('no member'); } })),
    'drive: every group unusable': refuse(S.createWorkflowDrive, { contract: null, workflowEffect: {}, url: [] }),
    'rule: every group unusable': refuse(S.createRuleSettlement, { contract: null, workflowEffect: {}, drive: {}, url: {} }),
    'bpf: every group unusable': refuse(S.createBpfSettlement, { contract: undefined, workflowEffect: {}, drive: { createWorkflowDriver: 1 } }),
  };
  let reads = 0;
  S.createWorkflowDrive(effectAs({ get withWorkflowEffect() { reads += 1; return spy('withWorkflowEffect'); } }));
  const receiver = {};
  for (const [family, make, settle, input] of [
    ['rule', S.createRuleSettlement, 'settleDeclaredRule', { rule: RULE }], ['bpf', S.createBpfSettlement, 'settleDeclaredBpf', { flow: FLOW }],
  ]) {
    const seen = [];
    const stop = new Error('the driver factory was reached');
    const drive = { createWorkflowDriver() { seen.push(this === undefined ? 'undefined' : typeof this); throw stop; } };
    const settlement = make({ contract: S.contract, workflowEffect: S.workflowEffect, drive, url: S.url });
    let rejected;
    try {
      await settlement[settle]({ ...input, store: { snapshot: () => ({ envelope: {} }) } });
    } catch (err) {
      rejected = err === stop ? 'the stop' : String(err && err.message);
    }
    receiver[family] = { seen, rejected };
  }
  return { refusals, calls, reads, receiver };
}
module.exports = { ORIGIN, RULE, FLOW, pureAnswers, settleAnswers, handInAnswers };
