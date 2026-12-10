'use strict'; // @test area=hosts layer=root kind=behaviour
// The vendored SDK core in PLAIN V8: a fresh record-mode realm (helpers/strict-realm.js) that holds the ECMAScript built-ins and
// nothing a host adds - no `window`, `process`, timers, `crypto`, `URL`, `DOMParser` or `Buffer`, and no bootstrap installed first.
// The core is verified against cds-maker-sdk.provenance.json, loaded, and then used for real work: a form read whose FormXML is
// parsed (the XML library the core bundles, reached without a global), and a form create whose ids are minted. The only host it
// is given is the connection binding's four functions (cds-maker-sdk.d.ts `DataverseHost`): parseUrl, now, sleep, randomUUID.
//
// What is asserted, and why each:
//   - the exact transport trace (verb, path, and the keys of each body): a hosting change must not change a request;
//   - the read's answer carries what only the FormXML holds (a label and a field name that appear nowhere else), so a stand-in
//     that answers no DOM, or a parse that went somewhere else, is seen in the data and not only in a missing global;
//   - every id the create sends is one the injected `randomUUID` minted, and it minted at least one: an ambient id source
//     (`crypto.randomUUID`, `Math.random`) would write ids this test never handed out;
//   - no global is written at any point (the realm traps a write as it happens, so one made and undone is still seen), and no
//     global is left behind;
//   - the names the core probes and finds absent are pinned. Absence is the answer a bare host gives; a new probe is a change
//     in what the core asks of its host, to be looked at before it is re-pinned.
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

const touches = (events) => [...new Set(events.map((e) => `${e.kind} ${e.name}`))].sort();
const writes = (events) => events.filter((e) => e.kind === 'write').map((e) => `${e.name} at ${e.file}:${e.line}`);
const shape = (trail) => trail.map(({ verb, path, body }) => `${verb} ${path}${body && typeof body === 'object' ? ` ${JSON.stringify(Object.keys(body).sort())}` : ''}`);

// What the core reads and finds absent while it loads. Each is an optional probe a bare host answers with nothing.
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

test('the vendored core loads in plain V8 with nothing installed, and writes no global while it loads', () => {
  const { realm, sdk, loadEvents } = bareCore();
  assert.equal(typeof sdk.createDataverseConnection, 'function');
  assert.equal(typeof sdk.createAuthoringSession, 'function');
  assert.deepEqual(writes(loadEvents), []);
  assert.deepEqual(realm.newGlobals(), []);
  assert.deepEqual(loadEvents.filter((e) => e.owner !== 'sdk').map((e) => `${e.kind} ${e.name} (${e.owner})`), []);
  assert.deepEqual(touches(loadEvents), LOAD_TOUCHES);
});

test('in plain V8 the core reads a form through its XML library and creates one, with only the four host functions', async () => {
  const { realm, sdk } = bareCore();
  const mark = realm.events.length;
  const trail = [];
  const { host, minted } = hostFunctions();
  const connection = sdk.createDataverseConnection({ instanceUrl: ORG, httpClient: fakeDataverse(trail), host });
  const session = sdk.createAuthoringSession(connection, { workspaceStorage: memoryStorage() });
  await session.initWorkspace();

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

  const used = realm.events.slice(mark);
  assert.deepEqual(writes(realm.events), [], 'a global was written');
  assert.deepEqual(realm.newGlobals(), []);
  assert.deepEqual(used.filter((e) => e.owner !== 'sdk').map((e) => `${e.kind} ${e.name} (${e.owner})`), []);
  assert.deepEqual(touches(used), [
    'ambient String.prototype.toLocaleUpperCase',
    'installed globalThis',
    'read Buffer',
    'read DOMParser',
    'read Node',
    'read TextEncoder',
  ]);
});

test('in plain V8 a business rule\'s ids, the designer package\'s included, are the host\'s', async () => {
  const { realm, sdk } = bareCore();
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
  assert.deepEqual(writes(realm.events), []);
  assert.deepEqual(realm.newGlobals(), []);
  assert.ok(!realm.events.some((e) => e.name === 'crypto' || e.name === 'Math.random'), 'the rule drew on an ambient id source');
});
