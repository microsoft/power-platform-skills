'use strict'; // @test area=hosts layer=root kind=behaviour
// The vendored SDK core in PLAIN V8: a fresh record-mode realm (helpers/strict-realm.js) that holds the ECMAScript built-ins and
// nothing a host adds - no `window`, `process`, timers, `crypto`, `URL`, `DOMParser` or `Buffer`, and no bootstrap installed first.
// The core is verified against cds-maker-sdk.provenance.json, loaded, and then used for real work: a table's metadata read, a form
// read whose FormXML is parsed (the XML library the core bundles, reached without a global), and a form create whose ids are
// minted. The only host it is given is the connection binding's four functions (cds-maker-sdk.d.ts `DataverseHost`): parseUrl,
// now, sleep, randomUUID.
//
// THE CONTRACT: Loads with nothing installed and writes no globals; optional probes find absent values.
// WHAT THIS IS NOT. This is narrower than a gate that fails on ANY read of a host global. The core's hosting steps look a host
// global up before they fall back to the SDK's stand-in, so in a bare realm the core reads names such as `define`, `window`,
// `process` and `Buffer` and is answered "absent" (the realm's record mode); in a realm that throws on such a read it does not
// load (its first read, of `define`, throws). What is
// held here instead: every such read is pinned by name, SEPARATELY at load (LOAD_TOUCHES) and in each operation (TABLE_READ_TOUCHES,
// FORM_TOUCHES, RULE_TOUCHES) - a new probe in any of them fails - the names a bare host must never be asked for
// (NEVER_READ: timers, `URL`, `crypto`, `navigator`, `structuredClone`) are never read, the table read reads no global at all,
// and no global is ever written, a write later undone included. The last test holds the judge itself to each of those (`judge`).
// The realms of strict-sdk-realms.js and vendor-sdk-split.test.js install the host bootstrap first: they are complementary tests of
// what a hosted core does, not evidence that it loads bare.
//
// What is asserted, and why each:
//   - the exact transport trace (verb, path, and the keys of each body): a hosting change must not change a request;
//   - the read's answer carries what only the FormXML holds (a label and a field name that appear nowhere else), so a stand-in
//     that answers no DOM, or a parse that went somewhere else, is seen in the data and not only in a missing global;
//   - every id the create sends is one the injected `randomUUID` minted, and it minted at least one: an ambient id source
//     (`crypto.randomUUID`, `Math.random`) would write ids this test never handed out;
//   - no global is written at any point (the realm traps a write as it happens, so one made and undone is still seen), and no
//     global is left behind;
//   - the names the core probes and finds absent are pinned, at load and per operation. Absence is the answer a bare host gives;
//     a new probe is a change in what the core asks of its host, to be looked at before it is re-pinned.
// A business rule is created as well: its ids come from a designer package with its own `uuid` import, which the vendor build
// routes to the SDK's id source; without that route the designer draws from Web Crypto, which a bare host does not have.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createStrictRealm } = require('./helpers/strict-realm.js');
const { loadBare } = require('../../scripts/tests/helpers/bare-context.js');
const { CORE, readVerifiedCore } = require('../../scripts/tests/helpers/sdk-host-bootstrap.js');

const ORG = 'https://contoso.crm.dynamics.com';
const FORM = '22222222-2222-4222-8222-222222222222';
const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
// FormXML whose tab label ('Conduct record') and field ('contoso_badge') occur nowhere but in this text.
const FORMXML = '<form><tabs><tab name="conduct" id="{aaaaaaaa-0000-4000-8000-000000000001}"><labels><label description="Conduct record" languagecode="1033"/></labels>'
  + '<columns><column width="100%"><sections><section name="badges" id="{aaaaaaaa-0000-4000-8000-000000000002}"><labels><label description="Badges" languagecode="1033"/></labels>'
  + '<rows><row><cell id="{aaaaaaaa-0000-4000-8000-000000000003}"><labels><label description="Badge" languagecode="1033"/></labels>'
  + '<control id="contoso_badge" classid="{4273EDBD-AC1D-40d3-9FB2-095C621B552D}" datafieldname="contoso_badge"/></cell></row></rows></section></sections></column></columns></tab></tabs></form>';
// A table whose column 'contoso_badge' has a display name ('Badge number') that occurs nowhere but in this answer.
const TABLE_ROW = {
  MetadataId: 'aaaaaaaa-0000-4000-8000-0000000000aa', LogicalName: 'account', SchemaName: 'Account', EntitySetName: 'accounts', IsCustomEntity: false,
  PrimaryIdAttribute: 'accountid', PrimaryNameAttribute: 'name', DisplayName: { UserLocalizedLabel: { Label: 'Account' } },
  Attributes: [
    { LogicalName: 'accountid', AttributeType: 'Uniqueidentifier', AttributeTypeName: { Value: 'UniqueidentifierType' }, DisplayName: { UserLocalizedLabel: { Label: 'Account' } }, IsCustomAttribute: false, IsValidForUpdate: false, IsValidForRead: true },
    { LogicalName: 'contoso_badge', AttributeType: 'String', AttributeTypeName: { Value: 'StringType' }, DisplayName: { UserLocalizedLabel: { Label: 'Badge number' } }, IsCustomAttribute: true, IsValidForUpdate: true, IsValidForRead: true },
  ],
};
const FORM_ROW = { formid: FORM, name: 'Main', objecttypecode: 'account', type: 2, formxml: FORMXML, '@odata.etag': 'W/"1"' };

// A fresh realm, the verified core loaded into it with nothing installed. `Function` and `globalThis` are ECMAScript built-ins
// that every engine has (the strict realm removes them unless kept); code from text is left on, as plain V8 leaves it.
function bareCore() {
  const realm = createStrictRealm({ mode: 'record', keep: ['Function', 'globalThis'], codeFromStrings: true });
  const checked = readVerifiedCore();
  realm.register(CORE, 'sdk');
  const { exports: sdk } = loadBare({ files: [CORE], context: realm.context, readFile: () => checked });
  return { realm, sdk, loadEvents: realm.events.slice() };
}

// The four host functions, with the ids they mint kept so the test can tell its own from any other.
function hostFunctions() {
  const minted = [];
  return {
    minted,
    host: {
      parseUrl: (text) => { const url = new URL(text); return { protocol: url.protocol, host: url.host, origin: url.origin }; },
      randomUUID: () => { const id = `33333333-3333-4333-8333-${String(minted.length + 1).padStart(12, '0')}`; minted.push(id); return id; },
      now: () => 1700000000000,
      sleep: async () => undefined,
    },
  };
}

// A Dataverse that knows one form; every write is answered as created, with the id the write named.
function fakeDataverse(trail) {
  const answer = (verb, url, body) => {
    trail.push({ verb, path: url.slice(ORG.length), body });
    if (verb === 'GET' && url.includes('/systemforms(')) return { status: 200, headers: { etag: 'W/"1"' }, body: FORM_ROW };
    if (verb === 'GET' && url.includes("/EntityDefinitions(LogicalName='account')?")) return { status: 200, headers: {}, body: TABLE_ROW };
    if (verb === 'POST' && url.includes('CreateProcessWithWfomJson')) return { status: 200, headers: {}, body: { ProcessId: FORM } };
    if (verb === 'POST') return { status: 204, headers: { 'odata-entityid': `${ORG}/api/data/v9.0/systemforms(${(body && body.formid) || FORM})` }, body: null };
    return { status: 200, headers: {}, body: { value: [] } };
  };
  return {
    get: async (url) => answer('GET', url),
    post: async (url, body) => answer('POST', url, body),
    patch: async (url, body) => answer('PATCH', url, body),
    put: async (url, body) => answer('PUT', url, body),
    delete: async (url) => answer('DELETE', url),
  };
}

function memoryStorage() {
  const files = new Map();
  return {
    readText: async (key) => (files.has(key.join('/')) ? files.get(key.join('/')) : null),
    writeTextAtomic: async (key, text) => { files.set(key.join('/'), String(text)); },
    deleteFile: async (key) => { files.delete(key.join('/')); },
    deleteByPrefix: async (key) => { for (const name of [...files.keys()]) if (name.startsWith(key.join('/'))) files.delete(name); },
  };
}

// Host globals the core must never ask a bare host for, at load or in any operation here.
const NEVER_READ = ['navigator', 'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask', 'URL', 'crypto', 'structuredClone', 'document', 'performance'];
const readNames = (events) => [...new Set(events.filter((e) => e.kind === 'read').map((e) => e.name))];

const touches = (events) => [...new Set(events.map((e) => `${e.kind} ${e.name}`))].sort();
const writes = (events) => events.filter((e) => e.kind === 'write').map((e) => `${e.name} at ${e.file}:${e.line}`);
const shape = (trail) => trail.map(({ verb, path, body }) => `${verb} ${path}${body && typeof body === 'object' ? ` ${JSON.stringify(Object.keys(body).sort())}` : ''}`);

// What the core reads and finds absent while it loads. Each is an optional probe a bare host answers with nothing; a realm that
// fails on any read would fail on these (see WHAT THIS IS NOT above).
const LOAD_TOUCHES = [
  'clock Date.now',
  'installed Function',
  'read Buffer',
  'read __core-js_shared__',
  'read define',
  'read global',
  'read process',
  'read self',
  'read window',
];
// What each operation touches, pinned apart from the load's: a table's metadata read touches nothing at all; opening a connection
// and a workspace, then a form read (its FormXML parsed) and a form create, probe these and find them absent; a business rule's
// create and push probe these.
const TABLE_READ_TOUCHES = [];
const FORM_TOUCHES = [
  'ambient String.prototype.toLocaleUpperCase',
  'installed globalThis',
  'read Buffer',
  'read DOMParser',
  'read Node',
  'read TextEncoder',
];
const RULE_TOUCHES = [
  'installed globalThis',
  'read Buffer',
  'read TextEncoder',
];

// The one judge of the contract, over the realm's events from `from` on: no global written at ANY point since setup (a write is
// trapped as it happens, so one later undone is still here), none added, nothing touched from outside the core, no name a bare
// host must never be asked for, and the probes exactly the pinned ones. A run passes when this equals `passes(pinned)`.
const judge = (realm, from, pinned) => ({
  writes: writes(realm.events),
  newGlobals: realm.newGlobals(),
  notTheCore: realm.events.slice(from).filter((e) => e.owner !== 'sdk').map((e) => `${e.kind} ${e.name} (${e.owner})`),
  neverRead: readNames(realm.events).filter((name) => NEVER_READ.includes(name)),
  probes: touches(realm.events.slice(from)),
});
const passes = (pinned) => ({ writes: [], newGlobals: [], notTheCore: [], neverRead: [], probes: pinned });

test('the vendored core loads with nothing installed and writes no globals; optional probes find absent values - pinned at load', () => {
  const { realm, sdk } = bareCore();
  assert.equal(typeof sdk.createDataverseConnection, 'function');
  assert.equal(typeof sdk.createAuthoringSession, 'function');
  assert.deepEqual(judge(realm, 0, LOAD_TOUCHES), passes(LOAD_TOUCHES));
});

test('in plain V8 the core reads a table\'s metadata, reads a form through its XML library and creates one, with only the four host functions', async () => {
  const { realm, sdk } = bareCore();
  const mark = realm.events.length;
  const trail = [];
  const { host, minted } = hostFunctions();
  const connection = sdk.createDataverseConnection({ instanceUrl: ORG, httpClient: fakeDataverse(trail), host });
  const session = sdk.createAuthoringSession(connection, { workspaceStorage: memoryStorage() });
  await session.initWorkspace();

  // The table's metadata: what only the answer holds ('Badge number') comes back, every request is a read of that table, and the
  // read touches no global, not even one it would find absent.
  const tableMark = realm.events.length;
  const table = JSON.parse(JSON.stringify(await session.fetchEntityMetadata('account')));
  await realm.drain();
  assert.equal(table.entitySetName, 'accounts');
  assert.equal(table.attributes.find((a) => a.logicalName === 'contoso_badge').displayName, 'Badge number');
  assert.ok(trail.length > 0 && trail.every((t) => t.verb === 'GET' && t.path.startsWith("/api/data/v9.0/EntityDefinitions(LogicalName='account')")), JSON.stringify(shape(trail)));
  assert.deepEqual(judge(realm, tableMark, TABLE_READ_TOUCHES), passes(TABLE_READ_TOUCHES));
  trail.length = 0;

  const read = JSON.parse(JSON.stringify(await session.fetchArtifact('form', FORM)));
  assert.equal(read.tabs[0].label, 'Conduct record');
  assert.equal(read.tabs[0].columns[0].sections[0].label, 'Badges');
  assert.equal(read.tabs[0].columns[0].sections[0].rows[0].cells[0].control.fieldName, 'contoso_badge');
  const readTrail = trail.length;

  const created = await session.createArtifact('form', { name: 'Intake', entityLogicalName: 'account', formType: 'Main' });
  const pushed = JSON.parse(JSON.stringify(await session.pushArtifact('form', created.id)));
  assert.equal(pushed.outcome, 'saved');
  await realm.drain();

  assert.deepEqual(shape(trail), [
    `GET /api/data/v9.0/systemforms(${FORM})?$select=formid`,
    `GET /api/data/v9.0/systemforms(${FORM})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid%2Cformxml%2Cname%2Ctype%2Cobjecttypecode%2Cformpresentation%2Cformactivationstate%2Cuniquename%2Cdescription%2Cversionnumber`,
    `GET /api/data/v9.0/systemforms(${FORM})?$select=formid`,
    'POST /api/data/v9.0/systemforms?$select=formid ["formid","formxml","name","objecttypecode","type"]',
  ]);
  assert.equal(readTrail, 3);

  // Every id the create sent is one this test minted, and the create minted some.
  assert.ok(minted.length > 0, 'the core minted no id through the host');
  assert.ok(minted.includes(created.id), `the form's id ${created.id} is not one the host minted`);
  const post = trail[trail.length - 1].body;
  assert.equal(post.formid, created.id);
  const sent = [...new Set(post.formxml.match(GUID).map((id) => id.toLowerCase()))];
  assert.ok(sent.length > 0, 'the FormXML carries the ids of its tab, section and cells');
  assert.deepEqual(sent.filter((id) => !minted.includes(id)), [], 'an id in the FormXML came from somewhere other than the host');

  assert.deepEqual(judge(realm, mark, FORM_TOUCHES), passes(FORM_TOUCHES));
});

test('in plain V8 a business rule\'s ids, the designer package\'s included, are the host\'s', async () => {
  const { realm, sdk } = bareCore();
  const mark = realm.events.length;
  const trail = [];
  const { host, minted } = hostFunctions();
  const connection = sdk.createDataverseConnection({ instanceUrl: ORG, httpClient: fakeDataverse(trail), host });
  const session = sdk.createAuthoringSession(connection, { workspaceStorage: memoryStorage() });
  await session.initWorkspace();
  const rule = await session.createArtifact('businessRule', { name: 'Badge rule', entityLogicalName: 'account', scope: 'Entity', status: 'Draft' });
  await session.updateElement('businessRule', rule.id, '/rootCondition', {
    id: 'c1', displayName: 'If name is x', logic: 'AND',
    clauses: [{ id: 'cl1', field: 'name', fieldDisplayName: 'Name', operator: 'Equals', valueType: 'Value', value: 'x' }],
    trueBranch: [{ id: 'a1', kind: 'action', type: 'SetVisibility', displayName: 'Hide Fax', field: 'fax', value: 'false' }],
    falseBranch: [],
  });
  await session.pushArtifact('businessRule', rule.id);
  await realm.drain();

  const call = trail.find((t) => t.path.endsWith('/Microsoft.Dynamics.CRM.CreateProcessWithWfomJson'));
  assert.ok(call, `no create: ${JSON.stringify(shape(trail))}`);
  assert.ok(minted.includes(rule.id));
  assert.equal(call.body.Entity.workflowid, rule.id);
  const ids = [...new Set(`${JSON.stringify(call.body.Entity)}${call.body.WfomJson}`.match(GUID).map((id) => id.toLowerCase()))]
    .filter((id) => id !== '00000000-0000-0000-0000-000000000000');
  assert.ok(ids.length > 0);
  assert.deepEqual(ids.filter((id) => !minted.includes(id)), [], 'an id in the rule came from somewhere other than the host');
  assert.deepEqual(judge(realm, mark, RULE_TOUCHES), passes(RULE_TOUCHES));
  assert.ok(!realm.events.some((e) => e.name === 'crypto' || e.name === 'Math.random'), 'the rule drew on an ambient id source');
});
test('the judge fails a run on each thing the contract rejects: a write later undone, a new probe, a never-read name, another owner', () => {
  // Synthetic code in a realm made as bareCore's is, its frames owned by 'sdk' as the core's are. Each case is judged against the
  // pin it would have to match; only the clean one passes.
  const run = (code, { writable = [], owner = 'sdk' } = {}) => {
    const realm = createStrictRealm({ mode: 'record', keep: ['Function', 'globalThis'], codeFromStrings: true, writable });
    realm.evaluate(code, { filename: 'synthetic-core.js', owner });
    return realm;
  };
  const clean = run('typeof window === "undefined";');
  assert.deepEqual(judge(clean, 0, ['read window']), passes(['read window']));

  // A write made and undone leaves no new global, so a gate that looked only at what is left would pass it.
  for (const code of [
    'globalThis.__probe = 1; delete globalThis.__probe;',
    'Object.defineProperty(globalThis, "__probe", { value: 1, configurable: true }); delete globalThis.__probe;',
    'this.__probe = 1; delete this.__probe;',
  ]) {
    const undone = run(code, { writable: ['__probe'] });
    const verdict = judge(undone, 0, []);
    assert.deepEqual(verdict.newGlobals, [], code);
    assert.ok(verdict.writes.length > 0, code);
    assert.notDeepEqual(verdict, passes([]), code);
  }
  // A write the realm refuses is still judged: the trap records it before it throws.
  const refused = run('try { globalThis.__probe = 1; } catch (e) {}');
  assert.deepEqual(judge(refused, 0, []).writes.map((w) => w.split(' ')[0]), ['__probe']);

  // A probe the pin does not list, at load or in an operation, fails: the pins are compared whole, not as a subset.
  const probing = run('typeof window; typeof Deno;');
  assert.deepEqual(judge(probing, 0, ['read window']).probes, ['read Deno', 'read window']);
  assert.notDeepEqual(judge(probing, 0, ['read window']), passes(['read window']));
  const fewer = run('typeof window;');
  assert.notDeepEqual(judge(fewer, 0, ['read Deno', 'read window']), passes(['read Deno', 'read window']));

  // A name a bare host is never asked for fails even if someone pinned it.
  const timer = run('typeof setTimeout;');
  assert.deepEqual(judge(timer, 0, ['read setTimeout']).neverRead, ['setTimeout']);
  assert.notDeepEqual(judge(timer, 0, ['read setTimeout']), passes(['read setTimeout']));

  // A touch from code that is not the core's fails.
  const host = run('typeof window;', { owner: 'host' });
  assert.notDeepEqual(judge(host, 0, ['read window']), passes(['read window']));
});
