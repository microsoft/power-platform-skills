'use strict';
// The functions the read scripts export to other modules and tests, called with the inputs those callers pass — and with the odd ones
// a caller could (a mixed-case name, a value of the wrong type, a read that fails) — over an in-memory Dataverse. Each vector answers
// what came back (or what was thrown: its class, code, status and message) and the requests it sent, so the script's export can be
// held to what it did before its logic moved into the engine (scripts/tests/cli/reads-exports-pinned.test.js).
// `load(name)` answers the module a script name stands for: the script itself, or (when the pins are recorded) its earlier copy.
const fs = require('node:fs');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { sdkErrorName } = require('./sdk-error-name.js');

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

// An SDK error is named by its export (helpers/sdk-error-name.js: the bundle's minified class names move with every SDK bump).
const className = (err) => (err && err.constructor ? sdkErrorName(err) || err.constructor.name : typeof err);

const thrown = (err) => ({
  threw: {
    class: className(err),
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

// plan-app-promotion.js: planFromFlags(flags, clients) — the flags its callers pass and odd ones, each file it names written fresh.
// The source and target clients record their requests apart. Every answer and message here is fixed words, never a path.
const TARGET = 'https://contoso-test.crm.dynamics.com';
const promotionVector = (label, flagsOf, files = {}) => vector(`planFromFlags ${label}`, async (load) => {
  const { makeTempDir } = require('./temp-dirs.js');
  const { solutionZip } = require('./reads-pin-cases.js');
  const path = require('node:path');
  const dir = makeTempDir('reads-export-promotion-');
  const at = (name) => path.join(dir, name);
  for (const [name, data] of Object.entries({ 'solution.zip': solutionZip(), ...files })) fs.writeFileSync(at(name), data);
  const source = org(() => undefined);
  const target = org(() => undefined);
  const result = await outcome(() => load('plan-app-promotion').planFromFlags(flagsOf(at), { source: source.client, target: target.client }));
  return { ...result, requests: { source: source.requests, target: target.requests } };
});
const flagsWith = (extra) => (at) => ({ 'source-env': ENV, 'target-env': TARGET, package: at('solution.zip'), app: 'contoso_support', ...extra(at) });
promotionVector('a package nobody answers', flagsWith(() => ({})));
promotionVector('every switch and a mode', flagsWith((at) => ({ mode: 'managed', settings: at('settings.json'), requirements: at('requirements.json'), 'acknowledge-non-atomic-import': true, 'overwrite-unmanaged-customizations': true, 'publish-workflows': true, 'publish-app': true })),
  { 'settings.json': '\uFEFF{"EnvironmentVariables":[{"SchemaName":"contoso_A","Value":"v"}],"ConnectionReferences":[{"LogicalName":"contoso_c","ConnectionId":"c1"}]}', 'requirements.json': '[]' });
promotionVector('switches as strings', flagsWith(() => ({ 'acknowledge-non-atomic-import': 'yes', 'publish-app': 1 })));
promotionVector('not a zip', flagsWith(() => ({})), { 'solution.zip': 'PK\u0003\u0004 not really a zip\n' });
promotionVector('an empty package', flagsWith(() => ({})), { 'solution.zip': '' });
promotionVector('a missing package', flagsWith((at) => ({ package: at('missing.zip') })));
promotionVector('no package', flagsWith(() => ({ package: undefined })));
promotionVector('unreadable settings', flagsWith((at) => ({ settings: at('missing.json') })));
promotionVector('settings not JSON', flagsWith((at) => ({ settings: at('settings.json') })), { 'settings.json': '{ nope' });
promotionVector('settings an array', flagsWith((at) => ({ settings: at('settings.json') })), { 'settings.json': '[]' });
promotionVector('settings variables not a list', flagsWith((at) => ({ settings: at('settings.json') })), { 'settings.json': '{"EnvironmentVariables":{}}' });
promotionVector('settings null', flagsWith((at) => ({ settings: at('settings.json') })), { 'settings.json': 'null' });
promotionVector('unreadable requirements', flagsWith((at) => ({ requirements: at('missing.json') })));
promotionVector('requirements not a list', flagsWith((at) => ({ requirements: at('requirements.json') })), { 'requirements.json': '{}' });
promotionVector('a bad mode', flagsWith(() => ({ mode: 'Managed' })));
promotionVector('no app', flagsWith(() => ({ app: undefined })));
promotionVector('an empty app', flagsWith(() => ({ app: '' })));
promotionVector('a number for app', flagsWith(() => ({ app: 7 })));
promotionVector('a bad source env', flagsWith(() => ({ 'source-env': 'https://contoso.crm.dynamics.com/x' })));
promotionVector('no target env', flagsWith(() => ({ 'target-env': undefined })));
promotionVector('a mixed-case env', flagsWith(() => ({ 'source-env': 'https://Contoso.CRM.dynamics.com' })));

// Arguments of unusual types, for every export: a number, an object, an array, null, undefined, a frozen bag, and a bag whose values
// are getters (how many times each is read is part of the answer, as a caller's getter can have effects).
function counted(values) {
  const reads = {};
  const bag = {};
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(bag, key, { enumerable: true, get() { reads[key] = (reads[key] || 0) + 1; return value; } });
  }
  return { bag, reads };
}
const withReads = (route, values, call) => async (load) => {
  const { bag, reads } = counted(values);
  const answer = await over(route, (l, client) => call(l, client, bag))(load);
  return { ...answer, reads };
};

for (const [label, args] of [
  ['terms a number', { terms: 42 }],
  ['terms an object', { terms: { a: 1 } }],
  ['terms an empty object', { terms: {} }],
  ['terms true', { terms: true }],
  ['terms null', { terms: null }],
  ['terms a string, exact', { terms: 'account', exact: true }],
  ['terms a number, exact', { terms: 42, exact: true }],
  ['terms a string beyond the BMP', { terms: 'a\u{1F600}' }],
  ['terms array-like', { terms: { length: 1, 0: 'account' } }],
  ['terms array-like, exact', { terms: { length: 1, 0: 'account' }, exact: true }],
  ['terms holding a number', { terms: [42] }],
  ['terms holding null, exact', { terms: [null], exact: true }],
  ['terms holding an array', { terms: [['account']] }],
  ['args null', null],
  ['args a number', 42],
  ['args a string', 'account'],
  ['args an array', ['account']],
  ['exact null', { terms: ['account'], exact: null }],
  ['exact an object', { terms: ['account'], exact: {} }],
  ['type a number', { type: 42 }],
  ['type an array', { type: ['custom'] }],
  ['a frozen bag', Object.freeze({ terms: Object.freeze(['ACCOUNT', 'nope']), exact: true, type: 'all' })],
]) vector(`readTables odd: ${label}`, over(tables, (load, client) => load('list-tables').readTables(ENV, args, client)));
vector('readTables odd: a getter-backed bag, exact', withReads(tables, { terms: ['account', 'nope'], exact: true, type: 'standard' }, (load, client, bag) => load('list-tables').readTables(ENV, bag, client)));
vector('readTables odd: a getter-backed bag', withReads(tables, { terms: ['a', 'T'], type: 'custom' }, (load, client, bag) => load('list-tables').readTables(ENV, bag, client)));
vector('readTables odd: a getter-backed bag with a string', withReads(tables, { terms: 'ac', exact: false }, (load, client, bag) => load('list-tables').readTables(ENV, bag, client)));
vector('searchTerms odd', async (load) => outcome(() => [undefined, {}, [], ['a,b'], { toString: () => 'x, y' }, true, Object.freeze(['c'])].map((s) => {
  try { return load('list-tables').searchTerms(s); } catch (err) { return thrown(err); }
})));

for (const [label, env] of [['null', null], ['a number', 42], ['undefined', undefined], ['not a URL', 'contoso'], ['an object', {}]]) {
  vector(`readLanguages odd env: ${label}`, over(languages, (load, client) => load('list-languages').readLanguages(env, client)));
}

for (const [label, flags] of [
  ['flags null', null],
  ['flags a number', 42],
  ['flags an array', [ENV]],
  ['solution an array', { env: ENV, solution: ['ContosoCore'] }],
  ['solution an object', { env: ENV, solution: { name: 'ContosoCore' } }],
  ['solution null', { env: ENV, solution: null }],
  ['include-artifacts null', { env: ENV, solution: 'ContosoCore', 'include-artifacts': null }],
  ['include-artifacts true', { env: ENV, solution: 'ContosoCore', 'include-artifacts': true }],
  ['env a number', { env: 42, solution: 'ContosoCore' }],
  ['a frozen bag', Object.freeze({ env: ENV, solution: 'ContosoCore' })],
]) vector(`inspectFromFlags odd: ${label}`, over(solutions, (load, client) => load('solutions').inspectFromFlags(flags, client)));
vector('inspectFromFlags odd: undefined flags', over(solutions, (load, client) => load('solutions').inspectFromFlags(undefined, client)));
vector('inspectFromFlags odd: a getter-backed bag', withReads(solutions, { env: ENV, solution: 'ContosoCore', 'include-artifacts': true }, (load, client, bag) => load('solutions').inspectFromFlags(bag, client)));

vector('list-custom-apis helpers odd', async (load) => outcome(() => {
  const m = load('list-custom-apis');
  const probe = (fn, inputs) => inputs.map((i) => { try { return { in: String(i.map((v) => typeof v)), out: fn(...i) ?? null }; } catch (err) { return { in: String(i.map((v) => typeof v)), ...thrown(err) }; } });
  const odd = [[undefined], [{}], [[]], [1.5], [-1], ['x'], [true], [Object.freeze({})]];
  return {
    bindingTypeLabel: probe(m.bindingTypeLabel, odd),
    mapParameterKind: probe(m.mapParameterKind, odd),
    buildCustomApiFilter: probe(m.buildCustomApiFilter, [...odd, [null], ['account'], [[42]], [['']], [[null]], [Object.freeze(['Account'])]]),
    parameterKindsFromRows: probe(m.parameterKindsFromRows, [...odd, [null], [[null]], [[{}]], [[{ uniquename: 'A', type: '5' }]], [Object.freeze([Object.freeze({ uniquename: 'B', type: 7 })])]]),
    toCustomApiEntry: probe(m.toCustomApiEntry, [...odd, [null], [{ uniquename: 'contoso_C', CustomAPIRequestParameters: null, CustomAPIResponseProperties: {} }], [{ uniquename: 42, bindingtype: '1', isfunction: 'yes' }]]),
  };
}));

vector('write-app-spec-doc designGaps odd', async (load) => outcome(() => [
  [undefined], [42], ['spec'], [Object.freeze({ schemaVersion: 2, tables: Object.freeze([]) })], [{}, null], [{}, 42], [{ tables: null }], [{ tables: {} }], [{ personas: 'x' }], [{ tables: [null] }],
].map((args) => { try { return load('write-app-spec-doc').designGaps(...args); } catch (err) { return thrown(err); } })));
vector('write-app-spec-doc discoverAppAccess odd', async (load) => outcome(async () => {
  const m = load('write-app-spec-doc');
  const settle = async (call) => { try { return await call(); } catch (err) { return thrown(err); } };
  return [
    await settle(() => m.discoverAppAccess(ENV, undefined)),
    await settle(() => m.discoverAppAccess(ENV, 42)),
    await settle(() => m.discoverAppAccess(ENV, [])),
    await settle(() => m.discoverAppAccess(null, {})),
    await settle(() => m.discoverAppAccess(42, {})),
    await settle(() => m.discoverAppAccess(undefined, {})),
    await settle(() => m.discoverAppAccess(ENV, Object.freeze({}))),
  ];
}));

promotionVector('odd: flags null', () => null);
promotionVector('odd: flags a number', () => 42);
promotionVector('odd: flags an array', () => [ENV]);
promotionVector('odd: a frozen bag', (at) => Object.freeze(flagsWith(() => ({}))(at)));
promotionVector('odd: a package number', flagsWith(() => ({ package: 42 })));
promotionVector('odd: a package object', flagsWith(() => ({ package: {} })));
promotionVector('odd: a package array', flagsWith((at) => ({ package: [at('solution.zip')] })));
promotionVector('odd: settings a number', flagsWith(() => ({ settings: 42 })));
promotionVector('odd: requirements null', flagsWith(() => ({ requirements: null })));
promotionVector('odd: mode null', flagsWith(() => ({ mode: null })));
promotionVector('odd: mode a number', flagsWith(() => ({ mode: 42 })));
promotionVector('odd: app an object', flagsWith(() => ({ app: {} })));
promotionVector('odd: app an array', flagsWith(() => ({ app: ['contoso_support'] })));
promotionVector('odd: source env a number', flagsWith(() => ({ 'source-env': 42 })));
promotionVector('odd: switches null', flagsWith(() => ({ 'publish-app': null, 'acknowledge-non-atomic-import': {} })));
vector('planFromFlags odd: a getter-backed bag', async (load) => {
  const { makeTempDir } = require('./temp-dirs.js');
  const { solutionZip } = require('./reads-pin-cases.js');
  const path = require('node:path');
  const dir = makeTempDir('reads-export-promotion-');
  fs.writeFileSync(path.join(dir, 'solution.zip'), solutionZip());
  const { bag, reads } = counted({ 'source-env': ENV, 'target-env': TARGET, package: path.join(dir, 'solution.zip'), app: 'contoso_support', mode: 'managed', 'publish-app': true });
  const source = org(() => undefined);
  const target = org(() => undefined);
  const result = await outcome(() => load('plan-app-promotion').planFromFlags(bag, { source: source.client, target: target.client }));
  return { ...result, requests: { source: source.requests, target: target.requests }, reads };
});

async function runVectors(load) {
  const out = {};
  for (const [name, run] of VECTORS) out[name] = await run(load);
  return out;
}

module.exports = { runVectors, VECTORS, ENV };
