'use strict'; // @test area=hosts layer=unit kind=behaviour
// engine/transport/read-policy.js: a read-only session admits a GET of the TARGETS its operation lists (entity sets, the functions
// bound to them, the metadata navigations), with any read query options — not every GET. Its requests, as framed on the wire, are
// admitted; an unlisted target, every other method, a body, a tunnelled method, a batch, a caller's own credential and a request
// that leaves the pinned environment or its API root are refused.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createReadPolicy, readShapeRefusal, READ_ONLY_SESSION_WRITE_REFUSED } = require('../../../../../plugins/model-apps/engine/transport/read-policy.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const API = `${ORIGIN}/api/data/v9.2`;
const ID = '00000000-0000-0000-0000-0000000000a1';
const SIGNED = { Authorization: 'Bearer t', Accept: 'application/json', 'OData-MaxVersion': '4.0', 'OData-Version': '4.0' };
const refusal = (code, message) => Object.assign(new Error(message), { code });
const policy = createReadPolicy({ origin: ORIGIN, operation: 'app.read', makeError: refusal });
const call = (url, extra = {}) => ({ method: 'GET', url, headers: {}, body: undefined, ...extra });
const send = (url, extra = {}) => ({ method: 'GET', url, headers: { ...SIGNED }, body: undefined, ...extra });

// Requests of the recorded download as they left the HTTP client, framed exactly as on the wire (the GUIDs replaced and some
// long $select lists shortened; scripts/tests/download/read-policy-download-wire.test.js replays the whole download and checks every one). The SDK frames a query two ways: its query
// builder percent-encodes each value, while some reads (the app's current layer, the form and site map layers) send the filter
// text as is, with literal spaces.
const V90 = `${ORIGIN}/api/data/v9.0`;
const WIRE = [
  [`${ORIGIN}/api/data/v9.2/organizations?$select=languagecode&$top=1`, {}],
  [`${V90}/EntityDefinitions(LogicalName='appmodule')?$select=EntitySetName`, { Consistency: 'Strong' }],
  [`${V90}/appmodules?$select=appmoduleid&$filter=uniquename%20eq%20'contoso_kitchensink'&$top=1`, {}],
  [`${V90}/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid,appmoduleidunique,componentstate&$filter=appmoduleid eq ${ID}`, { 'MSCRM.IncludeUnpublished': 'true' }],
  [`${V90}/sitemaps/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=sitemapxml,componentstate&$filter=sitemapid eq ${ID}`, { 'MSCRM.IncludeUnpublished': 'true' }],
  [`${V90}/systemforms?$select=formid,name,type,objecttypecode&$filter=formid eq ${ID} or formid eq ${ID}`, { Consistency: 'Strong' }],
  [`${V90}/systemforms(${ID})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid%2Cname%2Cformxml`, { 'MSCRM.IncludeUnpublished': 'true' }],
  [`${V90}/uxagentprojectfiles(${ID})/filecontent/$value`, { Accept: '*/*' }],
  [`${V90}/EntityDefinitions(LogicalName='contoso_project')?$select=LogicalName%2CSchemaName&$expand=Attributes(%24select%3DLogicalName%2CDisplayName)`, { Consistency: 'Strong' }],
  [`${V90}/EntityDefinitions(LogicalName='contoso_project')/Attributes/Microsoft.Dynamics.CRM.PicklistAttributeMetadata?$select=LogicalName&$expand=OptionSet(%24select%3DOptions)`, { Consistency: 'Strong' }],
  [`${V90}/EntityDefinitions(LogicalName='contoso_project')/ManyToManyRelationships?$select=SchemaName%2CEntity1LogicalName%2CEntity2LogicalName`, { Consistency: 'Strong' }],
  [`${V90}/EntityDefinitions(${ID})?$select=LogicalName`, { Consistency: 'Strong' }],
  [`${V90}/GlobalOptionSetDefinitions?$select=Name`, { Consistency: 'Strong' }],
  [`${V90}/agentconversationmessages?$select=agentconversationmessageid%2Cmessage&$filter=_regardingobjectid_value%20eq%20${ID}&$orderby=createdon%20asc%2Cversionnumber%20asc`, {}],
  [`${V90}/appsettings?$select=value%2C_settingdefinitionid_value&$filter=_parentappmoduleid_value%20eq%20${ID}%20and%20(_settingdefinitionid_value%20eq%20${ID})&$top=10`, { Consistency: 'Strong' }],
];

test('the recorded download as it left the client is admitted, before signing and as it leaves, in either framing of its query', () => {
  for (const [url, headers] of WIRE) {
    const unsigned = { ...SIGNED, ...headers };
    delete unsigned.Authorization;
    assert.equal(readShapeRefusal(call(url, { headers: unsigned }), { origin: ORIGIN, signed: false, operation: 'app.read' }), null, url);
    assert.doesNotThrow(() => policy.admitCall(null, call(url, { headers: unsigned })), url);
    assert.doesNotThrow(() => policy.admitSend(null, send(url, { headers: { ...SIGNED, ...headers } })), url);
  }
  // A continuation the service builds: the same resource and options with a $skiptoken.
  assert.doesNotThrow(() => policy.admitSend(null, send(`${API}/solutioncomponents?$select=objectid&$skiptoken=%3Ccookie%20pagenumber%3D%222%22%2F%3E`)));
});

test('a header the download does not send is refused; the value of one it sends is not pinned', () => {
  const url = `${API}/appmodules`;
  for (const headers of [{ Prefer: 'odata.include-annotations="*"' }, { 'If-None-Match': 'null' }, { 'MSCRM.SuppressDuplicateDetection': 'false' },
    { 'MSCRM.BypassCustomPluginExecution': 'true' }, { accept: '*/*' }]) {
    assert.throws(() => policy.admitSend(null, send(url, { headers: { ...SIGNED, ...headers } })), (e) => e.code === READ_ONLY_SESSION_WRITE_REFUSED, JSON.stringify(headers));
  }
  // A header the read path sends, with a value it does not send today: an SDK that asks another consistency or version still reads.
  for (const headers of [{ Consistency: 'Eventual' }, { Accept: 'text/html' }, { 'MSCRM.IncludeUnpublished': 'false' }, { 'OData-Version': '4.01' }]) {
    assert.doesNotThrow(() => policy.admitSend(null, send(url, { headers: { ...SIGNED, ...headers } })), JSON.stringify(headers));
  }
});

test('a GET outside the targets is refused: unbound and data-changing Functions, unlisted sets, other options, other roots', () => {
  const refused = [
    `${API}/WhoAmI`,
    `${API}/WhoAmI()`,
    `${API}/accounts`,
    `${API}/accounts(${ID})`,
    `${API}/CalculateRollupField(Target=@t,FieldName='x')?@t={'@odata.id':'accounts(${ID})'}`,
    `${API}/knowledgearticles(${ID})/Microsoft.Dynamics.CRM.IncrementKnowledgeArticleViewCount(Source=1)`,
    `${API}/appmodules(${ID})/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()`,
    `${API}/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublished()`,
    `${API}/appmodules(${ID})/Microsoft.Dynamics.CRM.AddAppComponents()`,
    `${API}/appmodules(not-a-guid)`,
    `${API}/appmodules(${ID})/name`,
    `${API}/EntityDefinitions/Attributes`,
    `${API}/EntityDefinitions(LogicalName='account')/Privileges`,
    `${API}/EntityDefinitions(LogicalName='account')/Attributes/Microsoft.Dynamics.CRM.Delete()`,
    `${API}/$batch`,
    `${API}/appmodules/$count`,
    `${API}/appmodules?$apply=groupby((name))`,
    `${API}/appmodules?$select=name&$select=uniquename`,
    `${API}/appmodules?%24select=name`,
    `${API}/appmodules?@p1=1`,
    `${API}/app%6dodules`,
    `${API}/appmodules#x`,
    `${API}/appmodules?$filter=name eq\t'x'`,
    `${API}/appmodules?$filter=name eq\n'x'`,
    `${API}/appmodules(${ID}) `,
    `${API}/app modules`,
    `${API}/RelationshipDefinitions`,
    `${API}/EntityDefinitions`,
    `${API}/EntityDefinitions(LogicalName='account')/Attributes(${ID})`,
    `${API}/EntityDefinitions(LogicalName='account')/ManyToOneRelationships/Microsoft.Dynamics.CRM.OneToManyRelationshipMetadata`,
    `${API}/EntityDefinitions(SchemaName='Account')`,
    `${API}/GlobalOptionSetDefinitions(Name='x')`,
    `${API}/webresourceset(${ID})/content/$value`,
    `${API}/uxagentprojectfiles(${ID})/filename/$value`,
    `${API}/appmodules\\..\\accounts`,
    `${ORIGIN}/api/data/v9.2appmodules`,
    `${ORIGIN}/api/search/v1.0/query`,
    `${ORIGIN}/XRMServices/2011/Organization.svc`,
    'https://contoso.crm.dynamics.com.evil.example/api/data/v9.2/appmodules',
    'https://fabrikam.crm.dynamics.com/api/data/v9.2/appmodules',
  ];
  for (const url of refused) {
    assert.notEqual(readShapeRefusal(call(url), { origin: ORIGIN, signed: false, operation: 'app.read' }), null, url);
    assert.throws(() => policy.admitSend(null, send(url)), (e) => e.code === READ_ONLY_SESSION_WRITE_REFUSED, url);
  }
});

test('only a GET with no body is a read; a tunnelled method is refused under any of its names, in any casing, however often', () => {
  const url = `${API}/appmodules`;
  for (const method of ['POST', 'PATCH', 'PUT', 'DELETE', 'HEAD', 'OPTIONS', 'get', 'MERGE']) {
    assert.throws(() => policy.admitSend(null, send(url, { method })), (e) => e.code === READ_ONLY_SESSION_WRITE_REFUSED, method);
  }
  for (const body of ['{}', {}, new Uint8Array(1)]) {
    assert.throws(() => policy.admitSend(null, send(url, { body })), (e) => e.code === READ_ONLY_SESSION_WRITE_REFUSED);
  }
  for (const name of ['X-HTTP-Method', 'x-http-method-override', 'X-METHOD-OVERRIDE', 'X-Http-Method-Override']) {
    assert.throws(() => policy.admitCall(null, call(url, { headers: { [name]: 'PATCH' } })), /tunnels a method/, name);
    assert.throws(() => policy.admitSend(null, send(url, { headers: { ...SIGNED, [name]: 'DELETE', [name.toLowerCase() === name ? name.toUpperCase() : name.toLowerCase()]: 'GET' } })), /tunnels a method/, name);
  }
});

test('only the engine signs: a caller credential or impersonation header is refused before signing, a send carries exactly one', () => {
  const url = `${API}/appmodules`;
  for (const headers of [{ Authorization: 'Bearer mine' }, { authorization: 'x' }, { CallerObjectId: ID }, { MSCRMCallerID: ID }, { Cookie: 'a=b' }]) {
    assert.throws(() => policy.admitCall(null, call(url, { headers })), (e) => e.code === READ_ONLY_SESSION_WRITE_REFUSED, Object.keys(headers)[0]);
  }
  assert.throws(() => policy.admitSend(null, send(url, { headers: { Accept: 'application/json' } })), /not signed/);
  assert.throws(() => policy.admitSend(null, send(url, { headers: { ...SIGNED, authorization: 'Bearer other' } })), /signed twice/);
  for (const headers of [{ 'Content-Length': '0' }, { Host: 'fabrikam' }, { 'X-Custom': 'y' }, { Accept: 1 }]) {
    assert.throws(() => policy.admitSend(null, send(url, { headers: { ...SIGNED, ...headers } })), (e) => e.code === READ_ONLY_SESSION_WRITE_REFUSED, Object.keys(headers)[0]);
  }
  const accessor = { ...SIGNED };
  Object.defineProperty(accessor, 'Prefer', { enumerable: true, get: () => 'x' });
  assert.throws(() => policy.admitSend(null, send(url, { headers: accessor })), /not a plain value/);
  assert.throws(() => policy.admitSend(null, send(url, { headers: { ...SIGNED, [Symbol('x')]: 'y' } })), /symbol/);
});

test('the policy is pinned to one https origin and ignores the scope a request carries', () => {
  assert.throws(() => createReadPolicy({ origin: 'http://contoso.crm.dynamics.com', operation: 'app.read', makeError: refusal }), TypeError);
  assert.throws(() => createReadPolicy({ origin: `${ORIGIN}/`, makeError: refusal }), TypeError);
  assert.throws(() => policy.admitSend({ write: true }, send(`${API}/appmodules`, { method: 'PATCH' })), (e) => e.code === READ_ONLY_SESSION_WRITE_REFUSED);
  assert.ok(Object.isFrozen(policy));
});

// The entity-set segment of a path is compared as the Web API compares an entity set's name — in any case — so a continuation the
// service frames as `/SettingDefinitions?$skiptoken=…` for a read of `/settingdefinitions` is the same collection to the read policy
// as it is to the theme gate's continuation check (theme-read.js pageAfter `samePath`, which compares paths ignoring case). Only
// that segment folds: a Function name, a metadata set, a GUID, a query option name or value is compared exactly as before, and a
// set that is not an admitted one stays refused in every case. Both checks refuse a link to ANOTHER collection.
test('an admitted entity set named in another case is the same set at both checks; another collection stays refused', () => {
  const { pageAfter, apiParts, formParam } = require('../../../../../plugins/model-apps/engine/gates/theme-read.js');
  const partsOf = (link) => {
    const u = new URL(link);
    return apiParts(u.origin, u.pathname, formParam(u.search, '$select'), formParam(u.search, '$filter'));
  };
  const first = `${API}/settingdefinitions?$select=settingdefinitionid,uniquename`;
  const mixed = `${API}/SettingDefinitions?$select=settingdefinitionid,uniquename&$skiptoken=2`;
  const other = `${API}/AppSettings?$select=settingdefinitionid,uniquename&$skiptoken=2`;
  for (const url of [mixed, `${API}/SETTINGDEFINITIONS`, `${API}/AppModules(${ID})`, `${API}/Systemforms(${ID})/Microsoft.Dynamics.CRM.RetrieveUnpublished()`]) {
    assert.equal(readShapeRefusal(call(url), { origin: ORIGIN, signed: false, operation: 'app.read' }), null, url);
    assert.doesNotThrow(() => policy.admitSend(null, send(url)), url);
  }
  const start = { ...partsOf(first), url: first };
  assert.deepEqual(pageAfter({ value: [], '@odata.nextLink': mixed }, 1, new Set([first]), start, partsOf, { samePath: true }), { next: mixed });
  assert.match(pageAfter({ value: [], '@odata.nextLink': other }, 1, new Set([first]), start, partsOf, { samePath: true }).reason, /another collection/);
  for (const url of [`${API}/Accounts`, `${API}/Contacts`, `${API}/appmodules(${ID})/Microsoft.Dynamics.CRM.retrieveunpublished()`,
    `${API}/entitydefinitions(LogicalName='account')`, `${API}/SettingDefinitions?$Select=uniquename`, `${API}/AppModules(${ID})/Name`]) {
    assert.notEqual(readShapeRefusal(call(url), { origin: ORIGIN, signed: false, operation: 'app.read' }), null, url);
    assert.throws(() => policy.admitSend(null, send(url)), (e) => e.code === READ_ONLY_SESSION_WRITE_REFUSED, url);
  }
});

// The policy admits a TARGET — a listed entity set, a listed function bound to a listed set, a listed metadata navigation — with any
// of the read query options; it does not pin which columns, which filter or how many rows. The reads the download sends only for
// some apps (field security for an app with secured columns, the business rules of a solution that holds a process) are admitted
// however the SDK or the engine frames them, so a read the recordings never held cannot fail a real download — and a change of
// target still fails CI: engine/tests/read-policy-inventory.test.js derives the list from the code that can request it.
test('a listed target is admitted with any read options: its columns, filter, order, expansion, page size and continuation', () => {
  const W1 = '7a1c0e55-0000-4000-8000-00000000b001';
  const admitted = [
    // The business-rule read a live download sent and the recordings never held (engine/read/app-inventory.js).
    `${V90}/workflows?$select=workflowid%2Cname%2Cprimaryentity%2Cdescription%2Ccategory%2Ctype&$filter=workflowid%20eq%20${W1}`,
    `${V90}/workflows?$select=workflowid,name,xaml,clientdata&$filter=category eq 2 and statecode eq 1&$orderby=name desc&$top=5`,
    `${V90}/Workflows?$select=name&$skiptoken=2`,
    `${V90}/fieldpermissions?$select=_fieldsecurityprofileid_value%2Ccanread&$filter=entityname%20eq%20'contoso_item'`,
    `${V90}/fieldsecurityprofiles?$select=name,description&$expand=systemuserprofiles_association($select=systemuserid)`,
    `${V90}/fieldsecurityprofiles(${W1})?$select=name`,
    `${V90}/workflows`, `${V90}/workflows(${W1})`,
    `${API}/solutions?$filter=uniquename eq 'x' or isvisible eq true&$expand=publisherid($select=customizationprefix)`,
    `${API}/EntityDefinitions(LogicalName='account')/ManyToOneRelationships?$select=SchemaName`,
    `${API}/EntityDefinitions(${ID})/Attributes?$filter=IsValidForRead eq true`,
  ];
  for (const url of admitted) {
    assert.equal(readShapeRefusal(call(url), { origin: ORIGIN, signed: false, operation: 'app.read' }), null, url);
    assert.doesNotThrow(() => policy.admitSend(null, send(url)), url);
  }
});

test('beside a listed target, everything else stays refused: another set, a body, a tunnelled verb, a batch, another origin or API version', () => {
  const W1 = '7a1c0e55-0000-4000-8000-00000000b001';
  const read = `${V90}/workflows?$select=name`;
  const refused = [
    send(`${V90}/processsessions?$select=name`),
    send(`${V90}/workflows(${W1})/Microsoft.Dynamics.CRM.RetrieveProcessWithWfomJson()`),
    send(`${V90}/workflows/$count`),
    send(read, { body: '{}' }),
    send(read, { headers: { ...SIGNED, 'X-HTTP-Method-Override': 'DELETE' } }),
    send(read, { headers: { ...SIGNED, 'X-HTTP-Method': 'PATCH' } }),
    send(`${V90}/$batch`),
    send(`${V90}/$batch?$select=name`),
    send('https://fabrikam.crm.dynamics.com/api/data/v9.0/workflows?$select=name'),
    send(`${ORIGIN}/api/data/v8.2/workflows?$select=name`),
    send(`${ORIGIN}/api/data/v9.1/workflows?$select=name`),
  ];
  for (const request of refused) {
    assert.throws(() => policy.admitSend(null, request), (e) => e.code === READ_ONLY_SESSION_WRITE_REFUSED, `${request.url} ${JSON.stringify(request.body ?? '')}`);
  }
});

test('the policy is the operation\'s own: an operation that lists no read targets has no read policy', () => {
  const { readsThroughSession, READ_TARGETS } = require('../../../../../plugins/model-apps/engine/transport/read-policy.js');
  assert.deepEqual(Object.keys(READ_TARGETS), ['app.read', 'app.teardown.plan', 'data.plan', 'app.list']);
  assert.equal(readsThroughSession('app.read'), true);
  assert.equal(readsThroughSession('app.teardown.plan'), true);
  for (const operation of ['app.build', 'app.unknown', '__proto__', 'toString', undefined]) {
    assert.equal(readsThroughSession(operation), false, String(operation));
    assert.throws(() => createReadPolicy({ origin: ORIGIN, operation, makeError: refusal }), TypeError, String(operation));
    assert.notEqual(readShapeRefusal(call(`${API}/appmodules`), { origin: ORIGIN, signed: false, operation }), null, String(operation));
  }
});

// The explicit managed download (--include-managed) restores what its binding store proves through the same read-only session, and
// its restore reads a few targets a plain download never sends. They are admitted only by a policy made for a managed LOCAL app.read:
// a plain policy, a hosting one, and any other operation's refuse them as before, and a managed policy refuses every target it does
// not list (each listed one is a target a managed download golden requests: download-oracle-managed.test.js holds that).
const W1 = '980e136f-9599-5738-843c-d7bc41c41bb9';
const MANAGED_ONLY = [
  `${V90}/environmentvariabledefinitions(${W1})?$select=environmentvariabledefinitionid,schemaname`,
  `${V90}/environmentvariablevalues?$select=environmentvariablevalueid&$filter=_environmentvariabledefinitionid_value%20eq%20${W1}`,
  `${V90}/environmentvariablevalues(${W1})?$select=environmentvariablevalueid,value`,
  `${V90}/connectionreferences(${W1})?$select=connectionreferenceid`,
  `${V90}/workflows(${W1})/Microsoft.Dynamics.CRM.RetrieveProcessWithWfomJson`,
  `${V90}/savedqueries(${W1})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=savedqueryid,name`,
  `${V90}/savedqueryvisualizations(${W1})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=savedqueryvisualizationid,name`,
  `${V90}/customapis(${W1})?$select=customapiid,uniquename`,
  `${V90}/customapirequestparameters?$select=customapirequestparameterid&$filter=_customapiid_value%20eq%20${W1}`,
  `${V90}/customapiresponseproperties(${W1})?$select=customapiresponsepropertyid`,
  `${V90}/RetrieveProvisionedLanguages()`,
  `${V90}/businessunits?$select=businessunitid&$filter=_parentbusinessunitid_value%20eq%20null&$top=1`,
  `${V90}/roles?$select=roleid,name,description,ismanaged&$top=5`,
  `${V90}/roleprivilegescollection?$select=privilegeid,privilegedepthmask`,
  `${V90}/privileges?$select=privilegeid%2Cname&$filter=privilegeid%20eq%20${W1}`,
  `${V90}/appmodules(${W1})/appmoduleroles_association?$select=roleid`,
  `${V90}/EntityDefinitions?$select=LogicalName,Privileges`,
];

test('a managed restore\'s reads are refused by a plain app.read policy, local or hosting, and by a managed policy only for what it does not list', () => {
  const { MANAGED_READ_ADDITIONS } = require('../../../../../plugins/model-apps/engine/transport/read-policy.js');
  assert.deepEqual([...MANAGED_READ_ADDITIONS.entitySets], [
    'businessunits', 'connectionreferences', 'customapirequestparameters', 'customapiresponseproperties', 'customapis',
    'environmentvariabledefinitions', 'environmentvariablevalues', 'privileges', 'roleprivilegescollection', 'roles',
  ]);
  assert.deepEqual(Object.keys(MANAGED_READ_ADDITIONS.unboundFunctions), ['RetrieveProvisionedLanguages']);
  assert.deepEqual(JSON.parse(JSON.stringify(MANAGED_READ_ADDITIONS.rowNavigations)), { appmodules: ['appmoduleroles_association'] });
  assert.deepEqual({ ...MANAGED_READ_ADDITIONS.metadata }, { entityDefinitions: true });
  assert.deepEqual(Object.keys(MANAGED_READ_ADDITIONS.boundFunctions).sort(), ['Microsoft.Dynamics.CRM.RetrieveProcessWithWfomJson', 'Microsoft.Dynamics.CRM.RetrieveUnpublished']);
  const managed = createReadPolicy({ origin: ORIGIN, operation: 'app.read', makeError: refusal, profile: 'local', managed: true });
  for (const profile of ['local', 'hosting']) {
    const plain = createReadPolicy({ origin: ORIGIN, operation: 'app.read', makeError: refusal, profile });
    for (const url of MANAGED_ONLY) {
      assert.throws(() => plain.admitSend(null, send(url)), (e) => e.code === READ_ONLY_SESSION_WRITE_REFUSED, `${profile} plain: ${url}`);
      assert.notEqual(readShapeRefusal(call(url), { origin: ORIGIN, signed: false, operation: 'app.read' }), null, url);
    }
  }
  for (const url of MANAGED_ONLY) {
    assert.doesNotThrow(() => managed.admitSend(null, send(url)), url);
    assert.equal(readShapeRefusal(call(url), { origin: ORIGIN, signed: false, operation: 'app.read', managed: true }), null, url);
  }
  // What a plain download reads, a managed one still reads.
  for (const [url, headers] of WIRE) assert.doesNotThrow(() => managed.admitSend(null, send(url, { headers: { ...SIGNED, ...headers } })), url);
  // Not listed, so refused: a store family no managed case reads (duplicate-detection rules), a navigation of a
  // listed set or of another row, a listed set's navigation unkeyed, the table collection with anything after it, a listed function
  // bound to a set it is not listed for, called in the other form or with parameters, and a write still.
  const unlisted = [
    `${V90}/customapis(${W1})/CustomAPIRequestParameters`,
    `${V90}/RetrieveProvisionedLanguages(Language='1033')`,
    `${V90}/appmodules/appmoduleroles_association`,
    `${V90}/systemforms(${W1})/appmoduleroles_association`,
    `${V90}/appmodules(${W1})/appmodulecomponents`,
    `${V90}/EntityDefinitions/Attributes`,
    `${V90}/duplicaterules?$select=name`,
    `${V90}/roles(${W1})/roleprivileges_association?$select=name`,
    `${V90}/workflows(${W1})/Microsoft.Dynamics.CRM.RetrieveProcessWithWfomJson()`,
    `${V90}/workflows/Microsoft.Dynamics.CRM.RetrieveProcessWithWfomJson`,
    `${V90}/systemforms(${W1})/Microsoft.Dynamics.CRM.RetrieveProcessWithWfomJson`,
    `${V90}/savedqueries(${W1})/Microsoft.Dynamics.CRM.RetrieveUnpublished`,
    `${V90}/appmodules(${W1})/Microsoft.Dynamics.CRM.RetrieveUnpublished()`,
    `${V90}/connectionreferences(${W1})/connectionid`,
  ];
  for (const url of unlisted) assert.throws(() => managed.admitSend(null, send(url)), (e) => e.code === READ_ONLY_SESSION_WRITE_REFUSED, url);
  assert.throws(() => managed.admitSend(null, send(MANAGED_ONLY[3], { method: 'DELETE' })), (e) => e.code === READ_ONLY_SESSION_WRITE_REFUSED);
});

test('a managed read policy is made only for app.read on the local profile: a hosting profile or another operation gains nothing', () => {
  assert.throws(() => createReadPolicy({ origin: ORIGIN, operation: 'app.read', makeError: refusal, profile: 'hosting', managed: true }), TypeError);
  assert.throws(() => createReadPolicy({ origin: ORIGIN, operation: 'app.read', makeError: refusal, managed: true }), TypeError);
  assert.throws(() => createReadPolicy({ origin: ORIGIN, operation: 'app.teardown.plan', makeError: refusal, profile: 'local', managed: true }), TypeError);
  for (const managed of ['yes', 1, null]) assert.throws(() => createReadPolicy({ origin: ORIGIN, operation: 'app.read', makeError: refusal, profile: 'local', managed }), TypeError, String(managed));
  for (const url of MANAGED_ONLY) assert.notEqual(readShapeRefusal(call(url), { origin: ORIGIN, signed: false, operation: 'app.teardown.plan', managed: true }), null, url);
});
