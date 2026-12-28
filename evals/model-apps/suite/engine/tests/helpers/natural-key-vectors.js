'use strict';
// Scenarios of the readers by natural key, written against the modules handed in, so the same scenarios run on Node and on the engine's
// own modules in the bare-V8 realm (helpers/hosted-realm.js).
//
//   overlapAnswers  the managed download's persona proof (engine/features/app/persona-restore.js createPersonaProver) over an app whose
//                   role association answers the SAME role on page one and on page two. A paged answer can repeat a row (a page edited
//                   between reads, a retried page served twice), and the proof reads that answer as ok: the role is the app's, every
//                   later privilege read is made, and the persona it answers is the one a single page gives. That is recorded from the
//                   code as it is (scripts/tests/fixtures/natural-key-overlap-golden.json), so a variant that REFUSES the repeat - which
//                   skips the privilege reads and answers no persona - fails it. A variant that DROPS the repeat does not: the proof
//                   asks only whether the list includes the role, so its calls and its answer are the same. What is pinned is the
//                   persona the prover answers, as JSON (`personaBytes`); the bytes the download's writer puts in the spec file are not
//                   observed here.
// Plain JavaScript with no host API; every input is made here, in the realm the scenarios run in.

const ORIGIN = 'https://contoso.crm.dynamics.com';
const ROOT_BU = 'b0000000-0000-4000-8000-000000000001';
const ROLE_AUTHOR = 'ffffffff-0000-4000-8000-000000000001';
const SOL_ID = 'c0000000-0000-4000-8000-000000000001';
const ROLE_ID = 'a0000000-0000-4000-8000-000000000001';
const APP_ID = 'e0000000-0000-4000-8000-000000000001';
const PG = (n) => `f0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ASSOCIATION = `/appmodules(${APP_ID})/appmoduleroles_association?$select=roleid`;
const ASSOCIATION_PAGE_2 = `${ORIGIN}/api/data/v9.2/appmodules(${APP_ID})/appmoduleroles_association?$select=roleid&$skiptoken=p2`;

// The privileges each table exposes, as getEntityPrivileges answers them.
const SCOPES = ['user', 'businessUnit', 'parentChild', 'organization'];
const PRIVS = {
  account: [['Create', 1], ['Read', 2], ['Write', 3], ['Delete', 4]].map(([type, n]) => ({ privilegeId: PG(n), name: `prv${type}Account`, privilegeType: type, scopes: SCOPES })),
  appmodule: [{ privilegeId: PG(21), name: 'prvReadAppModule', privilegeType: 'Read', scopes: SCOPES }],
};

// The values an answer holds, as JSON can carry them: a Map as its entries, a Set as its members, undefined as null.
function plain(value) {
  if (value === undefined) return null;
  return JSON.parse(JSON.stringify(value, (_k, v) => {
    if (v instanceof Map) return { map: [...v.entries()] };
    if (v instanceof Set) return { set: [...v] };
    return v;
  }));
}

async function settled(fn) {
  try {
    return { value: plain(await fn()) };
  } catch (error) {
    return { error: { name: error && error.name, message: String(error && error.message) } };
  }
}

// An SDK made in the scenario's realm: the records reads by table, getEntityPrivileges by table, and a `dataverse` client whose `get`
// answers the metadata read and the association's first page, and whose `getAbsolute` answers the association's later pages. Every
// call is logged, in order.
function personaSdk({ marker, associationPages }) {
  const calls = [];
  const rows = {
    businessunit: [{ businessunitid: ROOT_BU }],
    role: [{ roleid: ROLE_ID, name: 'Agent', description: marker, ismanaged: false, _createdby_value: ROLE_AUTHOR, _modifiedby_value: ROLE_AUTHOR }],
    solution: [{ solutionid: SOL_ID }],
    solutioncomponent: [{ objectid: ROLE_ID, componenttype: 20, rootcomponentbehavior: 0 }],
    appmodule: [{ appmoduleid: APP_ID }],
    roleprivileges: [1, 2, 3, 4, 21].map((n) => ({ privilegeid: PG(n), privilegedepthmask: 8 })),
  };
  const tables = { value: Object.entries(PRIVS).map(([t, ps]) => ({ LogicalName: t, Privileges: ps.map((p) => ({ PrivilegeId: p.privilegeId, Name: p.name })) })) };
  const page = (index) => {
    const body = { value: associationPages[index] };
    if (index + 1 < associationPages.length) body['@odata.nextLink'] = ASSOCIATION_PAGE_2.replace('p2', `p${index + 2}`);
    return { status: 200, headers: {}, body };
  };
  return {
    calls,
    queryRecords: async (table, options) => { calls.push(['queryRecords', table, plain(options)]); return rows[table]; },
    getEntityPrivileges: async (table) => { calls.push(['getEntityPrivileges', table]); return PRIVS[table]; },
    dataverse: {
      get: async (url) => {
        calls.push(['get', url]);
        if (url.startsWith('/EntityDefinitions')) return { status: 200, headers: {}, body: tables };
        if (url === ASSOCIATION) return page(0);
        return { status: 404, headers: {}, body: { error: { message: 'not scripted' } } };
      },
      getAbsolute: async (url) => {
        calls.push(['getAbsolute', url]);
        const m = /\$skiptoken=p(\d+)$/.exec(url);
        return m ? page(Number(m[1]) - 1) : { status: 404, headers: {}, body: { error: { message: 'not scripted' } } };
      },
    },
  };
}

// `single`: the role on page one alone. `overlap`: the same role again on page two. `overlapCase`: again on page two, in capitals
// and braced, as an association row may spell it.
const OVERLAP_CASES = {
  single: [[{ roleid: ROLE_ID }]],
  overlap: [[{ roleid: ROLE_ID }], [{ roleid: ROLE_ID }]],
  overlapCase: [[{ roleid: ROLE_ID }], [{ roleid: `{${ROLE_ID.toUpperCase()}}` }]],
};

/**
 * @param {{ createPersonaProver: Function }} personaRestore - engine/features/app/persona-restore.js
 * @param {string} marker - contract/app-spec.js SDK_ROLE_MARKER: the description a role a build made carries
 */
async function overlapAnswers(personaRestore, marker) {
  const out = {};
  for (const [label, associationPages] of Object.entries(OVERLAP_CASES)) {
    const sdk = personaSdk({ marker, associationPages });
    const prover = personaRestore.createPersonaProver({ sdk, appUniqueName: 'contoso_app', solutionUniqueName: 'contoso_sol', callerId: async () => ROLE_AUTHOR });
    const proof = await settled(() => prover.prove('Agent'));
    const held = proof.value && proof.value.ok ? await prover.prove('Agent') : null;
    out[label] = {
      proof,
      // The persona the prover answers, as JSON: what the download is handed to write, not the bytes its writer puts in the spec.
      personaBytes: proof.value && proof.value.ok ? JSON.stringify(proof.value.persona) : null,
      grantsAccount: held ? await settled(() => prover.flowGrantsMissing(held, 'account')) : null,
      calls: plain(sdk.calls),
    };
  }
  return out;
}

// --- The readers by natural key (engine/read/natural-key.js), each over in-memory ports made here ---
//
//   readerAnswers(nk)  every reader over ports that answer as the service does and as it must not: the answer it gives (or the error,
//                      with its private code), every request in order, and what was read of the ports and of the answer. A case is
//                      named for what it shows; the Node test asserts each, and the bare-V8 test asserts the realm gives the same record.

const GUID = (prefix, n) => `${prefix}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const VIEW_ID = (n) => GUID('d', n);
const DEP_ID = (n) => GUID('9', n);
const TABLE_ID = GUID('7', 1);

// What a reader settled to, as JSON can carry it. An error keeps its private code (naturalKeyCodeOf), its public `code` and
// statusCode, and whether it is the very object a port threw (`thrown`).
async function outcomeOf(nk, run, thrown) {
  try {
    const value = await run();
    return { value: plain(value) };
  } catch (error) {
    return {
      error: {
        nk: nk.naturalKeyCodeOf(error) === undefined ? null : nk.naturalKeyCodeOf(error),
        code: error && typeof error.code === 'string' ? error.code : null,
        status: error && Number.isInteger(error.statusCode) ? error.statusCode : null,
        transient: error && typeof error.transient === 'boolean' ? error.transient : null,
        message: String(error && error.message),
        thrown: thrown !== undefined && error === thrown,
      },
    };
  }
}

// A flat SDK whose queryRecords answers `answer(entity, options)` and logs each call.
function recordsSdk(log, answer) {
  return { queryRecords: async (entity, options) => { log.push(['queryRecords', entity, plain(options)]); return answer(entity, options); } };
}
// A Dataverse request client: `get` answers `byPath[path]`, `getAbsolute` answers `byPath[url]`; each call logged.
function rawClient(log, byPath) {
  const answer = (key) => (Object.prototype.hasOwnProperty.call(byPath, key) ? byPath[key] : { status: 404, headers: {}, body: { error: { message: 'not scripted' } } });
  return {
    get: async (path) => { log.push(['get', path]); return answer(path); },
    getAbsolute: async (url) => { log.push(['getAbsolute', url]); return answer(url); },
    apiUrl: (path) => `${ORIGIN}/api/data/v9.2${path}`,
  };
}
const page = (value, next) => ({ status: 200, headers: {}, body: next === undefined ? { value } : { value, '@odata.nextLink': next } });
const withHasMore = (rows, more) => { Object.defineProperty(rows, 'hasMore', { value: more, enumerable: false }); return rows; };

// Run one records reader over `answer`, with the log of requests.
async function recordsCase(nk, read, answer) {
  const calls = [];
  const out = await outcomeOf(nk, () => read(recordsSdk(calls, answer)));
  return { ...out, calls };
}
async function rawCase(nk, read, byPath) {
  const calls = [];
  const out = await outcomeOf(nk, () => read(rawClient(calls, byPath)));
  return { ...out, calls };
}

async function readerAnswers(nk) {
  const out = {};
  const app = (id) => ({ appmoduleid: id, uniquename: 'contoso_app' });
  const role = (id) => ({ roleid: id });
  const readApp = (sdk) => nk.readApp(sdk, 'contoso_app');

  // Records by key: one row, none, and the answers a top-one read must not take as one.
  out.appOne = await recordsCase(nk, readApp, () => [app(APP_ID)]);
  out.appNone = await recordsCase(nk, readApp, () => []);
  out.appOneComplete = await recordsCase(nk, readApp, () => withHasMore([app(APP_ID)], false));
  out.appOversized = await recordsCase(nk, readApp, () => [app(APP_ID), app(GUID('e', 2))]);
  out.appOversizedSame = await recordsCase(nk, readApp, () => [app(APP_ID), app(APP_ID)]);
  out.appEmptyMore = await recordsCase(nk, readApp, () => withHasMore([], true));
  out.appOneMore = await recordsCase(nk, readApp, () => withHasMore([app(APP_ID)], true));
  out.appNoId = await recordsCase(nk, readApp, () => [{ uniquename: 'contoso_app' }]);
  out.appNullRow = await recordsCase(nk, readApp, () => [null]);
  out.appHole = await recordsCase(nk, readApp, () => new Array(1));
  out.appIdNumber = await recordsCase(nk, readApp, () => [{ appmoduleid: 7 }]);
  out.appIdBraced = await recordsCase(nk, readApp, () => [app(`{${APP_ID}}`)]);
  out.appIdPadded = await recordsCase(nk, readApp, () => [app(` ${APP_ID}`)]);
  out.appIdUpper = await recordsCase(nk, readApp, () => [app(APP_ID.toUpperCase())]);
  out.appNotList = await recordsCase(nk, readApp, () => ({ value: [app(APP_ID)] }));
  out.appKeyQuoted = await recordsCase(nk, (sdk) => nk.readApp(sdk, "  o'brien_app  "), () => []);
  out.appKeyAmpersand = await recordsCase(nk, (sdk) => nk.readApp(sdk, 'A & B'), () => []);
  out.appSelect = await recordsCase(nk, (sdk) => nk.readApp(sdk, 'contoso_app', { select: ['appmoduleid', 'name', 'componentstate'] }), () => [app(APP_ID)]);
  out.sitemap = await recordsCase(nk, (sdk) => nk.readSitemap(sdk, 'contoso_map'), () => [{ sitemapid: GUID('5', 1) }]);
  out.solution = await recordsCase(nk, (sdk) => nk.readSolution(sdk, 'contoso_sol'), () => [{ solutionid: SOL_ID }]);
  out.recordByKey = await recordsCase(nk, (sdk) => nk.readRecordByKey(sdk, { entity: 'webresource', idField: 'webresourceid', keyField: 'name', key: 'contoso_/a.js' }), () => [{ webresourceid: GUID('6', 1) }]);

  // A request the readers refuse before anything is sent.
  const invalid = {
    keyBlank: (sdk) => nk.readApp(sdk, '   '),
    keyNotText: (sdk) => nk.readApp(sdk, 42),
    selectNoId: (sdk) => nk.readApp(sdk, 'contoso_app', { select: ['name'] }),
    selectTwice: (sdk) => nk.readApp(sdk, 'contoso_app', { select: ['appmoduleid', 'appmoduleid'] }),
    selectBadName: (sdk) => nk.readApp(sdk, 'contoso_app', { select: ['appmoduleid', 'name,description'] }),
    selectNotList: (sdk) => nk.readApp(sdk, 'contoso_app', { select: 'appmoduleid' }),
    entityUpper: (sdk) => nk.readRecordByKey(sdk, { entity: 'Account', idField: 'accountid', keyField: 'name', key: 'x' }),
    keyFieldBad: (sdk) => nk.readRecordByKey(sdk, { entity: 'account', idField: 'accountid', keyField: 'name eq 1 or name', key: 'x' }),
    viewTableBad: (sdk) => nk.readViews(sdk, { table: "account' or name ne '", name: 'All' }),
    viewQueryTypeNegative: (sdk) => nk.readViews(sdk, { table: 'account', name: 'All', queryType: -1 }),
    viewQueryTypeFraction: (sdk) => nk.readViews(sdk, { table: 'account', name: 'All', queryType: 0.5 }),
    viewQueryTypeText: (sdk) => nk.readViews(sdk, { table: 'account', name: 'All', queryType: '0' }),
    viewQueryTypeInt32: (sdk) => nk.readViews(sdk, { table: 'account', name: 'All', queryType: 2147483648 }),
    roleBusinessUnitBraced: (sdk) => nk.readRolesByName(sdk, { name: 'Agent', businessUnitId: `{${ROOT_BU}}` }),
    roleIdBad: (sdk) => nk.readAppsUsingRole(sdk, { roleId: `${ROLE_ID}) or (true` }),
  };
  for (const [label, read] of Object.entries(invalid)) out[`invalid_${label}`] = await recordsCase(nk, read, () => []);
  const invalidRaw = {
    appIdBraced: (client) => nk.readAppRoles(client, { appId: `{${APP_ID}}` }),
    componentTypeNegative: (client) => nk.readDependentsForDelete(client, { objectId: APP_ID, componentType: -1 }),
    componentTypeUnsafe: (client) => nk.readDependentsForDelete(client, { objectId: APP_ID, componentType: 2 ** 53 }),
    componentTypeInt32: (client) => nk.readDependentsForDelete(client, { objectId: APP_ID, componentType: 2147483648 }),
    tableUpper: (client) => nk.readTable(client, { table: 'Account' }),
    columnBad: (client) => nk.readColumn(client, { table: 'account', column: "name')/x" }),
    relationshipBad: (client) => nk.readRelationship(client, { schemaName: 'a b' }),
    tableSelectNoId: (client) => nk.readTable(client, { table: 'account', select: ['LogicalName'] }),
  };
  for (const [label, read] of Object.entries(invalidRaw)) out[`invalid_${label}`] = await rawCase(nk, read, {});

  // A port that is not there: refused before anything is called.
  const missing = {
    sdkNull: () => nk.readApp(null, 'contoso_app'),
    sdkEmpty: () => nk.readApp({}, 'contoso_app'),
    sdkNotCallable: () => nk.readApp({ queryRecords: 'no' }, 'contoso_app'),
    sdkThrowingGetter: () => nk.readApp({ get queryRecords() { throw new Error('getter'); } }, 'contoso_app'),
    clientNull: () => nk.readTable(null, { table: 'account' }),
    clientNoGet: () => nk.readAppRoles({ getAbsolute: async () => page([]) }, { appId: APP_ID }),
  };
  for (const [label, read] of Object.entries(missing)) out[`missing_${label}`] = await outcomeOf(nk, read);

  // Paged reads through the SDK: the filter each sends, and the answers judged whole.
  out.views = await recordsCase(nk, (sdk) => nk.readViews(sdk, { table: 'account', name: "Bob's view", queryType: 0, select: ['savedqueryid', 'name'] }), () => [{ savedqueryid: VIEW_ID(1) }, { savedqueryid: VIEW_ID(2) }]);
  out.viewsAnyType = await recordsCase(nk, (sdk) => nk.readViews(sdk, { table: 'account', name: 'All' }), () => []);
  out.roles = await recordsCase(nk, (sdk) => nk.readRolesByName(sdk, { name: 'Agent', businessUnitId: ROOT_BU }), () => [role(ROLE_ID)]);
  out.rolesAnyUnit = await recordsCase(nk, (sdk) => nk.readRolesByName(sdk, { name: 'Agent' }), () => [role(ROLE_ID), role(GUID('a', 2))]);
  out.dashboards = await recordsCase(nk, (sdk) => nk.readDashboardsByName(sdk, { name: 'Sales' }), () => [{ formid: GUID('4', 1) }]);
  out.appsUsingRole = await recordsCase(nk, (sdk) => nk.readAppsUsingRole(sdk, { roleId: ROLE_ID.toUpperCase() }), () => [app(APP_ID), app(GUID('e', 2))]);
  out.appsUsingRoleNone = await recordsCase(nk, (sdk) => nk.readAppsUsingRole(sdk, { roleId: ROLE_ID }), () => []);
  out.rolesRepeated = await recordsCase(nk, (sdk) => nk.readRolesByName(sdk, { name: 'Agent' }), () => [role(ROLE_ID), role(GUID('a', 2)), role(ROLE_ID)]);
  out.rolesRepeatedCase = await recordsCase(nk, (sdk) => nk.readRolesByName(sdk, { name: 'Agent' }), () => [role(ROLE_ID), role(ROLE_ID.toUpperCase())]);
  out.rolesMore = await recordsCase(nk, (sdk) => nk.readRolesByName(sdk, { name: 'Agent' }), () => withHasMore([role(ROLE_ID)], true));
  out.rolesEmptyMore = await recordsCase(nk, (sdk) => nk.readRolesByName(sdk, { name: 'Agent' }), () => withHasMore([], true));
  out.rolesComplete = await recordsCase(nk, (sdk) => nk.readRolesByName(sdk, { name: 'Agent' }), () => withHasMore([role(ROLE_ID)], false));
  out.rolesNotList = await recordsCase(nk, (sdk) => nk.readRolesByName(sdk, { name: 'Agent' }), () => null);
  out.rolesIdBraced = await recordsCase(nk, (sdk) => nk.readRolesByName(sdk, { name: 'Agent' }), () => [role(`{${ROLE_ID}}`)]);

  // Raw collections (collectionRows): every page read, then judged whole.
  const roleAssociation = (pages) => {
    const byPath = {};
    pages.forEach((value, index) => {
      const next = index + 1 < pages.length ? ASSOCIATION_PAGE_2.replace('p2', `p${index + 2}`) : undefined;
      byPath[index === 0 ? ASSOCIATION : ASSOCIATION_PAGE_2.replace('p2', `p${index + 1}`)] = page(value, next);
    });
    return byPath;
  };
  const appRoles = (client) => nk.readAppRoles(client, { appId: APP_ID });
  out.appRolesTwoPages = await rawCase(nk, appRoles, roleAssociation([[role(ROLE_ID)], [role(GUID('a', 2))]]));
  out.appRolesNone = await rawCase(nk, appRoles, roleAssociation([[]]));
  for (const [label, pages] of Object.entries(OVERLAP_CASES)) out[`appRoles_${label}`] = await rawCase(nk, appRoles, roleAssociation(pages));
  // A bad id on page one and an unreadable page two: the page's own error, after both requests - the rows are judged only once every
  // page is in, so an early verdict on page one cannot hide the page that was never read.
  out.appRolesBadThenUnreadable = await rawCase(nk, appRoles, { [ASSOCIATION]: page([role('not-a-guid')], ASSOCIATION_PAGE_2), [ASSOCIATION_PAGE_2]: { status: 200, headers: {}, body: { rows: [] } } });
  out.appRolesRefused = await rawCase(nk, appRoles, { [ASSOCIATION]: { status: 403, headers: {}, body: { error: { code: '0x80040220', message: 'The user is not a member of the organization.' } } } });
  const dependents = `/RetrieveDependenciesForDelete(ObjectId=${APP_ID},ComponentType=80)`;
  out.dependents = await rawCase(nk, (client) => nk.readDependentsForDelete(client, { objectId: APP_ID, componentType: 80 }), { [dependents]: page([{ dependencyid: DEP_ID(1) }, { dependencyid: DEP_ID(2) }]) });
  out.dependentsRepeated = await rawCase(nk, (client) => nk.readDependentsForDelete(client, { objectId: APP_ID, componentType: 80 }), { [dependents]: page([{ dependencyid: DEP_ID(1) }, { dependencyid: DEP_ID(1) }]) });

  // Metadata by name.
  const tablePath = "/EntityDefinitions(LogicalName='account')?$select=MetadataId,PrimaryNameAttribute";
  const readAccount = (client) => nk.readTable(client, { table: 'account', select: ['MetadataId', 'PrimaryNameAttribute'] });
  out.table = await rawCase(nk, readAccount, { [tablePath]: { status: 200, headers: {}, body: { MetadataId: TABLE_ID, PrimaryNameAttribute: 'name' } } });
  out.tableAbsent = await rawCase(nk, readAccount, {});
  out.tableFailed = await rawCase(nk, readAccount, { [tablePath]: { status: 503, headers: {}, body: { error: { code: '0x80044151', message: 'SQL timeout expired.' } } } });
  out.tableNoId = await rawCase(nk, readAccount, { [tablePath]: { status: 200, headers: {}, body: { PrimaryNameAttribute: 'name' } } });
  out.tableIdBraced = await rawCase(nk, readAccount, { [tablePath]: { status: 200, headers: {}, body: { MetadataId: `{${TABLE_ID}}` } } });
  out.tableBodyList = await rawCase(nk, readAccount, { [tablePath]: { status: 200, headers: {}, body: [] } });
  out.tableNoAnswer = await rawCase(nk, readAccount, { [tablePath]: null });
  out.column = await rawCase(nk, (client) => nk.readColumn(client, { table: 'account', column: 'name' }), { "/EntityDefinitions(LogicalName='account')/Attributes(LogicalName='name')?$select=MetadataId": { status: 200, headers: {}, body: { MetadataId: GUID('7', 2) } } });
  out.relationship = await rawCase(nk, (client) => nk.readRelationship(client, { schemaName: 'contoso_Account_Contact' }), { "/RelationshipDefinitions(SchemaName='contoso_Account_Contact')?$select=MetadataId": { status: 200, headers: {}, body: { MetadataId: GUID('7', 3) } } });

  out.identity = await identityAnswers(nk);
  out.reads = await readAnswers(nk);
  out.timing = await timingAnswers(nk);
  out.foreignErrors = await foreignErrorAnswers(nk);
  out.once = await onceAnswers(nk);
  return out;
}

// What a reader reads ONCE and only when it needs it, against ports and answers that would answer differently if asked again.
//   topShifting      a top-one answer whose row zero is another row the second time it is read: the reader hands back the row it
//                    judged, and reads the length and the row once each
//   topLength*       a top-one or paged answer whose length cannot be read: refused, never taken for "no rows"
//   rawOwnIterator   a page whose `value` has an own iterator that yields nothing: the role on the page is still read, by index
//   raw*Getter*      a client whose chain / getAbsolute / apiUrl is a getter: asked only when a page needs it, once, and its error kept
//   meta404Body      a 404 whose body is a throwing getter: null, the body never read
//   dependentsInt32Max  the largest component type an Edm.Int32 holds is sent as given
async function onceAnswers(nk) {
  const out = {};
  const count = {};
  const tick = (name) => { count[name] = (count[name] || 0) + 1; };
  const shifting = (first, later, label) => {
    const reads = {};
    const proxy = new Proxy([first], {
      getOwnPropertyDescriptor(target, key) {
        reads[key] = (reads[key] || 0) + 1;
        const own = Reflect.getOwnPropertyDescriptor(target, key);
        if (key === '0' && reads[key] > 1) return { value: later, writable: true, enumerable: true, configurable: true };
        return own;
      },
    });
    out[`${label}Reads`] = reads;
    return proxy;
  };
  const later = { appmoduleid: GUID('e', 9), uniquename: 'someone_else' };
  out.topShifting = await outcomeOf(nk, () => nk.readApp({ queryRecords: async () => shifting({ appmoduleid: APP_ID }, later, 'topShifting') }, 'contoso_app'));
  const unreadableLength = (rows) => new Proxy(rows, {
    getOwnPropertyDescriptor(target, key) {
      if (key === 'length') throw new Error('length unreadable');
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
  });
  out.topLengthUnreadable = await outcomeOf(nk, () => nk.readApp({ queryRecords: async () => unreadableLength([{ appmoduleid: APP_ID }]) }, 'contoso_app'));
  out.pagedLengthUnreadable = await outcomeOf(nk, () => nk.readRolesByName({ queryRecords: async () => unreadableLength([{ roleid: ROLE_ID }]) }, { name: 'Agent' }));

  const quiet = [{ roleid: ROLE_ID }];
  Object.defineProperty(quiet, Symbol.iterator, { value: function* nothing() { tick('ownIterator'); } });
  out.rawOwnIterator = await rawCase(nk, (client) => nk.readAppRoles(client, { appId: APP_ID }), { [ASSOCIATION]: page(quiet) });

  // A raw client whose getAbsolute and apiUrl are counting getters; `fail` makes either throw when it is asked.
  const lazyClient = (pages, fail = {}) => ({
    get: async (path) => pages[path],
    get getAbsolute() { tick('getAbsolute'); if (fail.getAbsolute) throw fail.getAbsolute; return async (url) => pages[url]; },
    get apiUrl() { tick('apiUrl'); if (fail.apiUrl) throw fail.apiUrl; return (path) => `${ORIGIN}/api/data/v9.2${path}`; },
  });
  const onePage = { [ASSOCIATION]: page([{ roleid: ROLE_ID }]) };
  const twoPages = { [ASSOCIATION]: page([{ roleid: ROLE_ID }], ASSOCIATION_PAGE_2), [ASSOCIATION_PAGE_2]: page([{ roleid: GUID('a', 2) }]) };
  const twoThenThree = { ...twoPages, [ASSOCIATION_PAGE_2]: page([{ roleid: GUID('a', 2) }], ASSOCIATION_PAGE_2.replace('p2', 'p3')), [ASSOCIATION_PAGE_2.replace('p2', 'p3')]: page([{ roleid: GUID('a', 3) }]) };
  const refused = { [ASSOCIATION]: { status: 403, headers: {}, body: { error: { message: 'The user is not a member of the organization.' } } } };
  const lazy = async (label, pages, fail) => {
    for (const key of Object.keys(count)) delete count[key];
    const thrown = fail && (fail.getAbsolute || fail.apiUrl);
    const answer = await outcomeOf(nk, () => nk.readAppRoles(lazyClient(pages, fail), { appId: APP_ID }), thrown);
    out[label] = { ...answer, count: { ...count } };
  };
  await lazy('rawOnePage', onePage);
  await lazy('rawTwoPages', twoPages);
  await lazy('rawThreePages', twoThenThree);
  await lazy('rawRefused', refused);
  await lazy('rawGetAbsoluteGetterThrows', twoPages, { getAbsolute: new Error('getAbsolute getter failed') });
  await lazy('rawApiUrlGetterThrows', refused, { apiUrl: new Error('apiUrl getter failed') });
  const chainThrows = new Error('chain getter failed');
  out.rawChainGetterThrows = await outcomeOf(nk, () => nk.readAppRoles({ get chain() { throw chainThrows; }, get: async () => page([]) }, { appId: APP_ID }), chainThrows);

  let bodyReads = 0;
  out.meta404Body = await outcomeOf(nk, () => nk.readTable({ get: async () => ({ status: 404, get body() { bodyReads += 1; throw new Error('body read'); } }) }, { table: 'account' }));
  out.meta404Body.bodyReads = bodyReads;

  const int32Max = `/RetrieveDependenciesForDelete(ObjectId=${APP_ID},ComponentType=2147483647)`;
  out.dependentsInt32Max = await rawCase(nk, (client) => nk.readDependentsForDelete(client, { objectId: APP_ID, componentType: 2147483647 }), { [int32Max]: page([]) });
  return out;
}

// The reader hands back what the port answered: the same array or row, not frozen, its own properties as they were.
async function identityAnswers(nk) {
  const shape = (value) => ({ frozen: Object.isFrozen(value), keys: Reflect.ownKeys(value).map(String) });
  const row = { appmoduleid: APP_ID };
  const top = withHasMore([row], false);
  const gotRow = await nk.readApp({ queryRecords: async () => top }, 'contoso_app');
  const rows = withHasMore([{ roleid: ROLE_ID }, { roleid: GUID('a', 2) }], false);
  const gotRows = await nk.readRolesByName({ queryRecords: async () => rows }, { name: 'Agent' });
  const body = { MetadataId: TABLE_ID };
  const gotBody = await nk.readTable({ get: async () => ({ status: 200, body }) }, { table: 'account' });
  const hasMore = Object.getOwnPropertyDescriptor(gotRows, 'hasMore');
  return {
    row: { same: gotRow === row, ...shape(gotRow) },
    rows: { same: gotRows === rows, ...shape(gotRows), hasMore: { value: hasMore.value, enumerable: hasMore.enumerable, writable: hasMore.writable } },
    body: { same: gotBody === body, ...shape(gotBody) },
  };
}

// What a reader reads of its ports and of the answer: each port member once, and nothing of the answer through a getter or an
// iterator. Every read is counted; the answer's getters would say "more rows" and "another id" if they were asked.
async function readAnswers(nk) {
  const count = {};
  const tick = (name) => { count[name] = (count[name] || 0) + 1; };
  const out = {};
  // The SDK's queryRecords behind a counting getter: not a member the records family holds, so never asked and refused.
  const sdk = { get queryRecords() { tick('queryRecords'); return async () => [{ appmoduleid: APP_ID }]; } };
  out.portRead = await outcomeOf(nk, () => nk.readApp(sdk, 'contoso_app'));
  // An answer whose hasMore, row and id are getters, and whose iterator throws.
  const answer = (rows) => {
    Object.defineProperty(rows, 'hasMore', { get() { tick('hasMore'); return true; }, enumerable: false });
    Object.defineProperty(rows, Symbol.iterator, { value() { tick('iterator'); throw new Error('iterated'); } });
    return rows;
  };
  out.hasMoreGetter = await outcomeOf(nk, () => nk.readRolesByName({ queryRecords: async () => answer([{ roleid: ROLE_ID }]) }, { name: 'Agent' }));
  const rowGetter = answer([]);
  Object.defineProperty(rowGetter, '0', { get() { tick('row'); return { roleid: ROLE_ID }; }, enumerable: true });
  out.rowGetter = await outcomeOf(nk, () => nk.readRolesByName({ queryRecords: async () => rowGetter }, { name: 'Agent' }));
  const idGetter = { get roleid() { tick('id'); return ROLE_ID; } };
  out.idGetter = await outcomeOf(nk, () => nk.readRolesByName({ queryRecords: async () => answer([idGetter]) }, { name: 'Agent' }));
  out.topIterator = await outcomeOf(nk, () => nk.readApp({ queryRecords: async () => answer([{ appmoduleid: APP_ID }]) }, 'contoso_app'));
  // A raw client: chain() called once, and get, getAbsolute and apiUrl of what it answers each read once, over two pages.
  const client = {
    get chain() {
      tick('chain');
      return () => {
        tick('chainCall');
        const pages = { [ASSOCIATION]: page([{ roleid: ROLE_ID }], ASSOCIATION_PAGE_2), [ASSOCIATION_PAGE_2]: page([{ roleid: GUID('a', 2) }]) };
        return {
          get get() { tick('get'); return async (path) => pages[path]; },
          get getAbsolute() { tick('getAbsolute'); return async (url) => pages[url]; },
          get apiUrl() { tick('apiUrl'); return (path) => `${ORIGIN}/api/data/v9.2${path}`; },
        };
      };
    },
  };
  out.chainRead = await outcomeOf(nk, () => nk.readAppRoles(client, { appId: APP_ID }));
  out.count = count;
  return out;
}

// When the request is made: in the turn of the call, before the reader first awaits (a sentinel pushed right after the call lands
// after it); and two identical calls at the same moment on two ports are two requests, each answered by its own port.
async function timingAnswers(nk) {
  const log = [];
  const sdkOf = (name, rows) => ({ queryRecords: async (entity) => { log.push(`${name}:${entity}`); return rows; } });
  const first = nk.readApp(sdkOf('a', [{ appmoduleid: APP_ID }]), 'contoso_app');
  log.push('sentinel');
  const second = nk.readApp(sdkOf('b', [{ appmoduleid: GUID('e', 2) }]), 'contoso_app');
  const raw = nk.readAppRoles({ get: async (path) => { log.push(`raw:${path}`); return page([]); } }, { appId: APP_ID });
  log.push('sentinel2');
  const meta = nk.readTable({ get: async (path) => { log.push(`meta:${path}`); return { status: 404, body: {} }; } }, { table: 'account' });
  log.push('sentinel3');
  const [a, b] = await Promise.all([first, second, raw, meta]);
  return { log, a: a.appmoduleid, b: b.appmoduleid };
}

// An error a port throws passes through as the same object, whatever it carries: a public `code` that spells one of the readers'
// codes, or a Symbol property named like theirs, is not one of them.
async function foreignErrorAnswers(nk) {
  const out = {};
  const spelled = new Error('a port failed');
  spelled.code = 'READ_ID_REPEATED';
  out.spelledCode = await outcomeOf(nk, () => nk.readApp({ queryRecords: async () => { throw spelled; } }, 'contoso_app'), spelled);
  const lookAlike = new Error('a port failed');
  Object.defineProperty(lookAlike, Symbol('the refusal code of a read by natural key'), { value: 'READ_ID_REPEATED' });
  out.lookAlike = await outcomeOf(nk, () => nk.readRolesByName({ queryRecords: async () => { throw lookAlike; } }, { name: 'Agent' }), lookAlike);
  const transport = new Error('socket hang up');
  out.transport = await outcomeOf(nk, () => nk.readTable({ get: async () => { throw transport; } }, { table: 'account' }), transport);
  const page2 = new Error('page two failed');
  out.pageTwo = await outcomeOf(nk, () => nk.readAppRoles({ get: async () => page([{ roleid: ROLE_ID }], ASSOCIATION_PAGE_2), getAbsolute: async () => { throw page2; } }, { appId: APP_ID }), page2);
  out.notAnError = await outcomeOf(nk, async () => nk.naturalKeyCodeOf({ code: 'READ_ID_REPEATED' }) === undefined && nk.naturalKeyCodeOf(null) === undefined && nk.naturalKeyCodeOf('READ_ID_REPEATED') === undefined);
  return out;
}
module.exports = { overlapAnswers, readerAnswers, OVERLAP_CASES, ORIGIN, APP_ID, ROLE_ID, ROOT_BU, ASSOCIATION, ASSOCIATION_PAGE_2, plain, settled };
