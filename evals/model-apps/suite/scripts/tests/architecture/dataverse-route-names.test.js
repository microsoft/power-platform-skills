'use strict'; // @test area=architecture layer=recorded kind=guard
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// Recorded routes and participating fake declarations are checked against the fixture, documented bindings, and successful fixture
// creates. Explicit exceptions are reported separately, not proved.
//
// Sources, all committed: the route-oracle event streams (each send, and each subrequest inside a `$batch` body), the schedule-replay
// traces and schedules, the download-oracle streams, the stock command line's persona apply, and the goldens (the lifecycle trails with
// each `$batch` child, the published-request lists, and every URL a golden pin holds). Tests exercise the declarations used by fake
// dispatch: nearby spellings are rejected and the historical reverse-route spelling returns 404.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/web-api-service-documents
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { recordedRoutes, routesOfText, routeProblem, tableProblem, privilegeMapProblem, privilegeMapRecordProblem, recordOf, declarationProblem,
  createdSetsOf, streamsUnder } = require('../helpers/dataverse-routes.js');
const { declarationProblems, INLINE_ROUTES, NEIGHBOUR } = require('../helpers/fake-routes.js');
const { createLifecycleOrg, RECORD_SCHEMA } = require('../helpers/fake-lifecycle-org.js');
const { CONFIG_SETS } = require('../helpers/fake-config-org.js');
const { PRIVILEGE_MAP_PATH } = require('../../../../../../plugins/model-apps/engine/build/privilege-map.js');
const names = require('../fixtures/dataverse-route-names.json');

const RECORDINGS = path.resolve(SORTED_TESTS_DIR, '..', '..', '..', 'engine', 'recordings');
const STOCK_CLI = path.join(SORTED_TESTS_DIR, 'fixtures', 'stock-cli-persona-apply-requests.json');
const GOLDEN = path.join(SORTED_TESTS_DIR, 'golden');
const HELPERS = path.join(SORTED_TESTS_DIR, 'helpers');
const STREAMS = streamsUnder(path.join(RECORDINGS, 'route-oracle'));
// The set a table create's sent definition makes, read back from the lifecycle fake it is replayed into (the platform's own answer is
// not recorded): POST it as the run did, then GET EntityDefinitions(LogicalName='<schema name>')?$select=EntitySetName. Null when the
// fake refuses the definition. Without the solution header the run sent, so the fake does not need the solution to exist.
async function replayCreate(text) {
  const org = createLifecycleOrg();
  const posted = await org.request({ url: `${org.origin}/api/data/v9.0/EntityDefinitions`, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: text });
  if (posted.statusCode < 200 || posted.statusCode > 299) return null;
  const logical = String(JSON.parse(text).SchemaName).toLowerCase();
  const read = await org.request({ url: `${org.origin}/api/data/v9.0/EntityDefinitions(LogicalName='${logical}')?$select=EntitySetName`, method: 'GET', headers: {} });
  return read.statusCode === 200 ? JSON.parse(read.body).EntitySetName : null;
}
// The sets the recorded runs created, each from a successful create (helpers/dataverse-routes.js createdSets); no other `<prefix>_` set
// is a test's own.
let created;
const createdNow = async () => { created = created || new Set((await createdSetsOf(STREAMS, replayCreate)).keys()); return created; };
// The same stream with the answer to each contoso_task create (same op, call and attempt) rewritten by `rewrite(answer)`; every other line is
// kept. `failCreates` answers each as failed: a 400 carrying no entity id.
function rewriteCreates(text, rewrite) {
  const lines = text.split('\n');
  const failing = new Set(lines.filter((l) => l.startsWith('{"ev":"send"')).map((l) => JSON.parse(l))
    .filter((ev) => ev.method === 'POST' && /\/EntityDefinitions$/.test(ev.url) && /"SchemaName":"contoso_task"/.test(ev.body && ev.body.text))
    .map((ev) => `${ev.op}|${ev.call}|${ev.attempt}`));
  return lines.map((l) => {
    if (!l.startsWith('{"ev":"answer"')) return l;
    const ev = JSON.parse(l);
    return failing.has(`${ev.op}|${ev.call}|${ev.attempt}`) ? JSON.stringify(rewrite(ev)) : l;
  }).join('\n');
}
const failCreates = (text) => rewriteCreates(text, (ev) => ({ ...ev, status: 400, headers: [] }));
const ID = '00000000-0000-4000-8000-000000000001';
const ROUTE_EXCEPTIONS = [
  'binding RetrieveUnpublishedMultiple on appsettings', 'binding RetrieveUnpublishedMultiple on uxagentprojects',
  'column value uxagentprojectfiles/filecontent',
  'entity set agentconversationmessages', 'entity set appsettings', 'entity set settingdefinitions', 'entity set uxagentprojectfiles',
  'entity set uxagentprojects',
];
// Explicit set-name exceptions used by the lifecycle and configuration fake declarations.
const TABLE_EXCEPTIONS = ['entity set agentconversationmessages', 'entity set appsettings', 'entity set organizationsettings',
  'entity set settingdefinitions', 'entity set uxagentprojectfiles', 'entity set uxagentprojects'];
const problemsOf = (routes, options) => routes.map((r) => ({ r, problem: routeProblem(r.route, names, options) })).filter((x) => x.problem)
  .map(({ r, problem }) => `${r.where}: ${r.method} ${r.route}: ${problem}`);

test('recorded Web API routes, including batch subrequests, match the fixture or report explicit exceptions', async () => {
  const CREATED = await createdNow();
  const routes = recordedRoutes([RECORDINGS, STOCK_CLI, GOLDEN]);
  // Not vacuous: each source form was read, a batch's subrequests among them, the lifecycle trail's batch children too.
  assert.ok(routes.length > 10000, `only ${routes.length} routes were read`);
  for (const form of ['route-oracle/', 'schedule-replay/', 'download-oracle/', 'stock-cli-persona-apply-requests.json', '(batch subrequest)',
    'golden/lifecycle-trail.build.txt', 'golden/lifecycle-trail.teardown.txt', 'golden/teardown-published-requests.txt']) {
    assert.ok(routes.some((r) => r.where.includes(form)), `no route was read from ${form}`);
  }
  const trail = routes.filter((r) => r.where.includes('golden/lifecycle-trail.build.txt'));
  assert.ok(trail.length > 100 && trail.some((r) => r.where.endsWith('(batch subrequest)')), 'the build trail and its batch children were read');
  const accepted = new Set();
  assert.deepEqual(problemsOf(routes, { created: CREATED, accepted }), []);
  // Report the explicit exceptions used by the recorded routes separately.
  assert.deepEqual([...accepted].sort(), ROUTE_EXCEPTIONS);
});

test('a lifecycle trail is read line by line, each $batch child as its own subrequest', () => {
  const trail = [
    '# 3 requests, 1 publish',
    '## up to publish 1: importexportxml(entities(entity=contoso_project))',
    "  1x GET /EntityDefinitions(LogicalName='appmodule')?$select=EntitySetName -> 200",
    "  12x GET /roles?$select=roleid&$filter=name eq 'Basic User' -> 200",
    '  1x POST /$batch -> 200',
    "      > POST /EntityDefinitions(LogicalName='contoso_project')/Attributes #17143fc8",
    '       > DELETE /appactions(<id>)',
    '  1x POST /CreateCustomerRelationships #e32dd0e5 -> 200',
    '#9bb0a025 {isdefault:bool}',
  ].join('\n');
  assert.deepEqual(routesOfText(trail, 'golden/lifecycle-trail.x.txt').map(({ method, route, where }) => [method, route, where]), [
    ['GET', "/EntityDefinitions(LogicalName='appmodule')?$select=EntitySetName", 'golden/lifecycle-trail.x.txt:3'],
    ['GET', "/roles?$select=roleid&$filter=name eq 'Basic User'", 'golden/lifecycle-trail.x.txt:4'],
    ['POST', '/$batch', 'golden/lifecycle-trail.x.txt:5'],
    ['POST', "/EntityDefinitions(LogicalName='contoso_project')/Attributes", 'golden/lifecycle-trail.x.txt:6 (batch subrequest)'],
    ['DELETE', '/appactions(<id>)', 'golden/lifecycle-trail.x.txt:7 (batch subrequest)'],
    ['POST', '/CreateCustomerRelationships', 'golden/lifecycle-trail.x.txt:8'],
  ]);
});

test('the build reads the privilege map by the documented all-tables route, exactly', () => {
  assert.equal(privilegeMapProblem(`/${PRIVILEGE_MAP_PATH}`, names), null);
  assert.equal(routeProblem(`/${PRIVILEGE_MAP_PATH}`, names), null);
  // The stock map request must match the pinned projection; a filter or page limit could omit a table.
  for (const shape of ['EntityDefinitions?$select=LogicalName,Privileges&$top=500', "EntityDefinitions?$select=LogicalName,Privileges&$filter=LogicalName eq 'account'",
    'EntityDefinitions?$select=LogicalName,Privileges,SchemaName', 'EntityDefinitions?$select=LogicalName', 'EntityDefinitions?$select=Privileges',
    'EntityDefinitions', "EntityDefinitions(LogicalName='account')?$select=LogicalName,Privileges", 'RelationshipDefinitions?$select=LogicalName,Privileges']) {
    assert.match(String(privilegeMapProblem(`/${shape}`, names)), /must be exactly/, shape);
  }
  for (const shape of ['EntityDefinitions?$select=LogicalName,Privileges&$top=500', 'EntityDefinitions?$select=LogicalName,Privileges,SchemaName']) {
    assert.match(String(routeProblem(`/${shape}`, names)), /must be exactly/, shape);
  }
  // The definitions it is compared with are another read, told apart by `MetadataId` and held to named tables.
  const named = "EntityDefinitions?$select=LogicalName,MetadataId,Privileges&$filter=LogicalName eq 'account' or LogicalName eq 'contact'";
  assert.equal(routeProblem(`/${named}`, names), null);
  assert.match(String(privilegeMapProblem(`/${named}`, names)), /must be exactly/);
  for (const shape of ['EntityDefinitions?$select=LogicalName,MetadataId,Privileges', `${named}&$top=1`, `${named} or IsCustomEntity eq true`,
    "EntityDefinitions?$select=LogicalName,MetadataId,Privileges&$filter=startswith(LogicalName,'contoso')"]) {
    assert.match(String(routeProblem(`/${shape}`, names)), /must be exactly/, shape);
  }
  // Check the recorded map requests against the pinned projection.
  const sent = recordedRoutes([RECORDINGS, STOCK_CLI, GOLDEN]).filter((r) => /^\/EntityDefinitions\?/.test(r.route) && /Privileges/.test(decodeURIComponent(r.route)) && !/MetadataId/.test(r.route));
  assert.ok(sent.length > 0, 'no recorded run read the privilege map');
  assert.deepEqual(sent.map((r) => privilegeMapProblem(r.route, names)).filter(Boolean), []);
  // As records, too: every recorded GET of unkeyed EntityDefinitions selecting Privileges is the map tuple; a selection without
  // `Privileges`, a key, another verb or a further segment is not.
  assert.deepEqual(sent.map((r) => privilegeMapRecordProblem(recordOf(r), names)).filter(Boolean), []);
  for (const [method, route] of [['GET', '/EntityDefinitions?$select=LogicalName'], ['GET', "/EntityDefinitions(LogicalName='account')?$select=LogicalName,Privileges"],
    ['POST', '/EntityDefinitions?$select=LogicalName,Privileges'], ['GET', '/EntityDefinitions/Attributes?$select=LogicalName,Privileges'],
    ['GET', '/EntityDefinitions?$select=LogicalName,Privileges&$top=1'], ['GET', '/RelationshipDefinitions?$select=LogicalName,Privileges']]) {
    assert.match(String(privilegeMapRecordProblem(recordOf({ method, route }), names)), /the privilege map read must be/, `${method} ${route}`);
  }
});

test('the stock command line\'s persona apply reads the privilege map as requests 7 (v9.2, admission) and 59 (v9.0, before the replacement)', () => {
  const sent = recordedRoutes([STOCK_CLI]);
  // One record per request string, in order: request n (one-based) is sent[n - 1].
  assert.equal(sent.length, require(STOCK_CLI).requests.length);
  const MAP = { verb: 'GET', segments: [{ name: 'EntityDefinitions', key: null }], query: [['$select', 'LogicalName,Privileges']] };
  assert.deepEqual(recordOf(sent[6]), { ...MAP, version: 'v9.2' }, 'request 7');
  assert.deepEqual(recordOf(sent[58]), { ...MAP, version: 'v9.0' }, 'request 59');
  assert.deepEqual(recordOf(sent[59]).segments.map((s) => s.name), ['roles', 'Microsoft.Dynamics.CRM.ReplacePrivilegesRole'], 'request 60 replaces the privileges');
  // The comma is accepted literally or percent-encoded, and nothing else differs.
  assert.deepEqual(recordOf({ method: 'GET', route: '/EntityDefinitions?$select=LogicalName,Privileges' }), recordOf({ method: 'GET', route: '/EntityDefinitions?$select=LogicalName%2CPrivileges' }));
});

test('a route shared by the product and a fake is refused when it is not established by the fixture', () => {
  // The private privilege set's logical collection name, as the build once sent it and the fakes answered it.
  const invented = 'GET /privilegeobjecttypecodeses?$select=privilegeid,objecttypecode #0123456789ab o1';
  assert.match(problemsOf(routesOfText(`7 a1 ${invented}`, 'x.schedule.txt'))[0] || '', /'privilegeobjecttypecodeses' is not an entity set/);
  assert.match(String(tableProblem('privilegeobjecttypecodes', 'privilegeobjecttypecodeses', names)), /is not in the fixture/);
  // A known table under a set name the platform does not use for it.
  assert.match(String(tableProblem('webresource', 'webresources', names)), /served as 'webresourceset'/);
  // A misspelt navigation, cast or bound operation after a valid first segment.
  for (const route of ['/appmodules(00000000-0000-4000-8000-000000000001)/appmoduleroles_associations/$ref',
    "/EntityDefinitions(LogicalName='account')/Attributes/Microsoft.Dynamics.CRM.PicklistAttributesMetadata",
    '/roles(00000000-0000-4000-8000-000000000001)/Microsoft.Dynamics.CRM.ReplacePrivilegeRole',
    '/systemforms/filecontent/$value',
    // A relationship cast only on one row, and only to a type the fixture lists for it.
    "/RelationshipDefinitions/Microsoft.Dynamics.CRM.OneToManyRelationshipMetadata",
    "/RelationshipDefinitions(SchemaName='contoso_project_contoso_task')/Microsoft.Dynamics.CRM.OneToManyRelationshipsMetadata",
    "/EntityDefinitions(LogicalName='account')/Microsoft.Dynamics.CRM.OneToManyRelationshipMetadata",
    // The type name is no call and holds no key, and the row's key is not blank.
    "/RelationshipDefinitions(SchemaName='contoso_project_contoso_task')/Microsoft.Dynamics.CRM.OneToManyRelationshipMetadata()",
    "/RelationshipDefinitions(SchemaName='contoso_project_contoso_task')/Microsoft.Dynamics.CRM.OneToManyRelationshipMetadata(SchemaName='second')",
    '/RelationshipDefinitions( )/Microsoft.Dynamics.CRM.OneToManyRelationshipMetadata']) {
    assert.ok(routeProblem(route, names), route);
  }
  for (const type of ['OneToManyRelationshipMetadata', 'ManyToManyRelationshipMetadata']) {
    assert.equal(routeProblem(`/RelationshipDefinitions(SchemaName='contoso_project_contoso_task')/Microsoft.Dynamics.CRM.${type}?$select=SchemaName`, names), null, type);
  }
  // An invented subrequest inside a batch body.
  const body = '--batch_1\r\nContent-Type: application/http\r\n\r\nGET https://contoso.crm.dynamics.com/api/data/v9.0/privilegeobjecttypecodeses HTTP/1.1\r\n\r\n--batch_1--';
  const send = JSON.stringify({ ev: 'send', method: 'POST', url: 'https://contoso.crm.dynamics.com/api/data/v9.0/$batch', body: { text: body } });
  assert.deepEqual(problemsOf(routesOfText(send, 'x.jsonl')).map((p) => p.replace(/:.*?: /, ': ')), ["x.jsonl: GET /privilegeobjecttypecodeses: 'privilegeobjecttypecodeses' is not an entity set, metadata set or unbound operation the fixture knows"]);
});

test('a set is a test\'s own only when a recorded run creates it, and only while that create succeeded', async () => {
  const CREATED = await createdNow();
  assert.deepEqual([...CREATED].sort(), ['contoso_items', 'contoso_projects', 'contoso_tasks']);
  // contoso_tasks is created by two runs' streams; fail each of its creates (the answer a 400 without an entity id), or drop them,
  // leaving every other run's successful creates: the set is no longer known, and a route to it is refused. Restored, it is known again.
  const tasksCreate = (s) => /"SchemaName\\":\\"contoso_task\\"/.test(s.text) && /^\{"ev":"send","op":"POST [^"]*\/EntityDefinitions"/m.test(s.text);
  assert.equal(STREAMS.filter(tasksCreate).length, 2);
  const failed = STREAMS.map((s) => (tasksCreate(s) ? { ...s, text: failCreates(s.text) } : s));
  const dropped = STREAMS.filter((s) => !tasksCreate(s));
  for (const streams of [failed, dropped]) {
    const without = new Set((await createdSetsOf(streams, replayCreate)).keys());
    assert.deepEqual([...without].sort(), ['contoso_items', 'contoso_projects']);
    assert.match(String(routeProblem('/contoso_tasks?$select=contoso_name', names, { created: without })), /'contoso_tasks' is not an entity set/);
  }
  // A missing or ambiguous answer certifies nothing; the recorded status must be an integer 2xx.
  const statusless = (ev) => { const { status, ...rest } = ev; return rest; };
  for (const [label, rewrite] of [['no status', statusless], ['a null status', (ev) => ({ ...ev, status: null })],
    ['a string status', (ev) => ({ ...ev, status: String(ev.status) })], ['a fractional status', (ev) => ({ ...ev, status: ev.status + 0.5 })]]) {
    const streams = STREAMS.map((s) => (tasksCreate(s) ? { ...s, text: rewriteCreates(s.text, rewrite) } : s));
    assert.ok(streams.some((s, i) => s.text !== STREAMS[i].text), `${label}: a create answer was rewritten`);
    assert.deepEqual([...(await createdSetsOf(streams, replayCreate)).keys()].sort(), ['contoso_items', 'contoso_projects'], label);
  }
  assert.equal(routeProblem('/contoso_tasks?$select=contoso_name', names, { created: CREATED }), null);
  assert.equal(routeProblem('/contoso_projects?$select=contoso_name', names, { created: CREATED }), null);
  // Under the test publisher's prefix, but no run creates it; and a created set is not known without the runs that create it.
  assert.match(String(routeProblem('/contoso_widgets?$select=contoso_name', names, { created: CREATED })), /'contoso_widgets' is not an entity set/);
  assert.match(String(routeProblem('/contoso_projects?$select=contoso_name', names)), /'contoso_projects' is not an entity set/);
});

test('only the fixture\'s own names are known: a name every object inherits is not one', async () => {
  const CREATED = await createdNow();
  for (const route of ['/constructor', '/toString?$select=name', '/__proto__', '/valueOf', '/hasOwnProperty',
    `/roles(${ID})/constructor`, `/roles(${ID})/__proto__/$ref`, `/EntityDefinitions(${ID})/toString`,
    `/EntityDefinitions(${ID})/Attributes/Microsoft.Dynamics.CRM.constructor`, `/roles(${ID})/Microsoft.Dynamics.CRM.toString`,
    `/uxagentprojectfiles(${ID})/constructor/$value`]) {
    assert.ok(routeProblem(route, names, { created: CREATED, accepted: new Set() }), route);
  }
  assert.ok(tableProblem('constructor', 'constructor', names));
});

test('bound operation routes match the documented binding in the fixture', async () => {
  const CREATED = await createdNow();
  for (const route of [`/roles(${ID})/Microsoft.Dynamics.CRM.AddPrivilegesRole`, '/solutions/Microsoft.Dynamics.CRM.ExportTranslation',
    '/systemforms/Microsoft.Dynamics.CRM.RetrieveFilteredForms()', `/savedqueries(${ID})/Microsoft.Dynamics.CRM.RetrieveUnpublished()`,
    '/sitemaps/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()', '/contoso_projects/Microsoft.Dynamics.CRM.CreateMultiple',
    `/systemusers(${ID})/Microsoft.Dynamics.CRM.RetrieveUserSetOfPrivilegesByNames(PrivilegeNames=@names)?@names=%5B%22prvReadcontoso_project%22%5D`]) {
    assert.equal(routeProblem(route, names, { created: CREATED }), null, route);
  }
  for (const route of [`/systemusers(${ID})/Microsoft.Dynamics.CRM.AddPrivilegesRole`, '/roles/Microsoft.Dynamics.CRM.ReplacePrivilegesRole',
    `/solutions(${ID})/Microsoft.Dynamics.CRM.ExportTranslation`, '/roles/Microsoft.Dynamics.CRM.ExportTranslation',
    `/systemforms(${ID})/Microsoft.Dynamics.CRM.RetrieveFilteredForms()`, '/savedqueries/Microsoft.Dynamics.CRM.RetrieveUnpublished()',
    `/roles(${ID})/Microsoft.Dynamics.CRM.RetrieveUnpublished()`, `/contoso_projects(${ID})/Microsoft.Dynamics.CRM.CreateMultiple`,
    `/roles(${ID})/Microsoft.Dynamics.CRM.CreateProcessWithWfomJson`, `/appmodules(${ID})/appmoduleroles_association/Microsoft.Dynamics.CRM.AddPrivilegesRole`,
    '/systemusers/Microsoft.Dynamics.CRM.RetrieveUserSetOfPrivilegesByNames(PrivilegeNames=@names)', `/roles(${ID})/Microsoft.Dynamics.CRM.RetrieveUserSetOfPrivilegesByNames(PrivilegeNames=@names)`,
    // An empty key addresses no row: `roles()` is the collection.
    '/roles()/Microsoft.Dynamics.CRM.AddPrivilegesRole']) {
    assert.match(String(routeProblem(route, names, { created: CREATED })), /bound operation/, route);
  }
});

test('accepted route exceptions are reported separately from fixture matches', () => {
  for (const [route, label] of [['/appsettings?$select=appsettingid', 'entity set appsettings'],
    ['/appsettings/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()', 'binding RetrieveUnpublishedMultiple on appsettings'],
    [`/uxagentprojectfiles(${ID})/filecontent/$value`, 'column value uxagentprojectfiles/filecontent']]) {
    assert.match(String(routeProblem(route, names)), /accepted exception, not proven/, route);
    const accepted = new Set();
    assert.equal(routeProblem(route, names, { accepted }), null, route);
    assert.ok(accepted.has(label), `${route}: ${[...accepted]}`);
  }
  // The exception and established-name lists are disjoint.
  const sets = Object.keys(names.acceptedExceptions.entitySets).sort();
  assert.deepEqual(sets, ['agentconversationmessages', 'appsettings', 'organizationsettings', 'settingdefinitions', 'uxagentprojectfiles', 'uxagentprojects']);
  for (const set of sets) assert.ok(!Object.prototype.hasOwnProperty.call(names.entitySets, set), set);
  // Each exception the fixture lists is still in use, by a recorded route or by a table a fake models: none is kept for nothing.
  const listedExceptions = [...sets.map((set) => `entity set ${set}`),
    ...Object.entries(names.acceptedExceptions.bindings).flatMap(([op, on]) => on.map((set) => `binding ${op} on ${set}`)),
    ...Object.entries(names.acceptedExceptions.columnValues).flatMap(([set, columns]) => columns.map((c) => `column value ${set}/${c}`))].sort();
  assert.deepEqual([...new Set([...ROUTE_EXCEPTIONS, ...TABLE_EXCEPTIONS])].sort(), listedExceptions);
  assert.match(String(tableProblem('organizationsetting', 'organizationsettings', names)), /accepted exception, not proven/);
  assert.deepEqual(Object.values(names.entitySets).filter((v) => !/^(service-document|metadata |https:\/\/learn\.microsoft\.com\/)/.test(v.source)), []);
});

// The fakes the recorded runs and the lifecycle, configuration, build and grant tests dispatch to, each with the send its own dispatch
// answers (method, a path under the API root) -> status, and one route it serves as a live environment does: what a declaration admits
// is exercised, not read from source. A fake whose unknown-route fallback hands the request on (role-wire.js to the wire beneath it)
// is given a wire beneath that answers 404, so what the fake itself answers is what is seen.
const ORG = 'https://contoso.crm.dynamics.com';
const statusOf = (answer) => (answer.status !== undefined ? answer.status : answer.statusCode);
const viaHttp = (http, base) => async (method, where) => statusOf(method === 'GET' ? await http.get(base + where, {}) : await http.post(base + where, {}, {}));
const viaRequest = (request, base, headers = { 'Content-Type': 'application/json' }) => async (method, where) =>
  statusOf(await request({ url: base + where, method, headers, body: method === 'GET' ? undefined : '{}' }));
const helper = (name) => require(path.join(HELPERS, name));
const PARTICIPATING = {
  'fake-dataverse.js': () => [['ROUTES', helper('fake-dataverse.js').createFakeDataverse().httpClient, '/solutions?$select=solutionid']]
    .map(([label, http, probe]) => [label, viaHttp(http, ORG + '/api/data/v9.0'), probe]),
  'fake-app-build-org.js': () => [['ROUTES', viaHttp(helper('fake-app-build-org.js').createFakeBuildOrg().httpClient, ORG + '/api/data/v9.0'), '/roles?$select=roleid']],
  'fake-app-components.js': () => {
    const { FakeGenPageServer, appTransport, API } = helper('fake-genpage-server.js');
    return [['ROUTES', viaHttp(helper('fake-app-components.js').withAppComponents(appTransport(new FakeGenPageServer()), { tables: [] }).http, API), '/savedqueries?$select=savedqueryid']];
  },
  'fake-apps-org.js': () => [['ROUTES', viaRequest(helper('fake-apps-org.js').createFakeAppsOrg().request, ORG + '/api/data/v9.0'), '/roles?$select=roleid']],
  'fake-genpage-server.js': () => {
    const { FakeGenPageServer, appTransport, API } = helper('fake-genpage-server.js');
    return [['ROUTES', viaHttp(new FakeGenPageServer().http(), API), '/organizations?$select=languagecode'],
      ['APP_ROUTES', viaHttp(appTransport(new FakeGenPageServer()).http, API), '/appmodules?$select=appmoduleid']];
  },
  'fake-lifecycle-org.js': () => {
    const org = helper('fake-lifecycle-org.js').createLifecycleOrg();
    return [['ROUTES', viaRequest(org.request, org.origin + '/api/data/v9.0'), '/roles?$select=roleid']];
  },
  'fake-config-org.js': () => [['ROUTES', viaRequest(helper('fake-config-org.js').createConfigOrg().request, ORG + '/api/data/v9.0'), '/solutions?$select=solutionid']],
  'fake-power-platform.js': () => {
    const { createCloud, DATAVERSE_TOKEN } = helper('fake-power-platform.js');
    const cloud = createCloud();
    // Two surfaces: the Web API requests, and the collection a script's dataverseRequest reads; a success on either is the fake's.
    const send = async (method, where) => {
      const sent = statusOf(await cloud.request({ url: ORG + '/api/data/v9.2' + where, method, headers: { Authorization: 'Bearer ' + DATAVERSE_TOKEN }, body: method === 'GET' ? null : '{}' }));
      return sent >= 200 && sent < 300 ? sent : method === 'GET' ? cloud.dataverseCollection(where.slice(1) + (where.includes('?') ? '' : '?$select=name')).status : sent;
    };
    return [['ROUTES', send, '/connectionreferences?$select=name']];
  },
  'role-wire.js': () => {
    const wire = { log: [], request: async () => ({ statusCode: 404, headers: {}, body: '' }) };
    helper('role-wire.js').withRoles(wire);
    return [['ROUTES', viaRequest(wire.request, ORG + '/api/data/v9.2'), '/roles?$select=roleid']];
  },
  'engine-entry-route.js': () => {
    const { isAdmissionRead } = helper('engine-entry-route.js');
    // The engine route forwards an admission read and throws on anything else (its unknown-route fallback).
    return [['ROUTES', async (method, where) => { if (method === 'GET' && isAdmissionRead(where.slice(1))) return 200; throw new Error('not the command\'s to send'); }, '/roles?$select=roleid']];
  },
};
// The helpers the participating set's pattern also matches that dispatch no Web API request of their own.
const NOT_DISPATCHERS = {
  'fake-access-helper-thread.js': 'a stand-in for the Windows account helper\'s worker; it answers lookups, not Web API routes',
  'fake-auth.js': 'stubs the sign-in module; it answers no Web API route',
  'fake-genpage.js': 'a stand-in for the page backend\'s callers; it holds pages, not Web API routes',
  'fake-genpage-sdk.js': 'a stand-in for the page SDK\'s calls, not for Web API routes',
  'fake-lifecycle-dependents.js': 'what uses a component, answered only through fake-lifecycle-org.js\'s gated dispatch',
  'fake-lifecycle-metadata.js': 'the metadata half of fake-lifecycle-org.js, reached only through that fake\'s gated dispatch',
  'fake-pac.js': 'a fake pac executable; it sends no Web API request',
  'fake-pac-program.js': 'the program behind the fake pac executable',
  'fake-routes.js': 'the declaration mechanism itself',
};
const PARTICIPATING_FILE = /^(fake-(?!.*-preload\.js$).*|role-wire|engine-entry-route)\.js$/;
// Each inline fake: the test file that holds it. That file gates its fake's dispatch on INLINE_ROUTES[key] and runs declarationProblems
// through it (the dispatch is local to that test).
const INLINE_FILES = {
  'grant-plan-live-labels': path.join(SORTED_TESTS_DIR, 'features/grant-plan-live-labels.test.js'),
  'privilege-map-admission': path.join(SORTED_TESTS_DIR, 'features/privilege-map-admission.test.js'),
  'app-build-grant-admission': path.join(SORTED_TESTS_DIR, '..', '..', 'engine', 'tests', 'app-build-grant-admission.test.js'),
};
const isDeclaration = (routes) => Boolean(routes) && Object.isFrozen(routes) && typeof routes.admits === 'function' && Array.isArray(routes.served) && Array.isArray(routes.unserved);

test('every fake the runs dispatch to is accounted for: it declares the first resources its dispatch admits, or it dispatches none', () => {
  const files = fs.readdirSync(HELPERS).filter((f) => PARTICIPATING_FILE.test(f)).sort();
  assert.deepEqual(files, [...Object.keys(PARTICIPATING), ...Object.keys(NOT_DISPATCHERS)].sort());
  for (const file of Object.keys(PARTICIPATING)) assert.ok(isDeclaration(helper(file).ROUTES), `${file} exports no route declaration (helpers/fake-routes.js)`);
  assert.ok(isDeclaration(helper('fake-genpage-server.js').APP_ROUTES), 'fake-genpage-server.js exports no APP_ROUTES declaration');
  for (const [key, file] of Object.entries(INLINE_FILES)) {
    assert.ok(isDeclaration(INLINE_ROUTES[key]), key);
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(text.includes(`INLINE_ROUTES['${key}'].admits(`), `${path.basename(file)} does not gate its fake on INLINE_ROUTES['${key}']`);
    assert.ok(text.includes(`declarationProblems(INLINE_ROUTES['${key}']`), `${path.basename(file)} does not exercise its declaration`);
  }
  assert.deepEqual(Object.keys(INLINE_ROUTES).sort(), Object.keys(INLINE_FILES).sort());
});

test('participating fakes declare first resources from the fixture and reject the recorded 404 spelling', () => {
  const declarations = [
    ...Object.keys(PARTICIPATING).map((file) => [file, helper(file).ROUTES]),
    ['fake-genpage-server.js APP_ROUTES', helper('fake-genpage-server.js').APP_ROUTES],
    ...Object.entries(INLINE_ROUTES).map(([key, routes]) => [`inline ${key}`, routes]),
  ];
  const accepted = new Set();
  const problems = [];
  for (const [label, routes] of declarations) {
    assert.ok(isDeclaration(routes), `${label} exports no route declaration`);
    for (const name of routes.served) { const p = declarationProblem(name, names, { accepted }); if (p) problems.push(`${label}: ${p}`); }
    for (const name of routes.unserved) { const p = declarationProblem(name, names, { kind: 'unserved' }); if (p) problems.push(`${label}: ${p}`); }
  }
  assert.deepEqual(problems, []);
  // Report the explicit exceptions used by the fake declarations separately.
  assert.deepEqual([...accepted].sort(), TABLE_EXCEPTIONS);
  // Each name the fixture records as answered 404 is still declared unserved by a fake that answers it: none is kept for nothing.
  for (const name of Object.keys(names.declaredUnserved)) assert.ok(declarations.some(([, r]) => r.unserved.includes(name)), `${name} is no longer declared`);
  // Refused: an invented name, a known table under a set the platform does not use for it, a set no run creates, the historical
  // spelling as a served name, and a name declared unserved that no live environment is recorded as answering 404.
  for (const name of ['privilegeobjecttypecodeset', 'webresources', 'contoso_widgets', 'constructor', 'sitemaps_x']) assert.ok(declarationProblem(name, names), name);
  assert.match(String(declarationProblem('privilegeobjecttypecodeses', names)), /only as unserved/);
  assert.match(String(declarationProblem('roles', names, { kind: 'unserved' })), /does not record it/);
});

test('through each fake\'s own dispatch, a served name\'s neighbour gets no success and a name a live environment answers 404 is answered 404', async () => {
  const problems = [];
  for (const [file, make] of Object.entries(PARTICIPATING)) {
    for (const [label, send, probe] of make()) {
      const routes = label === 'APP_ROUTES' ? helper(file).APP_ROUTES : helper(file).ROUTES;
      assert.ok(isDeclaration(routes), `${file} ${label} exports no route declaration`);
      // Not vacuous: the same send reaches the fake, which answers a route it serves.
      assert.ok(routes.admits(probe), `${file} ${label} does not declare ${probe}`);
      const status = await send('GET', probe);
      assert.ok(status >= 200 && status < 300, `${file} ${label}: GET ${probe} answered ${status}`);
      problems.push(...(await declarationProblems(routes, send)).map((p) => `${file} ${label}: ${p}`));
    }
  }
  assert.deepEqual(problems, []);
  // The neighbour is the served name with a suffix, which a prefix pattern such as /^\/roles/ would otherwise answer.
  assert.equal(NEIGHBOUR, '_not_a_served_set');
});

// A `$batch` change set is one gated request whose children a fake may then match by its own patterns: fake-apps-org.js `batch()`
// applies them itself rather than through its gated dispatch. So each child is held to the declaration before it is matched, and that is
// shown with the matcher as written and with it widened (the source compiled with only that matcher changed): to the one neighbour
// `sitemaps_not_a_served_set`, and to any set at all. A neighbour child must get no success; a served child still does (not vacuous).
// The change set is written as the SDK writes it (helpers/fake-apps-org.js parseBatch shows the shape).
const Module = require('node:module');
const REMOVABLE = "op.method === 'DELETE' && new RegExp(`^/(appmodules|sitemaps)";
const widened = (alternatives) => `op.method === 'DELETE' && new RegExp(\`^/(${alternatives})`;
function appsOrgWith(matcher) {
  const file = path.join(HELPERS, 'fake-apps-org.js');
  const text = fs.readFileSync(file, 'utf8');
  assert.equal(text.split(REMOVABLE).length, 2, 'batch()\'s removable matcher is not in fake-apps-org.js exactly once');
  if (matcher === null) return helper('fake-apps-org.js');
  const mutated = new Module(file, module);
  mutated.filename = file;
  mutated.paths = Module._nodeModulePaths(HELPERS);
  mutated._compile(text.replace(REMOVABLE, matcher), file);
  return mutated.exports;
}
const changeSet = (paths) => [
  '--batch_1', 'Content-Type: multipart/mixed;boundary=changeset_1', '',
  ...paths.flatMap((p, i) => ['--changeset_1', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', `Content-ID: ${i + 1}`, '', `DELETE ${ORG}/api/data/v9.0${p} HTTP/1.1`, '']),
  '--changeset_1--', '--batch_1--', '',
].join('\r\n');
async function childStatuses(make, childPath) {
  const org = make.createFakeAppsOrg();
  const answer = await org.request({ url: `${ORG}/api/data/v9.0/$batch`, method: 'POST', headers: { 'Content-Type': 'multipart/mixed;boundary=batch_1' }, body: changeSet([childPath]) });
  const inner = answer.statusCode >= 200 && answer.statusCode < 300 ? [...String(answer.body).matchAll(/^HTTP\/1\.1 (\d{3})/gm)].map((m) => Number(m[1])) : [];
  return { outer: answer.statusCode, inner };
}
test('a change set\'s children are held to the declaration: through fake-apps-org.js, a served set\'s neighbour inside $batch gets no success, with batch()\'s matcher as written or widened to it', async () => {
  const served = helper('fake-apps-org.js').ROUTES.served.filter((n) => /^[A-Za-z_]\w*$/.test(n));
  const variants = [['as written', null], ['widened to sitemaps_not_a_served_set', widened('appmodules|sitemaps|sitemaps_not_a_served_set')], ['widened to any set', widened('[A-Za-z_][A-Za-z0-9_]*')]];
  const problems = [];
  for (const [label, matcher] of variants) {
    const make = appsOrgWith(matcher);
    const control = await childStatuses(make, `/sitemaps(${ID})`);
    assert.deepEqual(control, { outer: 200, inner: [204] }, `${label}: a served child is applied`);
    for (const name of matcher && matcher.includes('sitemaps_not_a_served_set') ? ['sitemaps'] : served) {
      const where = `/${name}${NEIGHBOUR}(${ID})`;
      const { outer, inner } = await childStatuses(make, where);
      if (inner.some((s) => s >= 200 && s < 300)) problems.push(`${label}: DELETE ${where} inside $batch answered ${outer} with ${inner.join(', ')}`);
    }
  }
  assert.deepEqual(problems, []);
});

test('participating fake table declarations match fixture or replayed set names, with exceptions reported separately', async () => {
  const CREATED = await createdNow();
  const org = createLifecycleOrg({ fieldSecurity: true, configuration: true });
  const problems = [];
  const accepted = new Set();
  for (const [logical, table] of org.metadata.tables) {
    const problem = tableProblem(logical, table.EntitySetName, names, { custom: table.IsCustomEntity === true, created: CREATED, accepted });
    if (problem) problems.push(problem);
  }
  assert.ok(org.metadata.tables.size > 30, `only ${org.metadata.tables.size} tables`);
  const own = (map, key) => Object.prototype.hasOwnProperty.call(map, key);
  const knownSet = (set) => {
    if (!own(names.acceptedExceptions.entitySets, set)) return own(names.entitySets, set);
    accepted.add(`entity set ${set}`);
    return true;
  };
  const navigationsOf = (set) => (own(names.navigations, set) ? names.navigations[set] : []);
  // The lifecycle fake's navigations, and the sets they lead to. One table it has rows of and no definition; its set is held to the fixture by the fake's declaration, above.
  const withoutDefinition = [];
  for (const [logical, schema] of Object.entries(RECORD_SCHEMA)) {
    const table = org.metadata.tables.get(logical);
    if (!table) { withoutDefinition.push(logical); continue; }
    const set = table.EntitySetName;
    for (const [nav, target] of Object.entries(schema.navigations || {})) {
      if (!navigationsOf(set).includes(nav)) problems.push(`${set}/${nav} is not a navigation the fixture knows`);
      if (!knownSet(target)) problems.push(`${set}/${nav} leads to '${target}', which is not in the fixture`);
    }
    for (const [nav, { set: target }] of Object.entries(schema.collections || {})) {
      if (!navigationsOf(set).includes(nav)) problems.push(`${set}/${nav} is not a navigation the fixture knows`);
      if (!knownSet(target)) problems.push(`${set}/${nav} leads to '${target}', which is not in the fixture`);
    }
    for (const target of Object.values(schema.lookups || {})) if (!knownSet(target)) problems.push(`a lookup of ${logical} leads to '${target}', which is not in the fixture`);
    for (const target of Object.values(schema.expands || {})) if (!knownSet(target)) problems.push(`an expand of ${logical} leads to '${target}', which is not in the fixture`);
  }
  assert.deepEqual(withoutDefinition, ['controlconfiguration']);
  // The configuration fake's sets and navigations.
  for (const [set, spec] of Object.entries(CONFIG_SETS)) {
    if (!knownSet(set)) problems.push(`'${set}' (configuration fake) is not in the fixture`);
    for (const [nav, { set: target }] of Object.entries(spec.navs || {})) {
      if (!navigationsOf(set).includes(nav)) problems.push(`${set}/${nav} (configuration fake) is not a navigation the fixture knows`);
      if (!knownSet(target)) problems.push(`${set}/${nav} leads to '${target}', which is not in the fixture`);
    }
  }
  assert.deepEqual(problems, []);
  assert.deepEqual([...accepted].sort(), TABLE_EXCEPTIONS);
});
