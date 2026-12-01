'use strict';
// The functions the read scripts export to other modules and tests, called with the inputs those callers pass — and with the odd ones
// a caller could (a mixed-case name, a value of the wrong type, a read that fails) — over an in-memory Dataverse. Each vector answers
// what came back (or what was thrown: its class, code, status and message) and the requests it sent, so the script's export can be
// held to what it did before its logic moved into the engine (scripts/tests/reads-exports-pinned.test.js).
// `load(name)` answers the module a script name stands for: the script itself, or (when the pins are recorded) its earlier copy.
const { createAzHttpClient } = require('../../lib/sdk-http-client.js');

const ENV = 'https://contoso.crm.dynamics.com';
const json = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** An HttpClient over `route(method, path)` → [status, body]; every request is recorded as `METHOD /path?query` (decoded). */
function org(route) {
  const requests = [];
  const request = async ({ url, method }) => {
    const u = decodeURIComponent(url).replace(ENV, '');
    requests.push(`${method} ${u}`);
    const [status, body] = route(method, u) || [404, { error: { code: '0x80040217', message: 'not found' } }];
    return json(status, body);
  };
  return { client: createAzHttpClient(ENV, { getToken: () => 'x'.repeat(48), request, sleep: async () => {} }), requests };
}

const TABLES = { value: [
  { LogicalName: 'account', SchemaName: 'Account', EntitySetName: 'accounts', DisplayName: { UserLocalizedLabel: { Label: 'Account' } }, IsCustomEntity: false },
  { LogicalName: 'cr_ticket', SchemaName: 'cr_Ticket', EntitySetName: 'cr_tickets', DisplayName: { UserLocalizedLabel: { Label: 'Ticket' } }, IsCustomEntity: true },
] };
const tables = (method, u) => (u.startsWith('/api/data/v9.2/EntityDefinitions') || u.startsWith('/api/data/v9.0/EntityDefinitions') ? [200, TABLES] : undefined);
const failing = (status, code) => () => [status, { error: { code, message: `the service said ${status}` } }];
const languages = (method, u) => {
  if (/RetrieveProvisionedLanguages/.test(u)) return [200, { RetrieveProvisionedLanguages: [1033, 1025] }];
  if (/RetrieveAvailableLanguages/.test(u)) return [200, { LocaleIds: [1033, 1025, 1036] }];
  if (/organizations/.test(u)) return [200, { value: [{ languagecode: 1033 }] }];
  return undefined;
};

const thrown = (err) => ({
  threw: {
    class: err && err.constructor ? err.constructor.name : typeof err,
    ...(err && err.code !== undefined ? { code: err.code } : {}),
    ...(err && err.statusCode !== undefined ? { statusCode: err.statusCode } : {}),
    message: String(err && err.message !== undefined ? err.message : err),
  },
});

async function outcome(fn) {
  try {
    return { value: JSON.parse(JSON.stringify((await fn()) ?? null)) };
  } catch (err) {
    return thrown(err);
  }
}

/** [name, async (load) => record] — one per vector. */
const VECTORS = [];
const vector = (name, run) => VECTORS.push([name, run]);
const over = (route, call) => async (load) => {
  const o = org(route);
  const result = await outcome(() => call(load, o.client));
  return { ...result, requests: o.requests };
};

// list-tables.js: readTables(env, args, httpClient), searchTerms(search)
for (const [label, args] of [
  ['no args', undefined],
  ['mixed-case terms', { terms: ['Account', 'CR_TICKET'] }],
  ['exact, mixed case, one missing', { terms: ['ACCOUNT', 'incident'], exact: true }],
  ['exact without terms', { exact: true }],
  ['exact as a string', { terms: ['account'], exact: 'yes' }],
  ['terms as a string', { terms: 'account' }],
  ['type custom', { type: 'custom' }],
  ['type standard', { terms: ['a'], type: 'standard' }],
  ['type Custom (mixed case)', { type: 'Custom' }],
  ['type empty', { type: '' }],
  ['type null', { type: null }],
]) vector(`readTables ${label}`, over(tables, (load, client) => load('list-tables').readTables(ENV, args, client)));
vector('readTables a failed read', over(failing(403, '0x80040220'), (load, client) => load('list-tables').readTables(ENV, { terms: ['a', 'b'] }, client)));
vector('readTables an unreadable answer', over(() => [200, {}], (load, client) => load('list-tables').readTables(ENV, {}, client)));
vector('searchTerms', async (load) => outcome(() => ['a, B ,,b', '', ' , ', 'Account,account', 42, null].map((s) => load('list-tables').searchTerms(s))));

// list-languages.js: readLanguages(env, httpClient)
vector('readLanguages', over(languages, (load, client) => load('list-languages').readLanguages(ENV, client)));
vector('readLanguages a failed read', over(failing(401, 'Unauthorized'), (load, client) => load('list-languages').readLanguages(ENV, client)));
vector('readLanguages an unreadable answer', over(() => [200, {}], (load, client) => load('list-languages').readLanguages(ENV, client)));

// solutions.js: inspectFromFlags(flags, httpClient)
const solutions = (method, u) => (u.startsWith('/api/data/v9.0/solutions?') ? [200, { value: [{ solutionid: '44444444-4444-4444-4444-444444444444', uniquename: 'ContosoCore', friendlyname: 'Contoso Core', version: '1.0.0.0', ismanaged: false, publisherid: { publisherid: '55555555-5555-5555-5555-555555555555', uniquename: 'contoso', customizationprefix: 'contoso', customizationoptionvalueprefix: 10000 } }] }] : undefined);
for (const [label, flags] of [
  ['found', { env: ENV, solution: 'ContosoCore' }],
  ['padded name', { env: ENV, solution: '  ContosoCore  ' }],
  ['no solution', { env: ENV }],
  ['empty solution', { env: ENV, solution: '' }],
  ['a number for solution', { env: ENV, solution: 123 }],
  ['true for solution', { env: ENV, solution: true }],
  ['include-artifacts as a string', { env: ENV, solution: 'ContosoCore', 'include-artifacts': 'yes' }],
  ['mixed-case env', { env: 'https://Contoso.CRM.dynamics.com', solution: 'ContosoCore' }],
  ['no env', { solution: 'ContosoCore' }],
]) vector(`inspectFromFlags ${label}`, over(solutions, (load, client) => load('solutions').inspectFromFlags(flags, client)));
vector('inspectFromFlags a failed read', over(failing(500, '0x80040216'), (load, client) => load('solutions').inspectFromFlags({ env: ENV, solution: 'ContosoCore' }, client)));

// list-custom-apis.js: the pure helpers it has always exported.
vector('list-custom-apis helpers', async (load) => outcome(() => {
  const m = load('list-custom-apis');
  const probe = (fn, inputs) => inputs.map((i) => { try { return { in: i, out: fn(...i) ?? null }; } catch (err) { return { in: i, ...thrown(err) }; } });
  return {
    BINDING_TYPE: m.BINDING_TYPE,
    PARAMETER_KIND_BY_TYPE: m.PARAMETER_KIND_BY_TYPE,
    bindingTypeLabel: probe(m.bindingTypeLabel, [[0], [1], [2], [3], ['1'], [null]]),
    mapParameterKind: probe(m.mapParameterKind, [...Array.from({ length: 14 }, (_, i) => [i]), [99], ['5'], [null]]),
    buildCustomApiFilter: probe(m.buildCustomApiFilter, [[[]], [['account']], [['Account', 'contact']], [["o'brien"]], [undefined]]),
    parameterKindsFromRows: probe(m.parameterKindsFromRows, [[[]], [[{ uniquename: 'Target', type: 5, isoptional: true, logicalentityname: 'account' }, { uniquename: 'Count', type: 7 }]], [undefined]]),
    toCustomApiEntry: probe(m.toCustomApiEntry, [[{ uniquename: 'contoso_A', isprivate: false, bindingtype: 1, boundentitylogicalname: 'Account', isfunction: true, CustomAPIRequestParameters: [{ uniquename: 'Target', type: 5, logicalentityname: 'account' }], CustomAPIResponseProperties: [{ type: 3 }] }], [{ uniquename: 'contoso_B' }]]),
  };
}));

// write-app-spec-doc.js: designGaps(spec, options) and discoverAppAccess(env, spec) — the reads that make no request.
vector('write-app-spec-doc designGaps', async (load) => outcome(() => [
  [{}], [{ schemaVersion: 2, personas: [], tables: [{ logicalName: 'new_a', create: true }] }], [[]], [null],
].map((args) => { try { return load('write-app-spec-doc').designGaps(...args); } catch (err) { return thrown(err); } })));
vector('write-app-spec-doc discoverAppAccess', async (load) => outcome(async () => {
  const m = load('write-app-spec-doc');
  return [
    await m.discoverAppAccess(ENV, {}),
    await m.discoverAppAccess(ENV, { app: { name: 'Contoso' } }),
    await m.discoverAppAccess('not a url', { app: { uniqueName: 'contoso_App' } }),
    await m.discoverAppAccess('https://example.com', { app: { name: 'Contoso' }, solution: { publisherPrefix: 'cr' } }),
    await m.discoverAppAccess(ENV, null),
  ];
}));

async function runVectors(load) {
  const out = {};
  for (const [name, run] of VECTORS) out[name] = await run(load);
  return out;
}

module.exports = { runVectors, VECTORS, ENV };
