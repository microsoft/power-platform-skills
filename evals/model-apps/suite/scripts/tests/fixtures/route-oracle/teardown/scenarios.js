'use strict';
// The teardown scenarios of the route oracle (record-route-oracle.js): the app spec every scenario tears down, the state each
// one starts from, and the strict in-memory environment that answers the teardown while it is recorded. A check replays from
// what a recording wrote into its fixture (inputs and completions), so this module runs only when a fixture is recorded.
//
// The environment is the placeholder `https://contoso.crm.dynamics.com`; every row id is a fixed `0a7c1e00-…` id, so nothing
// a send carries depends on the machine or the clock. A request no rule answers is not guessed at: the recorder answers it 501
// and records it as `unexpected`, which a recording refuses.

const fs = require('node:fs');
const path = require('node:path');
const { appSitemapLinkRows } = require('../../../helpers/app-sitemap-link-rows.js');
const { seedManagedDebt } = require('../../../helpers/managed-debt.js');
const { lookAnswer, MADE } = require('../../../helpers/teardown-preflight-answers.js');

const ENVIRONMENT = 'https://contoso.crm.dynamics.com';
const APP_UNIQUE_NAME = 'contoso_oracleprojects';
const SOLUTION_UNIQUE_NAME = 'ContosoOracle';

// A parent table with two child tables, each the referencing side of a 1:N this spec creates: teardown resets both children's
// default views before it deletes the relationships, and publishes both resets in one envelope — the publish managed debt
// screens (trimmed to one table, or withheld).
const SPEC = {
  solution: { uniqueName: SOLUTION_UNIQUE_NAME, displayName: 'Contoso Oracle', publisherPrefix: 'contoso' },
  app: { name: 'Oracle Projects', description: 'Projects, tasks and milestones' },
  entities: [
    { schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] },
    { schemaName: 'contoso_task', displayName: 'Task', pluralName: 'Tasks', primaryAttribute: { schemaName: 'contoso_title', displayName: 'Title' }, columns: [] },
    { schemaName: 'contoso_milestone', displayName: 'Milestone', pluralName: 'Milestones', primaryAttribute: { schemaName: 'contoso_label', displayName: 'Label' }, columns: [] },
  ],
  relationships: [
    { type: 'OneToMany', referenced: 'contoso_project', referencing: 'contoso_task', lookup: { schemaName: 'contoso_ProjectId', displayName: 'Project' } },
    { type: 'OneToMany', referenced: 'contoso_project', referencing: 'contoso_milestone', lookup: { schemaName: 'contoso_MilestoneProjectId', displayName: 'Project' } },
  ],
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Plan', subAreas: [{ entity: 'contoso_project' }, { entity: 'contoso_task' }, { entity: 'contoso_milestone' }] }] }] },
};

const ID = (n) => `0a7c1e00-0000-4000-8000-${String(n).padStart(12, '0')}`;
const APP = ID(1);
const APP_LAYER = ID(2);
const SITEMAP = ID(3);
const SOLUTION = ID(4);
const WEB_RESOURCES = { contoso_oracleprojects_icon: ID(5), contoso_oracleprojects_pagemanifest: ID(6) };
// Each child table has the default view pair the platform makes with a table (an Active and an Inactive view, created together,
// neither deletable), and one parent lookup in both; the relationship that put the lookup there has a fixed metadata id.
const TABLES = {
  contoso_project: { primary: 'contoso_name' },
  contoso_task: { primary: 'contoso_title', lookup: 'contoso_projectid', views: [ID(21), ID(22)], relationship: 'contoso_project_contoso_task', relationshipId: ID(31) },
  contoso_milestone: { primary: 'contoso_label', lookup: 'contoso_milestoneprojectid', views: [ID(23), ID(24)], relationship: 'contoso_project_contoso_milestone', relationshipId: ID(32) },
};
const SITEMAP_XML = '<SiteMap IntroducedVersion="7.0.0.0"><Area Id="area_work" Title="Work"><Group Id="group_plan" Title="Plan">'
  + '<SubArea Id="sub_contoso_project" Entity="contoso_project" /><SubArea Id="sub_contoso_task" Entity="contoso_task" />'
  + '<SubArea Id="sub_contoso_milestone" Entity="contoso_milestone" /></Group></Area></SiteMap>';

const JSON_HEADERS = { 'Content-Type': 'application/json; odata.metadata=minimal', 'OData-Version': '4.0' };
const json = (status, body, headers = {}) => ({ status, headers: { ...JSON_HEADERS, ...headers }, body: JSON.stringify(body) });
const rows = (value) => json(200, { value });
const noContent = () => ({ status: 204, headers: { 'OData-Version': '4.0' }, body: '' });
// Dataverse's OData error envelope: { "error": { "code": "0x…", "message": "…" } }
const odataError = (status, code, message) => json(status, { error: { code, message } });

// A view as the platform holds it: the pair differs only in its statecode condition and one word of its name.
function view(table, at) {
  const t = TABLES[table];
  return {
    savedqueryid: t.views[at],
    name: `${at ? 'Inactive' : 'Active'} ${table}`,
    canbedeleted: { Value: false, CanBeChanged: false, ManagedPropertyLogicalName: 'canbedeleted' },
    fetchxml: `<fetch version="1.0" mapping="logical"><entity name="${table}"><attribute name="${t.primary}" /><attribute name="${t.lookup}" />`
      + `<attribute name="createdon" /><order attribute="${t.primary}" descending="false" /><filter type="and">`
      + `<condition attribute="statecode" operator="eq" value="${at}" /></filter></entity></fetch>`,
    layoutxml: `<grid name="resultset" object="1" jump="${t.primary}" select="1" icon="1" preview="1"><row name="result" id="${table}id">`
      + `<cell name="${t.primary}" width="300" /><cell name="${t.lookup}" width="150" /><cell name="createdon" width="125" /></row></grid>`,
    createdon: '2024-06-01T00:00:00Z',
  };
}
const viewTable = (id) => Object.keys(TABLES).find((table) => (TABLES[table].views || []).includes(id));

// A `$batch` change set answered as the platform answers it, every operation echoed by its Content-ID:
//   --batchresponse_<b>
//   Content-Type: multipart/mixed; boundary=changesetresponse_<c>
//
//   --changesetresponse_<c>
//   Content-Type: application/http
//   Content-Transfer-Encoding: binary
//   Content-ID: 1
//
//   HTTP/1.1 204 No Content
//   OData-Version: 4.0
//
//   --changesetresponse_<c>--
//   --batchresponse_<b>--
// A change set the platform refuses is answered with the failing operation alone (nothing in the set was applied). The
// boundaries are fixed here so a recording is the same every time.
const STATUS_TEXT = { 204: 'No Content', 412: 'Precondition Failed' };
function batchAnswer(parts) {
  const lines = ['--batchresponse_0a7c1e00', 'Content-Type: multipart/mixed; boundary=changesetresponse_0a7c1e00', ''];
  for (const { id, status, body } of parts) {
    lines.push('--changesetresponse_0a7c1e00', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', `Content-ID: ${id}`, '',
      `HTTP/1.1 ${status} ${STATUS_TEXT[status]}`, 'OData-Version: 4.0', ...(body ? ['Content-Type: application/json; odata.metadata=minimal', '', JSON.stringify(body)] : ['', '']));
  }
  lines.push('--changesetresponse_0a7c1e00--', '--batchresponse_0a7c1e00--', '');
  return { status: 200, headers: { 'Content-Type': 'multipart/mixed; boundary=batchresponse_0a7c1e00', 'OData-Version': '4.0' }, body: lines.join('\r\n') };
}
// The operations of a change set the SDK sends: `Content-ID: <n>` then `<METHOD> <absolute url> HTTP/1.1`.
const batchOperations = (text) => [...String(text).matchAll(/Content-ID: (\d+)\r\n\r\n(\w+) (\S+) HTTP\/1\.1/g)]
  .map((m) => ({ id: m[1], method: m[2], path: m[3].replace(/^https:\/\/[^/]+\/api\/data\/v9\.\d+/, '') }));

// The environment's answers, rule by rule: `[pattern over "METHOD /path?query" (decoded), answer(match, req, state)]`. A rule
// that answers null passes the request on; the state (`gone`: what was deleted, `patched`: views as last written) is per run.
const RULES = [
  [/^GET \/EntityDefinitions\(LogicalName='(\w+)'\)\?\$select=EntitySetName$/, (m) => json(200, { EntitySetName: m[1] === 'webresource' ? 'webresourceset' : `${m[1]}s` })],
  // The page manifest teardown reads to prove the app's pages: this app never had one.
  [/^GET \/webresourceset\?\$select=content&\$filter=name eq '\w+'&\$top=1$/, () => rows([])],
  // Whether the app (in either layer) and the solution are managed: asked before the first step (engine/teardown/preflight.js).
  [/^GET \/appmodules(?:\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\))?\?\$select=appmoduleid,uniquename,ismanaged,createdon,modifiedon,_modifiedby_value&\$filter=uniquename eq '(\w+)'$/,
    (m, req, st) => { st.asked = m[1]; return rows(m[1] === APP_UNIQUE_NAME ? [{ appmoduleid: APP, uniquename: APP_UNIQUE_NAME, ismanaged: false, createdon: MADE }] : []); }],
  [/^GET \/solutions\?\$select=solutionid,uniquename,ismanaged&\$filter=uniquename eq '(\w+)'$/,
    (m) => rows(m[1] === SOLUTION_UNIQUE_NAME ? [{ solutionid: SOLUTION, uniquename: SOLUTION_UNIQUE_NAME, ismanaged: false }] : [])],
  [/^GET \/appmodules\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)\?\$select=appmoduleid,name,appmoduleidunique(?:,ismanaged)?&\$filter=uniquename eq '(\w+)'&\$top=1$/,
    (m, req, st) => rows(m[1] === APP_UNIQUE_NAME && !st.gone.has(`/appmodules(${APP})`) ? [{ appmoduleid: APP, name: SPEC.app.name, appmoduleidunique: APP_LAYER, ...(m[0].includes(',ismanaged&') ? { ismanaged: false } : {}) }] : [])],
  // The app by its id, asked for after a delete that failed: only its own 404 says that it is gone.
  [/^GET \/appmodules\((\S+)\)\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublished\(\)\?\$select=appmoduleid,name,appmoduleidunique,ismanaged$/,
    (m, req, st) => (m[1] === APP && !st.gone.has(`/appmodules(${APP})`) ? json(200, { appmoduleid: APP, name: SPEC.app.name, appmoduleidunique: APP_LAYER, ismanaged: false })
      : json(404, { error: { code: '0x80040217', message: `appmodule With Id = ${m[1]} Does Not Exist` } }))],
  [/^GET \/appmodules\((\S+)\)\?\$select=appmoduleid,name,uniquename,description,aiappdescription$/,
    (m) => (m[1] === APP ? json(200, { appmoduleid: APP, name: SPEC.app.name, uniquename: APP_UNIQUE_NAME, description: SPEC.app.description, aiappdescription: null }, { ETag: 'W/"5001"' }) : null)],
  // The app's sitemap link (its type-62 component, by layer and by reverse owner): helpers/app-sitemap-link-rows.js filters it.
  [/^GET \/(appmodules\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)|appmodulecomponents)\?/, (m, req) => {
    const linked = appSitemapLinkRows(req.url, { apps: [{ appmoduleid: APP, appmoduleidunique: APP_LAYER, componentstate: 0 }], components: [{ objectid: SITEMAP, componenttype: 62, _appmoduleidunique_value: APP_LAYER }] });
    return linked ? rows(linked) : null;
  }],
  [/^GET \/sitemaps\((\S+)\)\?\$select=sitemapid$/, (m) => (m[1] === SITEMAP ? json(200, { sitemapid: SITEMAP }, { ETag: 'W/"6001"' }) : null)],
  [/^GET \/sitemaps\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)\?\$select=sitemapid,sitemapnameunique,sitemapxml&\$filter=sitemapid eq (\S+)&\$top=1$/,
    (m) => rows(m[1] === SITEMAP ? [{ sitemapid: SITEMAP, sitemapnameunique: APP_UNIQUE_NAME, sitemapxml: SITEMAP_XML }] : [])],
  // Who saved the app's navigation last, and whether a change of it is not published (engine/teardown/preflight.js nameSavers): not said, and none.
  [/^GET \/sitemaps\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)\?\$select=sitemapid,sitemapname,componentstate,modifiedon,_modifiedby_value&\$filter=sitemapnameunique eq '(\w+)'$/,
    (m) => rows(m[1] === APP_UNIQUE_NAME ? [{ sitemapid: SITEMAP, sitemapname: SPEC.app.name, componentstate: 0 }] : [])],
  // The app and its sitemap go together in one change set of two conditional deletes.
  [/^POST \/\$batch$/, (m, req, st) => {
    const operations = batchOperations(req.text);
    if (!operations.length || operations.some((op) => op.method !== 'DELETE')) return null;
    for (const op of operations) st.gone.add(op.path);
    return batchAnswer(operations.map((op) => ({ id: op.id, status: 204 })));
  }],
  [/^GET \/savedqueries\?\$select=savedqueryid,name,canbedeleted,fetchxml,createdon&\$filter=returnedtypecode eq '(\w+)' and querytype eq 0$/,
    (m, req, st) => rows(TABLES[m[1]] && TABLES[m[1]].views && !st.gone.has(`/EntityDefinitions(LogicalName='${m[1]}')`) ? [view(m[1], 0), view(m[1], 1)].map(({ layoutxml, ...row }) => row) : [])],
  [/^GET \/savedqueries\((\S+)\)\?\$select=savedqueryid$/, (m, req, st) => {
    const table = viewTable(m[1]);
    if (!table) return null;
    // One view's version is a timestamp, as some platform rows carry: the If-Match its reset sends must carry it exactly.
    const etag = !st.patched[m[1]] && m[1] === ID(24) ? 'W/"2024-06-01T00:00:00Z"' : `W/"${(st.patched[m[1]] ? 7100 : 7000) + Number(m[1].slice(-2))}"`;
    return json(200, { savedqueryid: m[1] }, { ETag: etag });
  }],
  [/^GET \/savedqueries\((\S+)\)\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublished\(\)\?\$select=savedqueryid,name,description,fetchxml,layoutxml,querytype,returnedtypecode,isdefault$/, (m, req, st) => {
    const table = viewTable(m[1]);
    if (!table) return null;
    const at = TABLES[table].views.indexOf(m[1]);
    const { savedqueryid, name, fetchxml, layoutxml } = { ...view(table, at), ...(st.patched[m[1]] || {}) };
    return json(200, { savedqueryid, name, description: null, fetchxml, layoutxml, querytype: 0, returnedtypecode: table, isdefault: at === 0 });
  }],
  [/^PATCH \/savedqueries\((\S+)\)\?\$select=savedqueryid$/, (m, req, st) => {
    if (!viewTable(m[1]) || !req.json) return null;
    st.patched[m[1]] = { fetchxml: req.json.fetchxml, layoutxml: req.json.layoutxml };
    return json(200, { savedqueryid: m[1] }, { ETag: `W/"${7100 + Number(m[1].slice(-2))}"` });
  }],
  [/^POST \/PublishXml$/, () => noContent()],
  // Nothing of a table is saved and not published but what this run wrote: asked before its stock views are reset (engine/teardown/stock-view-lookup.js).
  [/^GET \/(?:systemforms|savedqueries|savedqueryvisualizations)\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)\?\$select=\w+,name,componentstate&\$filter=\w+ eq '\w+' and componentstate ne 0$/, () => rows([])],
  [/^GET \/RelationshipDefinitions\?\$filter=SchemaName eq '(\w+)'&\$select=MetadataId$/, (m, req, st) => {
    const table = Object.values(TABLES).find((t) => t.relationship === m[1]);
    return rows(table && !st.gone.has(`/RelationshipDefinitions(${table.relationshipId})`) ? [{ MetadataId: table.relationshipId }] : []);
  }],
  [/^GET \/EntityDefinitions\?\$select=LogicalName,SchemaName,EntitySetName,DisplayName,IsCustomEntity$/, (m, req, st) => {
    const label = (text) => ({ LocalizedLabels: [{ Label: text, LanguageCode: 1033 }], UserLocalizedLabel: { Label: text, LanguageCode: 1033 } });
    const custom = Object.keys(TABLES).filter((table) => !st.gone.has(`/EntityDefinitions(LogicalName='${table}')`))
      .map((table) => ({ LogicalName: table, SchemaName: table, EntitySetName: `${table}s`, IsCustomEntity: true, DisplayName: label(table) }));
    return rows([{ LogicalName: 'account', SchemaName: 'Account', EntitySetName: 'accounts', IsCustomEntity: false, DisplayName: label('Account') }, ...custom]);
  }],
  // No table of this app has business rules.
  [/^GET \/workflows\?\$select=workflowid,name,type,statecode&\$filter=primaryentity eq '\w+' and category eq 2 and \(type eq 1 or type eq 2\)$/, () => rows([])],
  [/^GET \/webresourceset\?\$select=webresourceid,name&\$filter=name eq '(\w+)'&\$top=1$/, (m, req, st) => {
    const id = WEB_RESOURCES[m[1]];
    return rows(id && !st.gone.has(`/webresourceset(${id})`) ? [{ webresourceid: id, name: m[1] }] : []);
  }],
  [/^GET \/solutions\?\$select=solutionid,uniquename(,ismanaged)?&\$filter=uniquename eq '(\w+)'&\$top=1$/,
    (m, req, st) => rows(m[2] === SOLUTION_UNIQUE_NAME && !st.gone.has(`/solutions(${SOLUTION})`) ? [{ solutionid: SOLUTION, uniquename: SOLUTION_UNIQUE_NAME, ...(m[1] ? { ismanaged: false } : {}) }] : [])],
  [/^DELETE (\/(?:RelationshipDefinitions|EntityDefinitions|webresourceset|solutions)\(\S+\))$/, (m, req, st) => { st.gone.add(m[1]); return noContent(); }],
  // What is on the tables, who uses them (nobody else) and what the creation record has of them (each, as made for the app that was asked for): engine/teardown/ownership.js.
  // Nothing is in a solution of another name.
  [/^GET \/solutioncomponents\?/, () => rows([])],
  // A table an earlier run deleted: its own 404, and the list that has it no more, which proves it.
  [/^GET \/EntityDefinitions\(LogicalName='(\w+)'\)/, (m, req, st) => (st.gone.has(`/EntityDefinitions(LogicalName='${m[1]}')`) ? odataError(404, '0x80060888', `EntityMetadata With Id = LogicalName='${m[1]}' does not exist.`) : null)],
  [/^GET \/EntityDefinitions\?\$select=LogicalName&\$filter=LogicalName eq '(\w+)'$/, (m, req, st) => rows(TABLES[m[1]] && !st.gone.has(`/EntityDefinitions(LogicalName='${m[1]}')`) ? [{ LogicalName: m[1], MetadataId: ID(41) }] : [])],
  [/^GET (\/.+)$/, (m, req, st) => {
    const answer = lookAnswer(m[1], st.made || (st.made = []), { solution: SOLUTION, app: { id: st.asked === APP_UNIQUE_NAME ? APP : null, name: st.asked } });
    return answer && json(answer.status, answer.body);
  }],
];

// The environment of one scenario: `refuse(line, req, state)` answers first (the platform refusing a request in its words).
function environment(refuse) {
  return (req, shared) => {
    const st = shared.state || (shared.state = { gone: new Set(), patched: {} });
    const line = `${req.method} ${req.path}`;
    const refused = refuse && refuse(line, req, st);
    if (refused) return refused;
    for (const [pattern, answer] of RULES) {
      const m = pattern.exec(line);
      const answered = m && answer(m, req, st);
      if (answered) return answered;
    }
    return null;
  };
}

// The app folder every scenario runs from: `<run>/app` with its app-spec.json, and the workspace beside it.
function writeApp(runDir) {
  fs.mkdirSync(path.join(runDir, 'app'), { recursive: true });
  fs.writeFileSync(path.join(runDir, 'app', 'app-spec.json'), `${JSON.stringify(SPEC, null, 2)}\n`);
}
const workspaceOf = (runDir) => path.join(runDir, 'app', '.maker-workspace');
// Managed debt as an earlier build leaves it, through the store's own operations (helpers/managed-debt.js): a pending attempt
// holds its table; an uncertain publish (dispatched, never confirmed) blocks it.
function seedDebt(runDir, environmentUrl, debts) {
  const args = { workspaceDir: workspaceOf(runDir), environment: environmentUrl, appUniqueName: APP_UNIQUE_NAME, solutionUniqueName: SOLUTION_UNIQUE_NAME };
  for (const debt of debts) seedManagedDebt(args, debt);
}

const TEARDOWN = ['--env', ENVIRONMENT, '--spec', '@app-spec.json', '--apply', '--allow-destructive'];
const PUBLISH = 'POST https://contoso.crm.dynamics.com/api/data/v9.0/PublishXml';
const BATCH = 'POST https://contoso.crm.dynamics.com/api/data/v9.0/$batch';
const BOTH_RESETS = '<importexportxml><entities><entity>contoso_task</entity><entity>contoso_milestone</entity></entities></importexportxml>';
const MILESTONE_RESET = '<importexportxml><entities><entity>contoso_milestone</entity></entities></importexportxml>';
const TASK_RESET = '<importexportxml><entities><entity>contoso_task</entity></entities></importexportxml>';
const API = 'https://contoso.crm.dynamics.com/api/data/v9.0';
const TABLE_DELETE = (table) => `DELETE https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='${table}')`;
const RELATIONSHIP_DELETE = (id) => `DELETE https://contoso.crm.dynamics.com/api/data/v9.0/RelationshipDefinitions(${id})`;
// The op as the product route sends it: Node is handed the WHATWG-parsed href, which percent-encodes the `$filter` value's
// apostrophes (the same bytes the retired older route put on the wire: the two routes' below-socket transcripts were compared before it was removed).
const SOLUTION_LOOKUP = "GET https://contoso.crm.dynamics.com/api/data/v9.0/solutions?$select=solutionid%2Cuniquename%2Cismanaged&$filter=uniquename%20eq%20%27ContosoOracle%27&$top=1";
const SOLUTION_LOOKUP_LINE = "GET /solutions?$select=solutionid,uniquename,ismanaged&$filter=uniquename eq 'ContosoOracle'&$top=1";

// Each scenario: what it starts from (`setup`), how the environment answers (`answer`), the command line, an optional cancel
// point, and the facts its author expects whatever is recorded (record-route-oracle.js checks them against every run).
const scenarios = {
  'no-debt': {
    summary: 'no managed binding store: the whole app is torn down, the two view resets published in one envelope',
    setup: ({ runDir }) => writeApp(runDir),
    answer: environment(),
    facts: [
      { kind: 'end', status: 0 },
      { kind: 'sends', op: BATCH, count: 1, bodyIncludes: ['If-Match: W/"5001"', 'If-Match: W/"6001"'] },
      { kind: 'sends', op: PUBLISH, count: 1, bodyIncludes: [BOTH_RESETS] },
      { kind: 'stdout-json', match: { ok: true, errors: [] } },
    ],
  },
  'debt-publish-passes': {
    summary: 'managed debt on a table no reset publishes: the reset publish is permitted and sent whole',
    setup: ({ runDir, environment: env }) => { writeApp(runDir); seedDebt(runDir, env, [{ key: 'contoso_project/held', table: 'contoso_project', id: ID(93) }]); },
    answer: environment(),
    facts: [
      { kind: 'end', status: 0 },
      { kind: 'sends', op: PUBLISH, count: 1, bodyIncludes: [BOTH_RESETS] },
    ],
  },
  'debt-publish-trimmed': {
    summary: 'managed debt holds one reset table: the reset publish is trimmed to the other table',
    setup: ({ runDir, environment: env }) => { writeApp(runDir); seedDebt(runDir, env, [{ key: 'contoso_task/held', table: 'contoso_task', id: ID(91) }]); },
    answer: environment(),
    facts: [
      { kind: 'end', status: 0 },
      { kind: 'sends', op: PUBLISH, count: 1, bodyIncludes: [MILESTONE_RESET] },
    ],
  },
  'debt-publish-withheld': {
    summary: 'managed debt holds one reset table and blocks the other: the reset publish is withheld',
    setup: ({ runDir, environment: env }) => {
      writeApp(runDir);
      seedDebt(runDir, env, [{ key: 'contoso_task/held', table: 'contoso_task', id: ID(91) }, { key: 'contoso_milestone/held', table: 'contoso_milestone', id: ID(92), uncertain: true }]);
    },
    answer: environment(),
    facts: [
      { kind: 'end', status: 0 },
      { kind: 'sends', op: PUBLISH, count: 0 },
    ],
  },
  'debt-unreadable': {
    summary: 'the managed binding store cannot be read: teardown treats every table as withheld',
    setup: ({ runDir, environment: env }) => {
      writeApp(runDir);
      seedDebt(runDir, env, [{ key: 'contoso_task/held', table: 'contoso_task', id: ID(91) }]);
      const ws = workspaceOf(runDir);
      const store = fs.readdirSync(ws).find((name) => /^managed-bindings\.[0-9a-f]{64}\.json$/i.test(name));
      const file = path.join(ws, store);
      // Unreadable as a store though it is valid JSON: a schema version this code does not know, as a newer build would write.
      // (A truncated file would do too, but its message quotes the JSON parser, whose wording differs between Node versions.)
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      fs.writeFileSync(file, `${JSON.stringify({ ...data, schemaVersion: 99 }, null, 2)}\n`);
    },
    answer: environment(),
    facts: [
      { kind: 'sends', op: PUBLISH, count: 0 },
    ],
  },
  'conditional-batch-refused': {
    summary: 'the app and sitemap change set is refused on a stale version: nothing in it is applied and the rest is not attempted',
    setup: ({ runDir }) => writeApp(runDir),
    answer: environment((line, req) => {
      if (line !== 'POST /$batch') return null;
      const operations = batchOperations(req.text);
      const sitemap = operations.find((op) => op.path.startsWith('/sitemaps('));
      return sitemap ? batchAnswer([{ id: sitemap.id, status: 412, body: { error: { code: '0x80060882', message: 'The version of the existing record doesn\'t match the RowVersion property provided.' } } }]) : null;
    }),
    facts: [
      { kind: 'end', status: 1 },
      { kind: 'sends', op: BATCH, count: 1, bodyIncludes: ['If-Match: W/"5001"', 'If-Match: W/"6001"'] },
      { kind: 'sends', op: TABLE_DELETE('contoso_task'), count: 0 },
      { kind: 'stdout-json', match: { ok: false } },
    ],
  },
  'failure-midway': {
    summary: 'the platform refuses one table delete: the steps before it stand, the failure is reported, the rest follows its rules',
    setup: ({ runDir }) => writeApp(runDir),
    answer: environment((line) => (line === "DELETE /EntityDefinitions(LogicalName='contoso_task')"
      ? odataError(403, '0x80040220', 'Principal user is missing prvDeleteEntity privilege.') : null)),
    facts: [
      { kind: 'end', status: 1 },
      { kind: 'sends', op: TABLE_DELETE('contoso_task'), count: 1 },
      { kind: 'stdout-json', match: { ok: false } },
    ],
  },
  cancel: {
    summary: 'the maker interrupts the run while a table delete is in flight (SIGINT as a terminal delivers it)',
    setup: ({ runDir }) => writeApp(runDir),
    answer: environment(),
    cancel: { op: TABLE_DELETE('contoso_task'), call: 1, attempt: 1 },
    facts: [
      { kind: 'end', cancelled: 'SIGINT' },
      { kind: 'sends', op: TABLE_DELETE('contoso_project'), count: 0 },
    ],
  },
  'retry-transient': {
    summary: 'the platform is briefly unavailable to a read (503) and throttles a relationship delete (429, Retry-After 1): each is retried and the run completes',
    setup: ({ runDir }) => writeApp(runDir),
    answer: environment((line, req, st) => {
      st.tries = st.tries || {};
      const first = (key) => { st.tries[key] = (st.tries[key] || 0) + 1; return st.tries[key] === 1; };
      if (line === SOLUTION_LOOKUP_LINE && first('solutions')) return odataError(503, '0x80040216', 'The service is temporarily unavailable.');
      if (line === `DELETE /RelationshipDefinitions(${ID(31)})` && first('relationship')) return { ...odataError(429, '0x80072321', 'Number of requests exceeded the limit.'), headers: { ...JSON_HEADERS, 'Retry-After': '1' } };
      return null;
    }),
    facts: [
      { kind: 'end', status: 0 },
      { kind: 'retried', op: SOLUTION_LOOKUP },
      { kind: 'retried', op: RELATIONSHIP_DELETE(ID(31)) },
      { kind: 'stdout-json', match: { ok: true, errors: [] } },
    ],
  },
  'delayed-response': {
    summary: 'the reset publish is answered only after a delay: the run waits for it and completes',
    setup: ({ runDir }) => writeApp(runDir),
    answer: environment((line) => (line === 'POST /PublishXml' ? { ...noContent(), delayMs: 300 } : null)),
    facts: [
      { kind: 'end', status: 0 },
      { kind: 'sends', op: PUBLISH, count: 1, bodyIncludes: [BOTH_RESETS] },
    ],
  },
  'gate-at-entry-client': {
    summary: 'the transport gate the command line puts around its port, reached through the HTTP client the command line builds (a held table): before the teardown\'s own first call the oracle offers that client the publishes the gate exists to trim, withhold or refuse, then the teardown runs as in debt-publish-trimmed',
    level: 'command-line+probes',
    note: 'teardown asks the barrier before it builds a reset publish and the barrier is filled before the client exists, so the teardown\'s own publishes never need the gate to decide; the probes are requests the teardown never makes, offered through the client and gate the real entry built',
    probes: [
      { name: 'publish-held-and-free', call: 'post', args: [`${API}/PublishXml`, { ParameterXml: BOTH_RESETS }] },
      { name: 'publish-held-only', call: 'post', args: [`${API}/PublishXml`, { ParameterXml: TASK_RESET }] },
      { name: 'publish-all', call: 'post', args: [`${API}/PublishAllXml`, {}] },
      { name: 'publish-free-only', call: 'post', args: [`${API}/PublishXml`, { ParameterXml: MILESTONE_RESET }] },
      // Two reads of one target in flight at once, with one frozen options object: the first is answered last, so a send
      // matched to "the latest offer of its method" would hand each read the other's answer.
      { name: 'overlapping-reads', together: [{ call: 'get', args: [`${API}/WhoAmI`] }, { call: 'get', args: [`${API}/WhoAmI`] }], sharedOptions: { headers: { Prefer: 'odata.include-annotations="*"' } } },
    ],
    setup: ({ runDir, environment: env }) => { writeApp(runDir); seedDebt(runDir, env, [{ key: 'contoso_task/held', table: 'contoso_task', id: ID(91) }]); },
    answer: environment((line, req) => (line === 'GET /WhoAmI' ? { ...json(200, { UserId: ID(80 + req.call) }), ...(req.call === 1 ? { delayMs: 200 } : {}) } : null)),
    facts: [
      { kind: 'end', status: 0 },
      // 2, not 3: on the product route the first probe (publish-held-and-free), which the gate would trim to the free table, is
      // refused as `gate-scope-refused` instead of sent trimmed (engine/context/scope-lineage.js; docs/architecture/guardrails.md), where the retired older route sent it trimmed.
      { kind: 'sends', op: PUBLISH, count: 2, bodyIncludes: [MILESTONE_RESET] },
      { kind: 'sends', op: 'POST https://contoso.crm.dynamics.com/api/data/v9.0/PublishAllXml', count: 0 },
    ],
  },
  'gate-below-entry': {
    summary: 'BELOW the command line: the transport gate the entry puts around the port, driven with the real barrier the entry opens (a held table), offered the publishes it exists to trim, withhold or refuse',
    entry: 'scripts/tests/fixtures/route-oracle/teardown/gate-below-entry.js',
    level: 'below-entry',
    note: 'teardown asks the barrier before it builds a reset publish and the barrier is filled before the client exists, so through the command line the gate never has to decide; this driver opens the barrier as the entry does and offers the gate those publishes directly',
    argv: ['--env', ENVIRONMENT, '--spec', '@app-spec.json'],
    setup: ({ runDir, environment: env }) => { writeApp(runDir); seedDebt(runDir, env, [{ key: 'contoso_task/held', table: 'contoso_task', id: ID(91) }]); },
    answer: environment(),
    facts: [
      { kind: 'end', status: 0 },
      { kind: 'sends', op: PUBLISH, count: 2, bodyIncludes: [MILESTONE_RESET] },
      { kind: 'sends', op: 'POST https://contoso.crm.dynamics.com/api/data/v9.0/PublishAllXml', count: 0 },
      { kind: 'sends', op: BATCH, count: 0 },
    ],
  },
};
for (const scenario of Object.values(scenarios)) {
  scenario.argv = scenario.argv || TEARDOWN;
  scenario.cwd = '<run>/app';
}

// The command line's --apply on the product (engine) route, through the tests' entry for it (helpers/teardown-engine-entry.js:
// teardown-model-app.js runOnEngine over a socket the entry hands it). `route: 'product'` has the recorder answer the engine's own
// Node requests and run its backoffs on a logical clock (route-oracle-recorder.js runEntry), with no preload.
// A whole teardown is about seventy requests since it first looks at everything it may delete, each line whole.
const maxBytes = 256 * 1024;

module.exports = { operation: 'teardown', entry: 'scripts/tests/helpers/teardown-engine-entry.js', route: 'product', maxBytes, scenarios };
