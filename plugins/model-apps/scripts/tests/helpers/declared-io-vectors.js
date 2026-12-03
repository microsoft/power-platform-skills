'use strict';
// The inputs the declared read and write-back modules are pinned over (scripts/tests/declared-io-pins.test.js, at their old paths on
// Node) and proved over in a bare V8 context (scripts/tests/declared-io-bare-v8.test.js, the engine modules themselves): each section
// takes the modules it asks and answers a plain value, so both tests compare it to the one fixture recorded from the code before it
// moved (fixtures/declared-io-pins.json). Nothing here reads a file, the clock or the environment.
const path = require('node:path');

// A Map or Set is told by its tag, not by `instanceof`: one made in a bare V8 context is not an instance of this realm's Map.
const tag = (v) => Object.prototype.toString.call(v);
function plain(value) {
  if (value === undefined) return null;
  return JSON.parse(JSON.stringify(value, (_k, v) => {
    if (tag(v) === '[object Map]') return { map: [...v.entries()] };
    if (tag(v) === '[object Set]') return { set: [...v] };
    if (typeof v === 'bigint') return { bigint: String(v) };
    return typeof v === 'string' ? v.replace(/\\/g, '/') : v;
  }));
}
const outcome = (fn) => {
  try {
    return { value: plain(fn()) };
  } catch (e) {
    return { threw: plain({ message: String(e && e.message), code: e && e.code }) };
  }
};
const settled = async (fn) => {
  try {
    return { value: plain(await fn()) };
  } catch (e) {
    return { threw: plain({ message: String(e && e.message), code: e && e.code }) };
  }
};

const bag = (entityKids, fetchAttrs = []) => ({ a: fetchAttrs, c: [{ i: 0, node: { n: 'entity', a: [['name', 'account']], c: entityKids } }] });
const baseView = () => ({
  id: '11111111-1111-1111-1111-111111111111',
  entityLogicalName: 'account',
  name: 'Active accounts',
  queryType: 0,
  columns: [{ name: 'name', width: 300, order: 0 }, { name: 'accountnumber', width: 100, order: 1 }],
  fetchBag: bag([{ n: 'attribute', a: [['name', 'name']] }, { n: 'attribute', a: [['name', 'accountnumber']] }]),
  filters: { type: 'and', conditions: [], groups: [] },
  sort: [],
});
const VIEW_VARIANTS = {
  plain: (v) => v,
  noName: (v) => ({ ...v, name: '  ' }),
  notPublic: (v) => ({ ...v, queryType: 1 }),
  nonAscii: (v) => ({ ...v, name: 'Comptes actifs — été 東京', description: 'Ligne 1\r\nLigne 2 <&> "q"' }),
  extraColumnKey: (v) => ({ ...v, columns: [{ ...v.columns[0], extra: 1 }] }),
  undefinedExtraKey: (v) => ({ ...v, columns: [{ ...v.columns[0], extra: undefined }, v.columns[1]] }),
  noColumns: (v) => ({ ...v, columns: [] }),
  reorderedColumns: (v) => ({ ...v, columns: [{ name: 'B', width: 10, order: 2 }, { name: 'A', width: 20, order: 1 }] }),
  aggregate: (v) => ({ ...v, fetchBag: bag(v.fetchBag.c[0].node.c, [['aggregate', 'TRUE']]) }),
  top: (v) => ({ ...v, fetchBag: bag(v.fetchBag.c[0].node.c, [['top', '5']]) }),
  noBag: (v) => ({ ...v, fetchBag: undefined }),
  unknownNode: (v) => ({ ...v, fetchBag: bag([{ n: 'cdata', a: [] }]) }),
  quickFind: (v) => ({ ...v, fetchBag: bag([{ n: 'filter', a: [['isquickfindfields', '1']], c: [] }]) }),
  conditions: (v) => ({
    ...v,
    fetchBag: bag([{ n: 'filter', a: [['type', 'and']], c: [{ n: 'condition', a: [['attribute', 'statecode']] }, { n: 'condition', a: [['attribute', 'name']] }, { n: 'filter', a: [['type', 'or']], c: [{ n: 'condition', a: [] }, { n: 'condition', a: [] }] }] }]),
    filters: { type: 'and', conditions: [{ attribute: 'StateCode', operator: 'eq', value: '0' }, { attribute: 'name', operator: 'like', value: '%é&amp;%' }], groups: [{ type: 'or', conditions: [{ attribute: 'industrycode', operator: 'eq', value: '1' }, { attribute: 'IndustryCode', operator: 'eq', value: '007' }] }] },
  }),
  orFilter: (v) => ({ ...v, filters: { type: 'or', conditions: [] } }),
  singleIn: (v) => ({ ...v, filters: { type: 'and', conditions: [{ attribute: 'x', operator: 'in', value: '1' }] } }),
  mixedGroup: (v) => ({ ...v, filters: { type: 'and', conditions: [], groups: [{ type: 'or', conditions: [{ attribute: 'a', operator: 'eq', value: '1' }, { attribute: 'b', operator: 'eq', value: '2' }] }] } }),
  sortExtra: (v) => ({ ...v, sort: [{ attribute: 'name', descending: true, other: 1 }] }),
  sortOk: (v) => ({ ...v, fetchBag: bag([...v.fetchBag.c[0].node.c, { n: 'order', a: [['attribute', 'name']] }]), sort: [{ attribute: 'Name', descending: true }] }),
  joinMismatch: (v) => ({ ...v, linkEntities: [{ name: 'contact', from: 'contactid', to: 'primarycontactid', alias: 'c' }] }),
  notObject: () => 'view',
};

function viewDeclarationAnswers(viewIo) {
  const out = {};
  for (const [name, make] of Object.entries(VIEW_VARIANTS)) out[name] = outcome(() => viewIo.viewDeclarationFromLive(make(baseView()), { key: name === 'plain' ? 'account/other' : undefined }));
  return out;
}

function chartDeclarationAnswers(chartIo) {
  const chart = { entityLogicalName: 'account', name: 'By industry', dataDescription: '<datadefinition/>', presentationDescription: '<Chart/>' };
  const out = {};
  for (const [name, c] of Object.entries({ plain: chart, noName: { ...chart, name: ' ' }, notObject: null, noTable: { name: 'x' }, nonAscii: { ...chart, name: 'Été', description: 'a\r\nb' } })) {
    out[name] = outcome(() => chartIo.chartDeclarationFromLive(c));
  }
  return out;
}

function fragmentsTextAnswers(fragments, personaRestore) {
  const items = [
    { family: 'form', key: 'b', reason: 'r\r\n', needs: [{ webResource: 'x_/a.js' }], paste: { forms: [{ name: 'Été <&>' }] } },
    { family: 'bpf', key: 'z', reason: 'y', needs: [{ persona: 'P' }], paste: { businessProcessFlows: [{}] } },
    { family: 'form', key: 'a', reason: 'x', needs: [], paste: { forms: [] } },
  ];
  return {
    kind: fragments.FRAGMENTS_KIND,
    format: fragments.FRAGMENTS_FORMAT,
    text: fragments.fragmentsText('contoso_app', items),
    noApp: fragments.fragmentsText(undefined, []),
    stubs: [fragments.stubWebResource('x_/a.js'), fragments.stubPersona('P'), fragments.stubPersona('Q', 'Contact'), fragments.stubPersona('R', '')],
    job: personaRestore.JOB_NAME,
  };
}

function committedAnswers(formIo, ruleIo, bpfIo) {
  const units = [
    { family: 'form', key: 'f1', group: { family: 'form', root: { id: '1' } } },
    { family: 'form', key: 'f2', attempt: { root: { id: '2' } } },
    { family: 'form', key: 'f3', invalid: { toString: () => 'bad envelope' } },
    { family: 'form', key: 'f4', group: { family: 'view' } },
    { family: 'view', key: 'v1', group: { family: 'view' } },
  ];
  return {
    none: outcome(() => formIo.committedUnits(null, 'form')),
    form: outcome(() => formIo.committedUnits({ units: () => units }, 'form')),
    view: outcome(() => formIo.committedUnits({ units: () => units }, 'view')),
    rules: outcome(() => ruleIo.declaredRulesByKey([{ entity: 'Account', name: 'R', reconcile: 'declared' }, { entity: 'account', name: 'S' }, null, { key: 'k', entity: 'a', name: 'T', reconcile: 'declared' }])),
    rulesNotArray: outcome(() => ruleIo.declaredRulesByKey('x')),
    bpfs: outcome(() => bpfIo.declaredBpfsByKey([{ entity: 'Account', name: 'F', reconcile: 'declared' }, { entity: 'account', name: 'G' }])),
  };
}

function proofAnswers(ruleIo, bpfIo, dashboardIo) {
  const group = { proof: { savedSha256: 'x', semanticSha256: 'y', preservationSha256: 'z' }, declaration: { rule: { entity: 'account', name: 'R' } }, consumerState: {} };
  return {
    rule: outcome(() => ruleIo.ruleProofIssues(group, { name: 'R' })),
    ruleEmpty: outcome(() => ruleIo.ruleProofIssues(undefined, {})),
    verifyRule: outcome(() => ruleIo.verifyDeclaredRule({ rule: { entity: 'Account', name: 'R2' }, group, art: {} })),
    bpf: outcome(() => bpfIo.bpfProofIssues(group, { name: 'F' })),
    verifyBpf: outcome(() => bpfIo.verifyDeclaredBpf({ flow: { entity: 'account', name: 'F' }, group: { ...group, declaration: { flow: { entity: 'account', name: 'F' } } }, art: {} })),
    dashboard: outcome(() => dashboardIo.dashboardProofIssues(group, { name: 'D' }, 1033)),
    dashboardNotObject: outcome(() => dashboardIo.dashboardProofIssues(group, null, 1036)),
    verifyDashboard: outcome(() => dashboardIo.verifyDeclaredDashboard({ dashboard: { name: 'D' }, group, art: {}, languageCode: 1033 })),
  };
}

// An SDK that answers what a scenario scripts and records every call, in order. Anything it is not scripted for rejects.
function scriptedSdk({ arts = {}, fail = {}, languageCode = 1033 } = {}) {
  const calls = [];
  const refuse = (what) => Promise.reject(Object.assign(new Error(`not scripted: ${what}`), { statusCode: 500 }));
  const dataverse = new Proxy({}, { get: (_t, prop) => (typeof prop === 'symbol' ? undefined : (...args) => { calls.push(['dataverse', prop, ...args]); return refuse(`dataverse.${prop}`); }) });
  return {
    calls,
    languageCode,
    dataverse,
    async fetchArtifact(kind, id, options) {
      calls.push(['fetchArtifact', kind, id, options]);
      if (fail[id]) throw fail[id];
    },
    async getArtifact(kind, id) {
      calls.push(['getArtifact', kind, id]);
      return Object.prototype.hasOwnProperty.call(arts, id) ? arts[id] : null;
    },
    async queryRecords(table, query) {
      calls.push(['queryRecords', table, query]);
      return refuse(`queryRecords ${table}`);
    },
  };
}
const ID = (n) => `0000000${n}-0000-0000-0000-000000000000`;
const groupsOf = (entries) => new Map(entries);
const notFound = Object.assign(new Error('Not found'), { statusCode: 404 });
const boom = Object.assign(new Error('Connection reset — été'), { status: 503 });
const validators = {
  ok: () => ({ ok: true }),
  base: (spec) => ({ ok: !spec.__added }),
  never: () => ({ ok: false, errors: ['first', { message: 'second' }, { other: 'third' }, 'fourth'] }),
  silent: () => null,
};
const pendingUnits = [{ key: 'p/1', code: 'managed-pending' }];
const invalidUnits = [{ key: 'i/1', reason: 'bad envelope' }];

// The store reader a family is handed: a stand-in answering crafted groups, recording how it was called (with its receiver: the
// families call it bare), and the run of one restore over it.
function storeHarness() {
  const calls = [];
  let answer = () => ({ groups: new Map(), pending: [], invalid: [] });
  function reader(...args) {
    calls.push({ args, bare: this === undefined });
    return answer(args[1]);
  }
  async function run(restore, { family, groups, pending = [], invalid = [], sdk, spec = {}, validate = validators.ok, withFragments = false }) {
    calls.length = 0;
    answer = (asked) => ({ groups, pending, invalid, asked });
    const notes = withFragments ? [] : undefined;
    const args = { sdk, spec, file: path.join('out', '.maker-workspace', 'store.json'), environment: 'https://contoso.crm.dynamics.com', appUniqueName: 'contoso_app', solutionUniqueName: 'contoso_sol', validate, ...(withFragments ? { fragments: notes } : {}), publisher: { prefix: 'contoso', resolved: true } };
    const result = await settled(() => restore(args));
    return { family, answer: result, spec: plain(spec), sdk: plain(sdk.calls), reader: plain(calls), fragments: plain(notes) };
  }
  return { reader, run };
}

async function restoreViewsChartsAnswers({ restoreManagedViews, restoreManagedCharts }, run) {
  const viewGroup = (n, extra = {}) => ({ family: 'view', root: { id: ID(n) }, records: [{ kind: 'view', id: ID(n), origin: 'created', intentSha256: 'abc' }], publication: { state: 'confirmed', scope: { table: 'account' } }, ...extra });
  const groups = groupsOf([
    ['account/a', viewGroup(1)],
    ['account/b', viewGroup(2, { records: [] })],
    ['account/c', viewGroup(3, { records: [{ kind: 'view', id: `{${ID(3).toUpperCase()}}`, origin: 'adopted' }] })],
    ['account/d', viewGroup(4, { publication: { state: 'pending' } })],
    ['account/e', viewGroup(5)],
    ['account/f', viewGroup(6)],
    ['account/g', viewGroup(7)],
    ['account/h', viewGroup(8)],
  ]);
  const sdk = scriptedSdk({ arts: { [ID(1)]: { ...baseView(), id: ID(1) }, [ID(6)]: 'not an object', [ID(7)]: { ...baseView(), id: ID(7), entityLogicalName: 'contact' } }, fail: { [ID(5)]: notFound, [ID(8)]: boom } });
  const chartGroup = (n, extra = {}) => ({ ...viewGroup(n, extra), family: 'chart', records: [{ kind: 'chart', id: ID(n), origin: 'created' }], ...extra });
  const charts = groupsOf([['account/x', chartGroup(1)], ['account/y', chartGroup(2, { publication: { state: 'not-needed', scope: { table: 'account' } } })], ['account/z', chartGroup(3, { records: [] })]]);
  return {
    views: await run(restoreManagedViews, { family: 'view', groups, pending: pendingUnits, invalid: invalidUnits, sdk, spec: { views: [{ entity: 'account', name: 'kept' }] } }),
    viewsEmpty: await run(restoreManagedViews, { family: 'view', groups: new Map(), sdk: scriptedSdk() }),
    charts: await run(restoreManagedCharts, { family: 'chart', groups: charts, pending: pendingUnits, invalid: invalidUnits, sdk: scriptedSdk({ arts: { [ID(1)]: { id: ID(1), entityLogicalName: 'account', name: 'C' } }, fail: { [ID(2)]: boom } }) }),
  };
}

async function restoreDashboardRuleBpfAnswers({ restoreManagedDashboards, restoreManagedRules, restoreManagedBpfs }, run) {
  const group = (family, n, extra = {}) => ({ family, root: { id: `{${ID(n).toUpperCase()}}` }, proof: { savedSha256: 'x', semanticSha256: 'y' }, ...extra });
  const declared = (entity, name, more = {}) => ({ originalDeclaration: { entity, name, reconcile: 'declared', ...more }, consumerState: { declaration: { flow: { entity, name } }, managed: [], seeds: [] } });
  const families = {};
  for (const [family, restore, extra] of [['dashboard', restoreManagedDashboards, { originalDeclaration: { name: 'D', reconcile: 'declared', tiles: [] } }], ['rule', restoreManagedRules, declared('account', 'R')], ['bpf', restoreManagedBpfs, declared('account', 'F', { securityRoles: { personas: ['Sales', 'sales '] } })]]) {
    const groups = groupsOf([
      [`${family}/a`, group(family, 1, extra)],
      [`${family}/b`, group(family, 2)],
      [`${family}/c`, group(family, 3, extra)],
      [`${family}/d`, group(family, 4, extra)],
      [`${family}/e`, group(family, 5, { ...extra, consumerState: {} })],
    ]);
    const sdk = scriptedSdk({ arts: { [ID(1)]: { id: ID(1), name: 'Été', entity: 'account' }, [ID(5)]: { id: ID(5) } }, fail: { [ID(3)]: boom, [ID(4)]: notFound }, languageCode: 1036 });
    families[family] = {
      run: await run(restore, { family, groups, pending: pendingUnits, invalid: invalidUnits, sdk, spec: { dashboards: [{ dashboardId: ID(1), name: 'plain' }] }, withFragments: family === 'bpf' }),
      baseInvalid: await run(restore, { family, groups, sdk: scriptedSdk(), validate: validators.never }),
      silent: await run(restore, { family, groups, sdk: scriptedSdk(), validate: validators.silent }),
      empty: await run(restore, { family, groups: new Map(), pending: pendingUnits, sdk: scriptedSdk(), spec: { dashboards: 'x' } }),
    };
  }
  return families;
}

// The persona prover (persona-restore.js createPersonaProver) over a scripted read-only SDK: every read it makes, in order, and each
// answer — one persona proved whole (the flow grants held, and missing on another table), and a refusal at each step a read can
// fail or answer what cannot be proved.
const PG = (n) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ROLE_ID = 'bbbbbbbb-0000-4000-8000-000000000001';
const ROOT_BU = 'cccccccc-0000-4000-8000-000000000001';
const SOL_ID = 'dddddddd-0000-4000-8000-000000000001';
const APP_ID = 'eeeeeeee-0000-4000-8000-000000000001';
const PRIVS = {
  account: [['Create', 1], ['Read', 2], ['Write', 3], ['Delete', 4]].map(([type, n]) => ({ privilegeId: PG(n), name: `prv${type}Account`, privilegeType: type, scopes: ['user', 'businessUnit', 'parentChild', 'organization'] })),
  contact: [['Create', 11], ['Read', 12], ['Write', 13], ['Delete', 14]].map(([type, n]) => ({ privilegeId: PG(n), name: `prv${type}Contact`, privilegeType: type, scopes: ['organization'] })),
};
function personaSdk(over = {}) {
  const calls = [];
  const answer = async (value) => {
    const v = typeof value === 'function' ? value() : value;
    if (v instanceof Error) throw v;
    return v;
  };
  const marker = require('../../../engine/contract/app-spec.js').SDK_ROLE_MARKER;
  const rows = {
    businessunit: [{ businessunitid: ROOT_BU }],
    role: [{ roleid: ROLE_ID, name: 'Agent', description: marker, ismanaged: false }],
    solution: [{ solutionid: SOL_ID }],
    solutioncomponent: [{ objectid: ROLE_ID, componenttype: 20, rootcomponentbehavior: 0 }],
    appmodule: [{ appmoduleid: APP_ID }],
    roleprivileges: [1, 2, 3, 4].map((n) => ({ privilegeid: PG(n), privilegedepthmask: 8 })),
    privilege: [{ privilegeid: PG(99), name: 'prvExportToExcel' }],
    ...(over.rows || {}),
  };
  const tables = over.tables || { status: 200, body: { value: Object.entries(PRIVS).map(([t, ps]) => ({ LogicalName: t, Privileges: ps.map((p) => ({ PrivilegeId: p.privilegeId, Name: p.name })) })) } };
  const association = over.association || { status: 200, body: { value: [] } };
  return {
    calls,
    queryRecords: (table, options) => { calls.push(['queryRecords', table, options]); return answer(rows[table]); },
    getEntityPrivileges: (table) => { calls.push(['getEntityPrivileges', table]); return answer((over.privs || PRIVS)[table]); },
    dataverse: { get: (p) => { calls.push(['dataverse.get', p]); return answer(p.startsWith('/EntityDefinitions') ? tables : association); } },
  };
}
const PERSONA_CASES = {
  proved: {},
  managedRole: { rows: { role: [{ roleid: ROLE_ID, name: 'Agent', description: 'x', ismanaged: true }] } },
  noRole: { rows: { role: [] } },
  twoRoles: { rows: { role: [{ roleid: ROLE_ID, name: 'Agent', ismanaged: false }, { roleid: PG(7), name: 'Agent', ismanaged: false }] } },
  roleReadFails: { rows: { role: () => Object.assign(new Error('HTTP 503 — été'), { status: 503 }) } },
  noBusinessUnit: { rows: { businessunit: [] } },
  notInSolution: { rows: { solutioncomponent: [] } },
  appUnread: { association: { status: 500, body: {} } },
  appAccess: { privs: { ...PRIVS, appmodule: [{ privilegeId: PG(21), name: 'prvReadAppModule', privilegeType: 'Read', scopes: ['organization'] }] }, association: { status: 200, body: { value: [{ roleid: `{${ROLE_ID.toUpperCase()}}` }] } } },
  unmappedPrivilege: { rows: { roleprivileges: [{ privilegeid: PG(99), privilegedepthmask: 8 }] } },
  badDepth: { rows: { roleprivileges: [{ privilegeid: PG(1), privilegedepthmask: 0 }] } },
  localDepth: { rows: { roleprivileges: [{ privilegeid: PG(1), privilegedepthmask: 1 }, { privilegeid: PG(2), privilegedepthmask: 4 }] } },
  tablesCut: { tables: { status: 200, body: { value: [], '@odata.nextLink': 'next' } } },
  tablePrivsFail: { privs: { contact: PRIVS.contact } },
};
async function personaProverAnswers(personaRestore) {
  const out = {};
  for (const [label, over] of Object.entries(PERSONA_CASES)) {
    const sdk = personaSdk(over);
    const prover = personaRestore.createPersonaProver({ sdk, appUniqueName: 'contoso_app', solutionUniqueName: 'contoso_sol' });
    const proof = await settled(() => prover.prove(' Agent '));
    const again = await settled(() => prover.prove('agent'));
    const held = proof.value && proof.value.ok ? await prover.prove('Agent') : null;
    out[label] = {
      proof,
      memoised: JSON.stringify(again) === JSON.stringify(proof),
      grantsAccount: held ? await settled(() => prover.flowGrantsMissing(held, 'Account')) : null,
      grantsContact: held ? await settled(() => prover.flowGrantsMissing(held, 'contact')) : null,
      grantsUnknown: held ? await settled(() => prover.flowGrantsMissing(held, '')) : null,
      calls: plain(sdk.calls),
    };
  }
  return out;
}

module.exports = {
  plain,
  outcome,
  settled,
  scriptedSdk,
  ID,
  boom,
  notFound,
  validators,
  storeHarness,
  viewDeclarationAnswers,
  chartDeclarationAnswers,
  fragmentsTextAnswers,
  committedAnswers,
  proofAnswers,
  restoreViewsChartsAnswers,
  restoreDashboardRuleBpfAnswers,
  personaProverAnswers,
};
