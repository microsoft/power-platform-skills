'use strict';
// The build scenarios of the route oracle (record-route-oracle.js): build-model-app.js run whole, through its real command line,
// against the stateful in-memory organisation (helpers/route-oracle-org.js). A check replays from what a recording wrote into
// its fixture (inputs and completions), so this module runs only when a fixture is recorded.

const fs = require('fs');
const path = require('path');
const org = require('../../../helpers/route-oracle-org.js');

const ENTRY = 'scripts/build-model-app.js';
const APPLY = ['--env', org.ENVIRONMENT, '--spec', '@app-spec.json', '--apply', '--non-interactive'];

const THEME = { basePaletteColor: '#0F6CBD', appHeader: { background: '#112233', foreground: '#FFFFFF' } };
const THEME_CHANGED = { basePaletteColor: '#0F6CBD', appHeader: { background: '#445566', foreground: '#FFFFFF' } };
const THEMED = { themeDefinitions: true };

// A table with the three columns a declared business rule reads and sets, and the rule (managed whole as one workflow: created
// Draft under a stable id, then activated by a conditional write).
const RULE_TABLE = {
  schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
  columns: [
    { schemaName: 'contoso_status', displayName: 'Status', type: 'Choice', options: ['Open', 'Closed'] },
    { schemaName: 'contoso_notes', displayName: 'Notes', type: 'Memo' },
  ],
};
const RULE = {
  entity: 'contoso_project', name: 'Hide notes when closed', reconcile: 'declared',
  conditions: [{ key: 'closed', field: 'contoso_status', operator: 'Equals', value: '100000001', dataType: 'Picklist' }],
  actions: [{ key: 'hide-notes', type: 'SetVisibility', field: 'contoso_notes', visible: false }],
};
const ruleSpec = () => org.spec({ minimumPluginVersion: '2.21.0', entities: [RULE_TABLE], businessRules: [RULE] });
// The rule's activation: the state change, a write conditional on the version the run read.
const ACTIVATION = /^PATCH \/workflows\(/;
// A prior build whose declared rule's activation lost its answer and was NOT carried out (`unapplied: true`: the organisation
// never applied the state change): its outcome is persisted as unproved (unconfirmed) in the workspace's binding store
// (workflowEffects), so the next build's workflow gate is bound even with no rule declared. The prior runs through the
// recorder's setup entry, chained in the same workspace; it is not itself a recording.
const UNPROVED_ACTIVATION = { prior: { spec: ruleSpec(), cut: { op: ACTIVATION, unapplied: true }, fails: true, argv: APPLY }, envOptions: { workflows: true } };
// The same rule without `reconcile: "declared"`: the legacy business-rules path, which would write the very row that is unproved.
const legacyRuleSpec = () => org.spec({ minimumPluginVersion: '2.21.0', entities: [RULE_TABLE], businessRules: [(({ reconcile, ...rule }) => rule)(RULE)] });
const undeclaredRuleSpec = () => org.spec({ minimumPluginVersion: '2.21.0', entities: [RULE_TABLE] });

// Managed creates (`createIdentity: "stable-v1"`): a declared view and chart created at ids derived from their keys, each
// settled through the workspace's binding store.
const MANAGED_TABLE = {
  schemaName: 'contoso_item', displayName: 'Item', pluralName: 'Items', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
  columns: [{ schemaName: 'contoso_kind', displayName: 'Kind', type: 'Choice', options: ['A', 'B'] }],
};
const managedSpec = () => org.spec({
  minimumPluginVersion: '2.21.0', createIdentity: 'stable-v1', entities: [MANAGED_TABLE],
  views: [{ entity: 'contoso_item', name: 'Items', reconcile: 'declared', activeOnly: false, columns: ['contoso_name', 'contoso_kind'] }],
  charts: [{ entity: 'contoso_item', name: 'By Kind', chartType: 'Pie', groupBy: 'contoso_kind', reconcile: 'declared' }],
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_item', title: 'Items' }] }] }] },
});
// Protected configuration (`configurationIdentity: "stable-v1"`): an environment variable whose value comes from the
// per-environment settings file, never from the spec.
const protectedSpec = () => org.spec({
  minimumPluginVersion: '2.25.0', configurationIdentity: 'stable-v1',
  environmentVariables: [{ schemaName: 'contoso_ApiBase', type: 'string', name: 'API base', defaultValue: 'https://default.contoso.example' }],
});
const SETTINGS = { 'deployment-settings.json': `${JSON.stringify({ EnvironmentVariables: [{ SchemaName: 'contoso_ApiBase', Value: 'https://value.contoso.example' }], ConnectionReferences: [] }, null, 2)}\n` };
const PROTECTED = [...APPLY, '--deployment-settings', 'deployment-settings.json'];
const CONFIGURATION = { org: { configuration: true } };
// The same org answering `Prefer: return=representation` as the service does (fake-lifecycle-org.js `serviceRepresentation`):
// only the scenarios recorded after that was modelled opt in, so no earlier recording moves.
const REPRESENTED = { org: { configuration: true, serviceRepresentation: true } };
// The service refusing a value before it started (a Key Vault reference it cannot read, as configuration-protected.test.js has it).
const VALUE_REFUSAL = { statusCode: 400, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80072040', message: 'the value was refused' } }) };

// Configuration created through the build's create bridge (no `configurationIdentity`): flat single-row creates at stable ids.
const configSpec = () => org.spec({
  minimumPluginVersion: '2.21.0',
  environmentVariables: [{ schemaName: 'contoso_ApiBase', type: 'string', name: 'API base', defaultValue: 'https://default.contoso.example' }],
  connectionReferences: [{ logicalName: 'contoso_sp', connectorId: '/providers/Microsoft.PowerApps/apis/shared_sharepointonline', name: 'SharePoint' }],
});
// The first answer to the environment variable's create, one scenario each: an expired token, service protection with its
// Retry-After, a server error and an unavailable service. Each is the service's answer to a create it did not carry out.
const CONFIGURATION_ANSWERS = {
  401: org.odataError(401, '0x80040220', 'the token has expired'),
  429: org.odataError(429, '0x80072322', 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.', { 'retry-after': '1' }),
  500: org.odataError(500, '0x80040216', 'An unexpected error occurred.'),
  503: org.odataError(503, '0x80040216', 'Service unavailable'),
};
function configurationAnswered() {
  return Object.fromEntries(Object.entries(CONFIGURATION_ANSWERS).map(([status, answer]) => [`configuration-create-${status}`, {
    summary: `a cold apply creating an environment variable and a connection reference, the variable's create answered ${status} the first time`,
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(configSpec()),
    answer: org.answerWith({ ...CONFIGURATION, inject: [{ op: /^POST \/environmentvariabledefinitions/, answer }] }),
    // Sent once, whatever the answer: the create is not retried.
    facts: [{ kind: 'end', status: 1 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/environmentvariabledefinitions`, count: 1 }],
  }]));
}

// A representative app, kept to one table so its recording stays small: columns, a view, a main form, a dashboard, the sitemap and the app module.
const appSpec = () => org.spec({
  entities: [
    { schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
      columns: [{ schemaName: 'contoso_status', displayName: 'Status', type: 'Choice', options: ['Open', 'Closed'] }, { schemaName: 'contoso_due', displayName: 'Due', type: 'DateTime' }] },
  ],
  views: [
    { entity: 'contoso_project', name: 'Open Projects', columns: ['contoso_name', 'contoso_status', 'contoso_due'] },
  ],
  forms: [
    { entity: 'contoso_project', name: 'Project', layout: 'explicit', tabs: [{ label: 'General', sections: [{ label: 'Details', fields: ['contoso_name', 'contoso_status', 'contoso_due'] }] }] },
  ],
  dashboards: [{ name: 'Status board', tiles: [{ type: 'iframe', url: 'https://contoso.example/status', name: 'Status' }] }],
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Plan', subAreas: [{ dashboard: 'Status board', title: 'Overview' }, { entity: 'contoso_project' }] }] }] },
});
const PUBLISH = [...APPLY, '--publish'];
// The app's final publish (the fifth PublishXml of a cold apply of appSpec: the created dashboard's own — its published captions
// read blank in the doubles' modelled window — web resource, table, app, then table and app together).
const FINAL_PUBLISH = { op: /^POST \/PublishXml$/, call: 5 };
// One table and one declared view: the smallest app a failure on a write of the maker's can be shown on.
const viewSpec = () => org.spec({ views: [{ entity: 'contoso_project', name: 'Open Projects', columns: ['contoso_name'] }] });
const VIEW_CREATE = `POST ${org.ENVIRONMENT}/api/data/v9.0/savedqueries?$select=savedqueryid`;
// The view's existence read (by table and name), answered 503 on each of the HTTP client's six tries: the views phase halts
// transiently, and the build's whole-build retry (build-model-app.js) runs every phase again in the same process.
const VIEW_LOOKUP = /^GET \/savedqueries\?.*\bname(%20| )eq(%20| )/;
const VIEW_LOOKUP_UNAVAILABLE = [1, 2, 3, 4, 5, 6].map((attempt) => ({ op: VIEW_LOOKUP, attempt, answer: org.odataError(503, '0x80040216', 'Service unavailable') }));
// The service's refusal of a create the caller holds no privilege for (the ids are placeholders).
const PRIVILEGE_REFUSAL = org.odataError(403, '0x80040220', "Principal user (Id=11111111-0000-4000-8000-000000000001, type=8, roleCount=1, privilegeCount=0, accessMode=0), is missing prvCreateQuery privilege (Id=22222222-0000-4000-8000-000000000002) on OTC=1039 for entity 'savedquery'.");
// A rebuild of an app that exists: run without --non-interactive, as a maker runs it (a non-interactive run refuses to update an
// existing app unless --allow-destructive authorizes it).
const REBUILD = ['--env', org.ENVIRONMENT, '--spec', '@app-spec.json', '--apply', '--publish'];
// An environment whose plain reads show a view (a layered component) before its first publish: the other branch of the hidden draft.
const VISIBLE = { org: { newRowsVisible: true } };
// The older model of the plain read by id of a view or chart never published: it answers the saved row (helpers/fake-lifecycle-org.js
// `neverPublishedReads`), which the read-back of a declared one's create, and the SDK's read of a view whose create lost its answer,
// rest on. Where that read answers 404 instead, such a build stops, and the next one finds the view (ordinary-view-proof.test.js).
const READ_BACK = { org: { neverPublishedReads: 'saved' } };
// The service's refusal of a write conditional on a row version the row no longer has (If-Match), as a prior build's cut and as the
// recorded run's answer. See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/perform-conditional-operations-using-web-api
const VERSION_REFUSAL = { statusCode: 412, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80060882', message: 'The version of the existing record doesn\'t match the RowVersion property provided.' } }) };
const VERSION_REFUSAL_ANSWER = org.odataError(412, '0x80060882', 'The version of the existing record doesn\'t match the RowVersion property provided.');
const RERUN = ['--env', org.ENVIRONMENT, '--spec', '@app-spec.json', '--apply'];
// The maker's discard of the managed view's local copy (the build's advice for a create no answer acknowledged): the SDK's local
// artifact and its metadata, removed on disk; nothing on the service and nothing in the binding store changes.
const MANAGED_VIEW_ID = '4de629f9-5b22-58a6-9cd4-0c0285f31fc4';
function discardLocalView({ app }) {
  for (const rel of [['views', `${MANAGED_VIEW_ID}.json`], ['.metadata', 'views', `${MANAGED_VIEW_ID}.meta.json`]]) fs.rmSync(path.join(app, '.maker-workspace', ...rel), { force: true });
}
const bpfSpec = () => org.spec({ minimumPluginVersion: '2.21.0', entities: [RULE_TABLE], businessProcessFlows: [{ name: 'Project flow', entity: 'contoso_project', status: 'Active', reconcile: 'declared', stages: [{ key: 'triage', name: 'Triage', steps: [{ key: 'notes', name: 'Notes', field: 'contoso_notes' }] }] }] });
const customApiSpec = () => org.spec({ minimumPluginVersion: '2.25.0', configurationIdentity: 'stable-v1', customApis: [{ uniqueName: 'contoso_Calc', isFunction: true, requestParameters: [{ uniqueName: 'A', type: 'integer' }], responseProperties: [{ uniqueName: 'R', type: 'string' }] }] });
// The Custom API set's create: the root with its children in one request (deep insert), the children's ids read back.
const CUSTOM_API_CREATE = `POST ${org.ENVIRONMENT}/api/data/v9.0/customapis?$select=customapiid&$expand=CustomAPIRequestParameters(%24select%3Dcustomapirequestparameterid)%2CCustomAPIResponseProperties(%24select%3Dcustomapiresponsepropertyid)`;
// The same Custom API with a second request parameter, or with a new description: a bound item's edit.
const customApiWidened = () => org.spec({ minimumPluginVersion: '2.25.0', configurationIdentity: 'stable-v1', customApis: [{ uniqueName: 'contoso_Calc', isFunction: true, requestParameters: [{ uniqueName: 'A', type: 'integer' }, { uniqueName: 'B', type: 'integer' }], responseProperties: [{ uniqueName: 'R', type: 'string' }] }] });
const customApiDescribed = () => org.spec({ minimumPluginVersion: '2.25.0', configurationIdentity: 'stable-v1', customApis: [{ uniqueName: 'contoso_Calc', isFunction: true, description: 'Calculates R from A', requestParameters: [{ uniqueName: 'A', type: 'integer' }], responseProperties: [{ uniqueName: 'R', type: 'string' }] }] });
// The same Custom API with a second response property, or with its request parameter newly described (a child's label only).
const customApiAnswered = () => org.spec({ minimumPluginVersion: '2.25.0', configurationIdentity: 'stable-v1', customApis: [{ uniqueName: 'contoso_Calc', isFunction: true, requestParameters: [{ uniqueName: 'A', type: 'integer' }], responseProperties: [{ uniqueName: 'R', type: 'string' }, { uniqueName: 'S', type: 'string' }] }] });
// The bound Custom API with its description changed AND a second request parameter: the root's edit and the new child in one build.
const customApiEditedWidened = () => org.spec({ minimumPluginVersion: '2.25.0', configurationIdentity: 'stable-v1', customApis: [{ uniqueName: 'contoso_Calc', isFunction: true, description: 'Calculates R from A and B', requestParameters: [{ uniqueName: 'A', type: 'integer' }, { uniqueName: 'B', type: 'integer' }], responseProperties: [{ uniqueName: 'R', type: 'string' }] }] });
const customApiChildDescribed = () => org.spec({ minimumPluginVersion: '2.25.0', configurationIdentity: 'stable-v1', customApis: [{ uniqueName: 'contoso_Calc', isFunction: true, requestParameters: [{ uniqueName: 'A', type: 'integer', description: 'The first operand' }], responseProperties: [{ uniqueName: 'R', type: 'string' }] }] });
const declaredDashboardSpec = () => org.spec({ minimumPluginVersion: '2.21.0', createIdentity: 'stable-v1', dashboards: [{ name: 'Status board', reconcile: 'declared', tiles: [{ key: 'status', type: 'iframe', url: 'https://contoso.example/status', name: 'Status' }] }] });
// A declared main form on the app's table, built and published through its table's managed scope.
// A declared main form over a table with a second column, and the same form with that column added to its section: a layout
// edit of the form the first published apply created. (A renamed section is not used: today's build reports it reconciled and
// writes nothing, while verify finds the old label deployed — a defect candidate, not recorded; see build-brec2's report.)
const NOTE_TABLE = { schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [{ schemaName: 'contoso_note', displayName: 'Note', type: 'Text' }] };
const noteFormSpec = (fields) => org.spec({ minimumPluginVersion: '2.21.0', createIdentity: 'stable-v1', entities: [NOTE_TABLE], forms: [{ entity: 'contoso_project', name: 'Project', layout: 'explicit', reconcile: 'declared', tabs: [{ label: 'General', sections: [{ label: 'Details', fields }] }] }] });
const declaredFormSpec = () => org.spec({ minimumPluginVersion: '2.21.0', createIdentity: 'stable-v1', forms: [{ entity: 'contoso_project', name: 'Project', layout: 'explicit', reconcile: 'declared', tabs: [{ label: 'General', sections: [{ label: 'Details', fields: ['contoso_name'] }] }] }] });
// The systemforms create (a dashboard's, or a declared main form's).
const DASHBOARD_CREATE = `POST ${org.ENVIRONMENT}/api/data/v9.0/systemforms?$select=formid`;
const versionedSpec = (version, defaultValue) => ({ ...org.spec({ minimumPluginVersion: '2.21.0', environmentVariables: [{ schemaName: 'contoso_ApiBase', type: 'string', name: 'API base', defaultValue }] }), solution: { uniqueName: 'ContosoOracleBuild', displayName: 'Contoso Oracle Build', publisherPrefix: 'contoso', version } });
// A duplicate-detection rule on the app's table, matching its primary column exactly; created through the build's create bridge
// (no `configurationIdentity`) at a stable id derived from its key, then published (the default status). The table turns duplicate
// detection on, which the build does only when the spec says so.
const duplicateRuleSpec = () => org.spec({
  minimumPluginVersion: '2.21.0',
  entities: [{ ...org.spec().entities[0], duplicateDetectionEnabled: true }],
  duplicateDetectionRules: [{ key: 'name', name: 'Projects with the same name', entity: 'contoso_project', conditions: [{ key: 'n', column: 'contoso_name', match: 'exact' }] }],
});
// A modern command row a maker made on the app's one table (the table the prior build made) before commandStates hides it.
const COMMAND_ROW = 'c0a70000-0000-4000-8000-000000000001';
const COMMAND_ROWS = { commandRows: [{ id: COMMAND_ROW, table: 'contoso_project' }] };
// The two approvals the build printed for that change (the row's, over its version and the declared flags; the table publication's).
const COMMAND_STATE_APPROVALS = [
  '--authorize', `overwrite:command-state:contoso_project/MainTab/${COMMAND_ROW}/0a49282c1f6e935929921c3dba51520c4bc4e215b8e437b82d0ceecd9399e298`,
  '--authorize', 'publish:command-state-table:contoso_project/1c521d2182c0217274caa48d6c411b08d4715e0f6f40eb0846043fdce850001c',
];
// The same row as the apply left it: already hidden, at the version after that write.
const COMMAND_ROWS_HIDDEN = { commandRows: [{ id: COMMAND_ROW, table: 'contoso_project', hidden: true, '@odata.etag': 'W/"1002"' }] };
// Another maker edits the row between the build's fresh read of it and its conditional write: the row's version moves on.
const COMMAND_ROW_EDITED = { ...COMMAND_ROWS, after: (req, env) => { if (req.method === 'GET' && req.path.startsWith(`/appactions(${COMMAND_ROW})`) && req.call === 3) env.commandRows[0]['@odata.etag'] = 'W/"1009"'; } };
const commandStateSpec = () => org.spec({ minimumPluginVersion: '2.24.0', commandStates: [{ entity: 'contoso_project', location: 'MainTab', scope: 'table', rowId: COMMAND_ROW, hidden: true }] });
// A declared script web resource, at two versions of its content.
const webResourceSpec = (content) => org.spec({ webResources: [{ name: 'contoso_project.js', type: 'js', content }] });
const declaredSpec = (content) => org.spec({ minimumPluginVersion: '2.21.0', webResources: [{ name: 'contoso_project.js', type: 'js', content, reconcile: 'declared' }] });
const SCRIPT_V1 = 'var Contoso = Contoso || {}; Contoso.version = 1;';
const SCRIPT_V2 = 'var Contoso = Contoso || {}; Contoso.version = 2;';
// The publication of the first ordinary web resource write refused (not carried out): the SDK reports the row written but its
// publication unconfirmed (WEB_RESOURCE_UNVERIFIED), the build keeps a durable receipt of the row's id
// (host/web-resource-records.js) and stops. A 400 is not transient, so the build's own re-run does not write it again in that run.
const PUBLISH_REFUSAL = { statusCode: 400, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040203', message: 'the publication was refused' } }) };
// Another maker saves the app's setting row between the build's last read of it (the saved-layer read of the one setting it
// rewrites) and its conditional rewrite: the row's version moves on, so the rewrite's If-Match is stale and the organisation
// itself refuses it 412 — the refusal follows from the stored version, not from an answer injected on the route.
const SETTING_EDITED = { ...THEMED, after: (req, env) => {
  if (req.method !== 'GET' || req.call !== 1 || !req.path.startsWith('/appsettings/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()') || !req.path.endsWith('eq f0e0aa00-0000-4000-8000-000000000001)')) return;
  for (const row of env.org.rowsOf('appsettings').values()) { row.version += 10; row.data.versionnumber = row.version; }
} };
// The dashboard the interrupted apply's create named (its stable create identity), read from its saved layer.
const INTERRUPTED_DASHBOARD = 'f0574737-90b1-5ab1-b02e-cfe5fcd2e663';
const DUPLICATE_RULES = { ...CONFIGURATION, duplicateRules: { tables: [{ logicalName: 'contoso_project', attributes: ['contoso_name'] }] } };
// The read-back of the rule whose create's answer was lost, at the rule's stable id, and two answers to its first read: Dataverse's
// not-found (a read that lags the create) and a refusal that tells nothing.
const LOST_RULE_READ = /^GET \/duplicaterules\(7df914f5-cd0c-522a-b0de-52eb6ed27b82\)\?\$select=duplicateruleid,name,[^&]*$/;
const odataError = (status, code, message) => ({ status, headers: { 'Content-Type': 'application/json; odata.metadata=minimal' }, body: JSON.stringify({ error: { code, message } }) });
const RULE_NOT_FOUND = odataError(404, '0x80040217', 'duplicaterule With Id = 7df914f5-cd0c-522a-b0de-52eb6ed27b82 Does Not Exist');
const RULE_READ_REFUSED = odataError(403, '0x80040220', 'Principal user is missing prvReadDuplicateRule privilege');
// Dataverse's answer to a create at an id a row already holds: 412 with the duplicate-record code.
const RULE_EXISTS = odataError(412, '0x80040237', 'A record with matching key values already exists.');
// A table's create and its own narrow read, as the build sends them (the read's first call is the one before the create).
const TABLE_CREATE = /^POST \/EntityDefinitions$/;
// The keyed read of a table whose create's answer was uncertain: the narrow read with the identities it proves (lost-table-read-back.js).
const TABLE_READ = /^GET \/EntityDefinitions\(LogicalName='contoso_project'\)\?\$select=LogicalName,EntitySetName,SchemaName,MetadataId$/;
const TABLE_NOT_FOUND = odataError(404, '0x80060888', 'Could not find an entity with name contoso_project');
const TABLE_READ_REFUSED = odataError(403, '0x80040220', 'Principal user is missing prvReadEntity privilege');
// Two tables and a one-to-many between them (a lookup on the second), and the one-table app with a column added: their creates.
const lookupSpec = () => org.spec({
  entities: [
    { schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] },
    { schemaName: 'contoso_task', displayName: 'Task', pluralName: 'Tasks', primaryAttribute: { schemaName: 'contoso_title', displayName: 'Title' }, columns: [] },
  ],
  relationships: [{ type: 'OneToMany', referenced: 'contoso_project', referencing: 'contoso_task', lookup: { schemaName: 'contoso_ProjectId', displayName: 'Project' } }],
});
const markerSpec = () => ({ ...viewSpec(), entities: [{ ...viewSpec().entities[0], columns: [{ schemaName: 'contoso_marker', displayName: 'Marker', type: 'Text' }] }] });
const RELATIONSHIP_CREATE = /^POST \/RelationshipDefinitions$/;
const COLUMN_CREATE = /^POST \/EntityDefinitions\([^)]*\)\/Attributes$/;
const PAGE_SOURCE = "import * as React from 'react';\nexport default function OverviewPage() { return <div>Overview</div>; }\n";
const PAGE_FILES = { 'OverviewPage.tsx': PAGE_SOURCE };
const PAGE_SOURCE_EDITED = "import * as React from 'react';\nexport default function OverviewPage() { return <div>Overview, edited</div>; }\n";
// The ids a rerun in a new process mints count on from here (the recorder's inputs.idsFrom), so a page build's new conversation turn,
// or an interrupted apply's new view, is not minted under the id the first process gave its own — two real processes never mint the same id.
const CHAINED_IDS = 0x1000;
// The maker's edit between two runs: the page's source file in the app folder, on disk only.
function editPageSource({ app }) {
  fs.writeFileSync(path.join(app, 'OverviewPage.tsx'), PAGE_SOURCE_EDITED);
}
const pageSpec = () => org.spec({ entities: [], pages: [{ key: 'overview', name: 'Overview Page', purpose: 'A page.', dataSources: [], source: { kind: 'tsx', codeFile: 'OverviewPage.tsx' } }], appShell: { areas: [{ label: 'Work', groups: [{ label: 'Plan', subAreas: [{ page: 'overview', title: 'Overview' }] }] }] } });

const scenarios = {
  'theme-cold-publish': {
    summary: 'a cold apply of a one-table app that declares an app theme, published: the theme version web resource, the app setting row, both added to the solution, and the app published once',
    argv: [...APPLY, '--publish'],
    cwd: '<run>/app',
    setup: org.setupSpec(org.spec({ app: { theme: THEME } })),
    answer: org.answerWith({ themeDefinitions: true }),
    facts: [{ kind: 'end', status: 0 }],
  },
  'theme-changed': {
    summary: 'a rebuild of a themed app whose header background changed: the new theme version web resource published, then the app\'s setting row rewritten, conditional on the version read',
    argv: [...RERUN, '--publish'],
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(org.spec({ app: { theme: THEME_CHANGED } }), { prior: { spec: org.spec({ app: { theme: THEME } }), argv: [...APPLY, '--publish'] }, envOptions: THEMED }),
    answer: org.answerWith(THEMED),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `PATCH ${org.ENVIRONMENT}/api/data/v9.0/appsettings(f0e00000-0000-4000-8000-0000000008e2)`, count: 1, bodyIncludes: ['"value"'] }, { kind: 'sends', op: `DELETE ${org.ENVIRONMENT}/api/data/v9.0/appsettings(f0e00000-0000-4000-8000-0000000008e2)`, count: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/appsettings`, count: 0 }],
  },
  'theme-change-refused': {
    summary: 'the same rebuild, the app\'s setting row saved by another maker after the build read it: the conditional rewrite carries the version it read, is refused 412 by the organisation, sent once, the app\'s publication not handed over, and the build ends failed',
    argv: [...RERUN, '--publish'],
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(org.spec({ app: { theme: THEME_CHANGED } }), { prior: { spec: org.spec({ app: { theme: THEME } }), argv: [...APPLY, '--publish'] }, envOptions: THEMED }),
    answer: org.answerWith(SETTING_EDITED),
    facts: [{ kind: 'end', status: 1 }, { kind: 'sends', op: `PATCH ${org.ENVIRONMENT}/api/data/v9.0/appsettings(f0e00000-0000-4000-8000-0000000008e2)`, count: 1 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/AddAppComponents`, count: 0 }],
  },
  'theme-removed': {
    summary: 'a rebuild of a themed app whose spec sets the theme to null: only the app\'s setting row is deleted, so the app follows the environment\'s theme again',
    argv: [...RERUN, '--publish'],
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(org.spec({ app: { theme: null } }), { prior: { spec: org.spec({ app: { theme: THEME } }), argv: [...APPLY, '--publish'] }, envOptions: THEMED }),
    answer: org.answerWith(THEMED),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `DELETE ${org.ENVIRONMENT}/api/data/v9.0/appsettings(f0e00000-0000-4000-8000-0000000008e2)`, count: 1 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/webresourceset`, count: 0 }, { kind: 'sends', op: `PATCH ${org.ENVIRONMENT}/api/data/v9.0/appsettings(f0e00000-0000-4000-8000-0000000008e2)`, count: 0 }],
  },
  'workflow-rule-new': {
    summary: 'a cold apply of an app that declares a business rule: the rule created Draft under its stable id, then activated by a write conditional on the Draft\'s version',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(ruleSpec()),
    answer: org.answerWith({ workflows: true }),
    facts: [{ kind: 'end', status: 0 }],
  },
  'workflow-rule-resumed': {
    summary: 'a rebuild after a build lost the answer to a business rule\'s activation (not carried out): the rebuild reads the rule back, finds the activation unproved and does not send it again',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(ruleSpec(), { prior: { cut: { op: ACTIVATION, unapplied: true }, fails: true, argv: APPLY }, envOptions: { workflows: true } }),
    answer: org.answerWith({ workflows: true }),
    facts: [{ kind: 'end', status: 1 }],
  },
  'workflow-rule-activation-refused': {
    summary: 'a business rule created Draft, then a maker saves it between the build\'s read and its activation: the conditional write is answered 412',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(ruleSpec()),
    answer: org.answerWith({ workflows: true, prepare: ({ wire }) => wire.advance((e) => e.method === 'PATCH' && /^workflows\(/i.test(e.path)) }),
    facts: [{ kind: 'end', status: 1 }],
  },
  'managed-create-retry': {
    summary: 'a cold apply of a managed view and chart whose view create loses its answer (not carried out): the create is not sent again (it may have run), so the build stops with the attempt pending and its derived id kept',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(managedSpec()),
    answer: org.answerWith({ ...READ_BACK, inject: [{ op: /^POST \/savedqueries\?/, answer: org.lost(false) }] }),
    facts: [{ kind: 'end', status: 1 }],
  },
  'managed-value-retry': {
    summary: 'a rebuild after the service refused a protected environment variable\'s value (400) and created its definition: the rebuild sends only the value, once, under a new claim of the pending attempt',
    argv: PROTECTED,
    cwd: '<run>/app',
    reach: {
      ...org.REACH_WITNESS,
      modules: [...org.REACH_WITNESS.modules, { file: 'scripts/host/managed-create-context.js', exports: [{ name: 'createManagedCreateContext', returns: ['run'], traceFactory: true }] }],
    },
    setup: org.setupSpec(protectedSpec(), { files: SETTINGS, prior: { cut: { op: /^POST \/environmentvariablevalues/, unapplied: true, answer: VALUE_REFUSAL }, fails: true, argv: PROTECTED }, envOptions: CONFIGURATION }),
    answer: org.answerWith(CONFIGURATION),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/environmentvariabledefinitions`, count: 0 }],
  },
  ...configurationAnswered(),
  'cold-representative': {
    summary: 'a cold apply of a one-table app with columns, a view, a main form, a dashboard and its sitemap, published',
    argv: PUBLISH,
    cwd: '<run>/app',
    setup: org.setupSpec(appSpec()),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }],
  },
  'full-reapply-unchanged': {
    summary: 'the same full apply and publish again (as a maker runs it, not --non-interactive), the spec unchanged, over the app folder and environment the cold apply left: what it reads and writes again',
    argv: REBUILD,
    cwd: '<run>/app',
    setup: org.setupSpec(appSpec(), { prior: { argv: PUBLISH } }),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }],
  },
  'changed-only-cold': {
    summary: 'a cold --changed-only apply of the representative app, published: with no snapshot yet it builds in full and records the baseline the next --changed-only run compares with',
    argv: [...PUBLISH, '--changed-only'],
    cwd: '<run>/app',
    setup: org.setupSpec(appSpec()),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }],
  },
  'changed-only-unchanged': {
    summary: 'a --changed-only apply again (as a maker runs it), the spec unchanged, in a new process over the app folder and environment the cold --changed-only apply (changed-only-cold) left: what it reads before deciding there is nothing to apply',
    argv: [...REBUILD, '--changed-only'],
    cwd: '<run>/app',
    setup: org.setupSpec(appSpec(), { chain: { scenario: 'changed-only-cold' } }),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }],
  },
  'publish-throttled': {
    summary: 'a cold apply of the representative app whose final publish is answered 429 with Retry-After: what the build waits and sends again',
    argv: PUBLISH,
    cwd: '<run>/app',
    setup: org.setupSpec(appSpec()),
    answer: org.answerWith({ inject: [{ ...FINAL_PUBLISH, answer: CONFIGURATION_ANSWERS[429] }] }),
    facts: [{ kind: 'end', status: 0 }, { kind: 'retried', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/PublishXml` }],
  },
  'refused-write': {
    summary: 'a cold apply whose view create is refused 403 (a missing privilege): what the maker is told and how the build ends',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(viewSpec()),
    answer: org.answerWith({ inject: [{ op: /^POST \/savedqueries\?/, answer: PRIVILEGE_REFUSAL }] }),
    facts: [{ kind: 'end', status: 1 }, { kind: 'sends', op: VIEW_CREATE, count: 1 }],
  },
  'view-create-lost-adopted': {
    summary: 'a cold apply whose view create is carried out but loses its answer: the build reads the view back and adopts it, and nothing is written again',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(viewSpec()),
    answer: org.answerWith({ ...READ_BACK, inject: [{ op: /^POST \/savedqueries\?/, answer: org.lost(true) }] }),
    facts: [{ kind: 'end', status: 0 }],
  },
  interrupted: {
    summary: 'the maker interrupts a cold apply while its view create is in flight (SIGINT as a terminal delivers it)',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(viewSpec()),
    answer: org.answerWith({}),
    cancel: { op: VIEW_CREATE, call: 1, attempt: 1 },
    facts: [{ kind: 'end', cancelled: 'SIGINT' }],
  },
  'interrupted-rerun-unsent': {
    summary: 'the apply run again, in a new process, over what the interrupted apply (interrupted) left: its view create never reached the service; the lock the interrupted build held is left as it was',
    argv: APPLY,
    // A new process mints new ids, as a real one does: the interrupted apply left its minted view id in the workspace, and the SDK refuses
    // a create whose minted id the workspace already holds (the counter repeating it is no randomUUID a real process has).
    idsFrom: CHAINED_IDS,
    cwd: '<run>/app',
    setup: org.setupSpec(viewSpec(), { chain: { scenario: 'interrupted', commit: false } }),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: VIEW_CREATE, count: 1 }],
  },
  'interrupted-rerun-applied': {
    summary: 'the same rerun, the service having carried out the view create whose answer the interrupt cut off, in an environment whose plain reads do not show a view never published (a scripted branch: whether a new SavedQuery is visible before a publish is not established here): the rerun finds the view in the saved layer, sends the first create again at its id and adopts the row there',
    argv: APPLY,
    idsFrom: CHAINED_IDS,
    cwd: '<run>/app',
    setup: org.setupSpec(viewSpec(), { chain: { scenario: 'interrupted', commit: true } }),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }],
  },
  'interrupted-visible': {
    summary: 'the interrupted apply (interrupted) in an environment whose plain reads show a view before its first publish (a scripted branch, as interrupted-rerun-applied\'s is the other)',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(viewSpec()),
    answer: org.answerWith(VISIBLE),
    cancel: { op: VIEW_CREATE, call: 1, attempt: 1 },
    facts: [{ kind: 'end', cancelled: 'SIGINT' }],
  },
  'interrupted-visible-rerun-applied': {
    summary: 'the rerun over what interrupted-visible left, the service having carried out the view create the interrupt cut off: the view read back by name before any create',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(viewSpec(), { chain: { scenario: 'interrupted-visible', commit: true, options: VISIBLE } }),
    answer: org.answerWith(VISIBLE),
    facts: [{ kind: 'end', status: 0 }],
  },
  'configuration-reads-retried': {
    summary: 'a cold apply creating an environment variable and a connection reference, the reads before their creates answered 401, then 429 with Retry-After, then 503 and 500: what the client retries before the creates',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(configSpec()),
    answer: org.answerWith({ ...CONFIGURATION, inject: [
      { op: /^GET \/environmentvariabledefinitions\?/, answer: CONFIGURATION_ANSWERS[401] },
      { op: /^GET \/connectionreferences\?/, answer: CONFIGURATION_ANSWERS[429] },
      { op: /^GET \/connectionreferences\?/, attempt: 2, answer: CONFIGURATION_ANSWERS[503] },
      { op: /^GET \/connectionreferences\?/, attempt: 3, answer: CONFIGURATION_ANSWERS[500] },
    ] }),
    // The op as the product route sends it: Node is handed the WHATWG-parsed href, which percent-encodes the `$filter` value's
    // apostrophes (the recording now spells the target as Node is handed it; the 'contoso_sp' value read is the same).
    facts: [{ kind: 'end', status: 0 }, { kind: 'retried', op: `GET ${org.ENVIRONMENT}/api/data/v9.0/connectionreferences?$select=connectionreferenceid%2Cconnectionreferencelogicalname&$filter=connectionreferencelogicalname%20eq%20%27contoso_sp%27&$top=2` }],
  },
  'workflow-rule-unsent-resumed': {
    summary: 'a rebuild after a build whose conditional activation of a business rule was answered 412 with the rule unchanged (the write refused, never applied): the rebuild sends the stored activation against the same version',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(ruleSpec(), { prior: { cut: { op: ACTIVATION, unapplied: true, answer: VERSION_REFUSAL }, fails: true, argv: APPLY }, envOptions: { workflows: true } }),
    answer: org.answerWith({ workflows: true }),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `PATCH ${org.ENVIRONMENT}/api/data/v9.2/workflows(93353558-8c29-5b40-8d93-4ef9ed410c68)`, count: 1 }],
  },
  'workflow-rule-unsent-refused-again': {
    summary: 'the same rebuild, its resumed activation answered 412 again with the rule unchanged: the activation stays stored, unsent, and the build ends pending',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(ruleSpec(), { prior: { cut: { op: ACTIVATION, unapplied: true, answer: VERSION_REFUSAL }, fails: true, argv: APPLY }, envOptions: { workflows: true } }),
    answer: org.answerWith({ workflows: true, inject: [{ op: ACTIVATION, answer: VERSION_REFUSAL_ANSWER }] }),
    facts: [{ kind: 'end', status: 1 }, { kind: 'sends', op: `PATCH ${org.ENVIRONMENT}/api/data/v9.2/workflows(93353558-8c29-5b40-8d93-4ef9ed410c68)`, count: 1 }],
  },
  'bpf-new': {
    summary: 'a cold apply of an app that declares an Active business process flow: the flow created Draft under its stable id, then activated',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(bpfSpec()),
    answer: org.answerWith({ workflows: true }),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/workflows`, count: 1 }],
  },
  'custom-api-new': {
    summary: 'a cold apply of a protected Custom API with a request parameter and a response property: read absent by its stable id, created as one set with its children, and added to the solution',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(customApiSpec()),
    answer: org.answerWith({ ...CONFIGURATION }),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: CUSTOM_API_CREATE, count: 1 }],
  },
  'custom-api-lost-rerun': {
    summary: 'a rebuild after a build whose Custom API create lost its answer and was not carried out: the rebuild reads the set absent by its stable ids and stops before any write, asking the maker to complete or retire the pending create',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(customApiSpec(), { prior: { cut: { op: /^POST \/customapis\?/, unapplied: true }, fails: true, argv: APPLY }, envOptions: CONFIGURATION }),
    answer: org.answerWith({ ...CONFIGURATION }),
    facts: [{ kind: 'end', status: 1 }, { kind: 'sends', op: CUSTOM_API_CREATE, count: 0 }],
  },
  'custom-api-lost-applied-rerun': {
    summary: 'a rebuild after a build whose Custom API create was carried out but lost its answer (the set present, not yet in the solution): the rebuild reads it and stops before any write with the same request to complete or retire it',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(customApiSpec(), { prior: { cut: { op: /^POST \/customapis\?/ }, fails: true, argv: APPLY }, envOptions: CONFIGURATION }),
    answer: org.answerWith({ ...CONFIGURATION }),
    facts: [{ kind: 'end', status: 1 }, { kind: 'sends', op: CUSTOM_API_CREATE, count: 0 }],
  },
  'custom-api-lost': {
    summary: 'a cold apply of a protected Custom API with a request parameter and a response property, created as one set whose answer is lost (not carried out): the set is sent once and not again, and the build stops',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(customApiSpec()),
    answer: org.answerWith({ ...CONFIGURATION, inject: [{ op: /^POST \/customapis\?/, answer: org.lost(false) }] }),
    facts: [{ kind: 'end', status: 1 }, { kind: 'sends', op: CUSTOM_API_CREATE, count: 1 }],
  },
  'custom-api-throttled': {
    summary: 'a cold apply of the same Custom API, the create of the set answered 429 with Retry-After: the set is sent once and not again, and the build stops',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(customApiSpec()),
    answer: org.answerWith({ ...CONFIGURATION, inject: [{ op: /^POST \/customapis\?/, answer: CONFIGURATION_ANSWERS[429] }] }),
    facts: [{ kind: 'end', status: 1 }, { kind: 'sends', op: CUSTOM_API_CREATE, count: 1 }],
  },
  'managed-create-interrupted': {
    summary: 'the maker interrupts a cold apply of a managed view and chart while the view create is in flight (SIGINT as a terminal delivers it)',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(managedSpec()),
    answer: org.answerWith({}),
    cancel: { op: VIEW_CREATE, call: 1, attempt: 1 },
    facts: [{ kind: 'end', cancelled: 'SIGINT' }],
  },
  'managed-create-killed-rerun': {
    summary: 'a rebuild, in a new process, over what the interrupted managed apply (managed-create-interrupted) left, its view create never received by the service: the rebuild refuses the pending local create and writes nothing',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(managedSpec(), { chain: { scenario: 'managed-create-interrupted', commit: false } }),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 1 }, { kind: 'sends', op: VIEW_CREATE, count: 0 }],
  },
  'managed-create-resumed': {
    summary: 'the same rebuild after the maker discarded the view\'s local copy, as the refusal advises: the rebuild reads the view absent in both layers by its stable id and sends the same create again',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(managedSpec(), { chain: { scenario: 'managed-create-interrupted', commit: false, after: discardLocalView } }),
    answer: org.answerWith(READ_BACK),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: VIEW_CREATE, count: 1 }],
  },
  'dashboard-declared-published': {
    summary: 'a cold published apply of the declared dashboard: created under its own hold and receipt; the publishes that follow are the web resource\'s, the table\'s (the scope publisher) and the app\'s, and before them the dashboard\'s own, its published captions read blank in the doubles\' modelled window',
    argv: PUBLISH,
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(declaredDashboardSpec()),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: DASHBOARD_CREATE, count: 1 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/PublishXml`, count: 5 }],
  },
  'dashboard-declared-interrupted': {
    summary: 'the maker interrupts a cold published apply of the declared dashboard while its create is in flight',
    argv: PUBLISH,
    cwd: '<run>/app',
    setup: org.setupSpec(declaredDashboardSpec()),
    answer: org.answerWith({}),
    cancel: { op: DASHBOARD_CREATE, call: 1, attempt: 1 },
    facts: [{ kind: 'end', cancelled: 'SIGINT' }],
  },
  'dashboard-declared-unacknowledged-rerun': {
    summary: 'a published rebuild, in a new process, over what the interrupted apply left, its dashboard create carried out by the service but never answered: the probe finds the same dashboard id in the saved layer (the create was committed), and the build stops on the workspace copy as the draft of a create it could not confirm (create-completion-required), naming the approval that adopts the dashboard — nothing of it is written or published',
    argv: PUBLISH,
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    level: 'command-line+probes',
    note: 'the probe is the oracle\'s own read of the organisation, which the build never makes, sent straight to the fake service before the entry\'s first call: the saved layer of the dashboard the interrupted create named, so a committed create is told from an unsent one',
    probes: [{ name: 'interrupted-dashboard-saved-layer', to: 'service', call: 'get', args: [`${org.ENVIRONMENT}/api/data/v9.0/systemforms(${INTERRUPTED_DASHBOARD})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid,name,type`] }],
    setup: org.setupSpec(declaredDashboardSpec(), { chain: { scenario: 'dashboard-declared-interrupted', commit: true } }),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 1 }, { kind: 'sends', op: DASHBOARD_CREATE, count: 0 }],
  },
  'dashboard-declared-acknowledged-interrupted': {
    summary: 'the maker interrupts a cold published apply of the declared dashboard just after the service answered its create: the receipt has durably noted the answer (acknowledge) and the SDK has not yet been handed it, so the workspace copy is still the unsynced create draft',
    argv: PUBLISH,
    cwd: '<run>/app',
    setup: org.setupSpec(declaredDashboardSpec()),
    answer: org.answerWith({}),
    cancel: { op: DASHBOARD_CREATE, call: 1, attempt: 1, after: 'acknowledge' },
    facts: [{ kind: 'end', cancelled: 'SIGINT' }, { kind: 'sends', op: DASHBOARD_CREATE, count: 1 }],
  },
  'dashboard-declared-acknowledged-rerun': {
    summary: 'a published rebuild, in a new process, over what dashboard-declared-acknowledged-interrupted left: the pending attempt holds the durable acknowledge of its create and the workspace copy is still the unsynced draft it recorded, so the build keeps that copy as it is, settles the dashboard in an isolated workspace (dashboard-recover-*), commits the same dashboard id with no new create and settles its publication (its published captions read blank in the doubles\' modelled window, so it publishes the dashboard once, as in dashboard-declared-published)',
    argv: PUBLISH,
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(declaredDashboardSpec(), { chain: { scenario: 'dashboard-declared-acknowledged-interrupted', commit: false } }),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: DASHBOARD_CREATE, count: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/PublishXml`, count: 5 }],
  },
  'form-declared-published': {
    summary: 'a cold published apply of a declared main form: created under its table\'s hold, released before any publish; the table then published by the scope publisher ("the saved changes on table"), not by the form\'s own publish callback',
    argv: PUBLISH,
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(declaredFormSpec()),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: DASHBOARD_CREATE, count: 1, bodyIncludes: ['"type":2'] }],
  },
  'form-declared-edited': {
    summary: 'a published rebuild of a declared main form a published apply created, a second field added to its section: the layout edit of the bound form, then its table published by the declared form\'s own publish callback',
    argv: [...RERUN, '--publish'],
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(noteFormSpec(['contoso_name', 'contoso_note']), { prior: { spec: noteFormSpec(['contoso_name']), argv: PUBLISH } }),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: DASHBOARD_CREATE, count: 0 }],
  },
  'dashboard-declared-new': {
    summary: 'a cold apply of a declared dashboard under stable create identity: the form created through the observer, its receipt kept before the answer is delivered',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(declaredDashboardSpec()),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/systemforms?$select=formid`, count: 1 }],
  },
  'managed-publish-throttled': {
    summary: 'a cold apply of a managed view and chart whose first table publish, sent under its permit, is answered 429 with Retry-After: the publish is not sent again and the build stops with the publication unconfirmed',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(managedSpec()),
    answer: org.answerWith({ ...READ_BACK, inject: [{ op: /^POST \/PublishXml$/, answer: CONFIGURATION_ANSWERS[429] }] }),
    facts: [{ kind: 'end', status: 1 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/PublishXml`, count: 1 }],
  },
  'configuration-version-update': {
    summary: 'a rebuild (as a maker runs it) that raises the solution version and changes the environment variable\'s default value: the version set and the definition updated',
    argv: RERUN,
    cwd: '<run>/app',
    setup: org.setupSpec(versionedSpec('1.1.0.0', 'https://next.contoso.example'), { prior: { spec: versionedSpec('1.0.0.0', 'https://default.contoso.example'), argv: APPLY }, envOptions: CONFIGURATION }),
    answer: org.answerWith(CONFIGURATION),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `PATCH ${org.ENVIRONMENT}/api/data/v9.0/solutions(f0e00000-0000-4000-8000-000000000acb)`, count: 1, bodyIncludes: ['1.1.0.0'] },
      { kind: 'sends', op: `PATCH ${org.ENVIRONMENT}/api/data/v9.0/environmentvariabledefinitions(1788b0bc-284e-5c55-a385-3a5b94470e8d)?$select=environmentvariabledefinitionid`, count: 1, bodyIncludes: ['https://next.contoso.example'] }],
  },
  'configuration-adopt-membership': {
    summary: 'a cold apply of an environment variable that already exists outside the solution: the definition is adopted and added to the solution',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(configSpec()),
    answer: org.answerWith({ ...CONFIGURATION, prepare: (env) => env.org.seedRow('environmentvariabledefinitions', { environmentvariabledefinitionid: 'e0e00000-0000-4000-8000-000000000001', schemaname: 'contoso_ApiBase', displayname: 'API base', type: 100000000, defaultvalue: 'https://default.contoso.example', isrequired: false, secretstore: 0, description: null }) }),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/AddSolutionComponent`, count: 4, bodyIncludes: ['"ComponentId":"e0e00000-0000-4000-8000-000000000001","ComponentType":380'] }],
  },
  'duplicate-rule-new': {
    summary: 'a cold apply of one declared duplicate-detection rule with one condition: created at its stable id and published (the double completes the publication job at once: immediate completion, no Publishing read)',
    argv: APPLY,
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(duplicateRuleSpec()),
    answer: org.answerWith(DUPLICATE_RULES),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/duplicaterules`, count: 1, bodyIncludes: ['7df914f5-cd0c-522a-b0de-52eb6ed27b82'] }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/duplicateruleconditions`, count: 1, bodyIncludes: ['32d67dac-414a-5c46-8e71-6faba06f635f'] }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/duplicaterules(7df914f5-cd0c-522a-b0de-52eb6ed27b82)/Microsoft.Dynamics.CRM.PublishDuplicateRule`, count: 1 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/AddSolutionComponent`, count: 4, bodyIncludes: ['"ComponentType":4416'] }],
  },
  'duplicate-rule-rerun': {
    summary: 'a rebuild (as a maker runs it) of the same spec after the rule was created and published',
    argv: RERUN,
    cwd: '<run>/app',
    setup: org.setupSpec(duplicateRuleSpec(), { prior: { argv: APPLY }, envOptions: DUPLICATE_RULES }),
    answer: org.answerWith(DUPLICATE_RULES),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/duplicaterules`, count: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/duplicateruleconditions`, count: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/duplicaterules(7df914f5-cd0c-522a-b0de-52eb6ed27b82)/Microsoft.Dynamics.CRM.PublishDuplicateRule`, count: 0 }],
  },
  'command-state-approval-required': {
    summary: 'a rebuild with --publish that would hide an existing command row, without the approvals: it prints them and writes nothing',
    argv: REBUILD,
    cwd: '<run>/app',
    setup: org.setupSpec(commandStateSpec(), { prior: { spec: org.spec(), argv: PUBLISH }, envOptions: COMMAND_ROWS }),
    answer: org.answerWith(COMMAND_ROWS),
    facts: [{ kind: 'end', status: 1 }, { kind: 'sends', op: `PATCH ${org.ENVIRONMENT}/api/data/v9.0/appactions(c0a70000-0000-4000-8000-000000000001)`, count: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/PublishXml`, count: 0 }],
  },
  'command-state-new': {
    summary: 'a rebuild with --publish that hides an existing command row the maker approved',
    argv: [...REBUILD, ...COMMAND_STATE_APPROVALS],
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(commandStateSpec(), { prior: { spec: org.spec(), argv: PUBLISH }, envOptions: COMMAND_ROWS }),
    answer: org.answerWith(COMMAND_ROWS),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `PATCH ${org.ENVIRONMENT}/api/data/v9.0/appactions(c0a70000-0000-4000-8000-000000000001)`, count: 1, bodyIncludes: ['"hidden":true'] }],
  },
  'command-state-unchanged': {
    summary: 'a rebuild with --publish whose command row already holds the declared flags: only the table publication is approved, no row write',
    argv: [...REBUILD, ...COMMAND_STATE_APPROVALS.slice(2)],
    cwd: '<run>/app',
    setup: org.setupSpec(commandStateSpec(), { prior: { spec: org.spec(), argv: PUBLISH }, envOptions: COMMAND_ROWS_HIDDEN }),
    answer: org.answerWith(COMMAND_ROWS_HIDDEN),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `PATCH ${org.ENVIRONMENT}/api/data/v9.0/appactions(c0a70000-0000-4000-8000-000000000001)`, count: 0 }],
  },
  'command-state-conflict': {
    summary: 'an approved rebuild whose command row another maker edits between the fresh read and the conditional write: refused 412',
    argv: [...REBUILD, ...COMMAND_STATE_APPROVALS],
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(commandStateSpec(), { prior: { spec: org.spec(), argv: PUBLISH }, envOptions: COMMAND_ROWS }),
    answer: org.answerWith(COMMAND_ROW_EDITED),
    facts: [{ kind: 'end', status: 1 }, { kind: 'sends', op: `PATCH ${org.ENVIRONMENT}/api/data/v9.0/appactions(c0a70000-0000-4000-8000-000000000001)`, count: 1, bodyIncludes: ['"hidden":true'] }],
  },
  'web-resource-new': {
    summary: 'a cold apply of a spec that declares a script web resource',
    argv: APPLY,
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(webResourceSpec(SCRIPT_V1)),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/webresourceset`, count: 2, bodyIncludes: ['"name":"contoso_project.js"'] }],
  },
  'web-resource-rerun': {
    summary: 'a rebuild of the same spec after the script web resource was created: its content unchanged',
    argv: RERUN,
    cwd: '<run>/app',
    setup: org.setupSpec(webResourceSpec(SCRIPT_V1), { prior: { argv: APPLY } }),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/webresourceset`, count: 0 }, { kind: 'sends', op: `PATCH ${org.ENVIRONMENT}/api/data/v9.0/webresourceset(f0e00000-0000-4000-8000-0000000008d2)`, count: 0 }],
  },
  'web-resource-changed-unwritten': {
    summary: 'a rebuild after the ordinary (not reconciled) script web resource\'s content changed in the spec: the row is found by name and reused as it stands — the changed content is NOT written (an observed limitation of ordinary reuse; the update of a recorded id is not this recording)',
    argv: RERUN,
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(webResourceSpec(SCRIPT_V2), { prior: { spec: webResourceSpec(SCRIPT_V1), argv: APPLY } }),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/webresourceset`, count: 0 }, { kind: 'sends', op: `PATCH ${org.ENVIRONMENT}/api/data/v9.0/webresourceset(f0e00000-0000-4000-8000-0000000008d2)`, count: 0 }],
  },
  'web-resource-receipt-rewrite': {
    // By design an ordinary web resource whose content changed is never written on rebuild (web-resource-changed-unwritten) —
    // EXCEPT a row this build sent and could not confirm: its durable receipt names the id, and the rebuild writes the content
    // again by that id (sdk-build.js writeOwnedWebResource), publishes and reads back by that id, and clears the receipt.
    // OBSERVED LIMITATION, not behaviour a new route must keep: the PATCH carries no If-Match.
    summary: 'a rebuild after an apply whose first ordinary web resource write was sent but its publication refused (a durable receipt of the row kept), with the content changed in the spec: a PATCH of the RECORDED id, a PublishXml of that id, its published content read back by that id, and the receipt cleared',
    argv: RERUN,
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(webResourceSpec(SCRIPT_V2), { prior: { spec: webResourceSpec(SCRIPT_V1), argv: APPLY, cut: { op: /^POST \/PublishXml$/, body: /<webresource>/, unapplied: true, answer: PUBLISH_REFUSAL }, fails: true } }),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/webresourceset`, count: 1, bodyIncludes: ['"name":"contoso_oraclebuild_icon"'] }, { kind: 'sends', op: `PATCH ${org.ENVIRONMENT}/api/data/v9.0/webresourceset(f0e00000-0000-4000-8000-0000000008d2)`, count: 1 }],
  },
  'web-resource-declared-new': {
    summary: 'a cold apply of a spec that declares a script web resource whose content the spec reconciles',
    argv: APPLY,
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(declaredSpec(SCRIPT_V1)),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/webresourceset`, count: 2, bodyIncludes: ['"name":"contoso_project.js"'] }],
  },
  'web-resource-declared-rerun': {
    summary: 'a rebuild of the same reconciled web resource, its content unchanged',
    argv: RERUN,
    cwd: '<run>/app',
    setup: org.setupSpec(declaredSpec(SCRIPT_V1), { prior: { argv: APPLY } }),
    answer: org.answerWith({ webResourceDependents: true, webResourceSaved: {} }),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/webresourceset`, count: 0 }, { kind: 'sends', op: `PATCH ${org.ENVIRONMENT}/api/data/v9.0/webresourceset(f0e00000-0000-4000-8000-0000000008d2)`, count: 0 }],
  },
  'web-resource-declared-update': {
    // Expected success: with the adoption approved the content is written by a PATCH of the same id, published by that id and
    // read back by that id, in that order, and the build ends 0.
    // OBSERVED LIMITATION, not behaviour a new route must keep: the PATCH carries no If-Match (what a precondition would protect is
    // still being measured live). BY DESIGN, not recorded here: without the approval a changed declared web resource stops at
    // web-resource-adoption-not-authorized on every changed rebuild (no entry gives the build a managed-artifacts store, so the
    // row is never bound to its key) — a stop, so not a golden.
    summary: 'a rebuild, with its adoption approved, after the reconciled web resource\'s content changed in the spec: the content written by a PATCH of the row (sent WITHOUT If-Match: an observed limitation, D3), published and read back',
    argv: [...RERUN, '--authorize', 'adopt:webresource:contoso_project.js'],
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(declaredSpec(SCRIPT_V2), { prior: { spec: declaredSpec(SCRIPT_V1), argv: APPLY } }),
    answer: org.answerWith({ webResourceDependents: true, webResourceSaved: {} }),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/webresourceset`, count: 0 }, { kind: 'sends', op: `PATCH ${org.ENVIRONMENT}/api/data/v9.0/webresourceset(f0e00000-0000-4000-8000-0000000008d2)`, count: 1, bodyIncludes: ['dmFyIENvbnRvc28gPSBDb250b3NvIHx8IHt9OyBDb250b3NvLnZlcnNpb24gPSAyOw=='] }],
  },
  'web-resource-declared-pending': {
    // Expected stop: the row holds a saved change nobody published (its saved token is one past its published one), so the build
    // halts web-resource-saved-change-pending after reading both tokens — before the row's content is read, and with no PATCH or
    // publish — even with the adoption approved. Not a golden of a write; the witness of the stop on the wire.
    summary: 'a rebuild, with its adoption approved, after the reconciled web resource\'s content changed in the spec, while the row holds a saved change nobody published: the build stops before reading the row\'s content, and writes nothing to it',
    argv: [...RERUN, '--authorize', 'adopt:webresource:contoso_project.js'],
    cwd: '<run>/app',
    setup: org.setupSpec(declaredSpec(SCRIPT_V2), { prior: { spec: declaredSpec(SCRIPT_V1), argv: APPLY } }),
    answer: org.answerWith({ webResourceDependents: true, webResourceSaved: { pending: ['contoso_project.js'] } }),
    facts: [{ kind: 'end', status: 1 }, { kind: 'sends', op: `GET ${org.ENVIRONMENT}/api/data/v9.0/webresourceset(f0e00000-0000-4000-8000-0000000008d2)/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=webresourceid,name,webresourcetype`, count: 1 }, { kind: 'sends', op: `GET ${org.ENVIRONMENT}/api/data/v9.0/webresourceset(f0e00000-0000-4000-8000-0000000008d2)?$select=webresourceid,content`, count: 0 }, { kind: 'sends', op: `PATCH ${org.ENVIRONMENT}/api/data/v9.0/webresourceset(f0e00000-0000-4000-8000-0000000008d2)`, count: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/PublishXml`, count: 0 }],
  },
  'custom-api-child-added': {
    summary: 'a rebuild after a request parameter was added to the bound Custom API: the new child created alone by one flat POST bound to the API (no change set, no $batch), and joined to the solution. A bound root edit together with a new child in one build (the $batch change set) is NOT this recording',
    argv: RERUN,
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(customApiWidened(), { prior: { spec: customApiSpec(), argv: APPLY }, envOptions: CONFIGURATION }),
    answer: org.answerWith(CONFIGURATION),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/customapirequestparameters?$select=customapirequestparameterid`, count: 1, bodyIncludes: ['"uniquename":"B"'] }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/$batch`, count: 0 }],
  },
  'custom-api-described': {
    summary: 'a rebuild after the bound Custom API\'s description changed: the root alone updated',
    argv: RERUN,
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(customApiDescribed(), { prior: { spec: customApiSpec(), argv: APPLY }, envOptions: CONFIGURATION }),
    answer: org.answerWith(CONFIGURATION),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `PATCH ${org.ENVIRONMENT}/api/data/v9.0/customapis(d75c30a6-2e3f-511f-b7f3-1e94c67bae31)?$select=customapiid`, count: 1, bodyIncludes: ['Calculates R from A'] }],
  },
  'custom-api-response-added': {
    summary: 'a rebuild after a response property was added to the bound Custom API: the new child created alone, bound to the API, and joined to the solution',
    argv: RERUN,
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(customApiAnswered(), { prior: { spec: customApiSpec(), argv: APPLY }, envOptions: CONFIGURATION }),
    answer: org.answerWith(CONFIGURATION),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/customapiresponseproperties?$select=customapiresponsepropertyid`, count: 1, bodyIncludes: ['"uniquename":"S"'] }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/$batch`, count: 0 }],
  },
  'custom-api-child-described': {
    summary: 'a rebuild after the bound Custom API\'s request parameter gained a description: that child\'s label alone updated, conditional on its version',
    argv: RERUN,
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(customApiChildDescribed(), { prior: { spec: customApiSpec(), argv: APPLY }, envOptions: CONFIGURATION }),
    answer: org.answerWith(CONFIGURATION),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `PATCH ${org.ENVIRONMENT}/api/data/v9.0/customapirequestparameters(fb4b1236-802d-56f1-b9e5-06d1db073d9e)?$select=customapirequestparameterid`, count: 1, bodyIncludes: ['The first operand'] }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/$batch`, count: 0 }],
  },
  'custom-api-edited-widened': {
    summary: 'a rebuild of a bound Custom API whose description changed and which gained a request parameter, in one build: the SDK push of the protected edit sends one mixed $batch change set (the root PATCH under If-Match and the new child POST bound to the root), the service answering each part with its representation (Prefer: return=representation honoured, as the service writes it); then the new child read back and added to the solution',
    argv: RERUN,
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(customApiEditedWidened(), { prior: { spec: customApiSpec(), argv: APPLY }, envOptions: REPRESENTED }),
    answer: org.answerWith(REPRESENTED),
    facts: [
      { kind: 'end', status: 0 },
      { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/$batch`, count: 1, bodyIncludes: ['PATCH https://contoso.crm.dynamics.com/api/data/v9.0/customapis(', 'POST https://contoso.crm.dynamics.com/api/data/v9.0/customapirequestparameters?', 'If-Match: W/', 'CustomAPIId@odata.bind'] },
      { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/AddSolutionComponent`, count: 1, bodyIncludes: ['"ComponentType":10134'] },
    ],
  },
  'duplicate-rule-protected-new': {
    summary: 'a cold apply of the same duplicate rule under the protected configuration identity: the rule and its condition sent as one deep insert through the managed create, then published',
    argv: APPLY,
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec({ ...duplicateRuleSpec(), minimumPluginVersion: '2.25.0', configurationIdentity: 'stable-v1' }),
    answer: org.answerWith(DUPLICATE_RULES),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/duplicaterules`, count: 1, bodyIncludes: ['"DuplicateRule_DuplicateRuleConditions":[{"duplicateruleconditionid":"32d67dac-414a-5c46-8e71-6faba06f635f"'] }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/duplicateruleconditions`, count: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/duplicaterules(7df914f5-cd0c-522a-b0de-52eb6ed27b82)/Microsoft.Dynamics.CRM.PublishDuplicateRule`, count: 1 }],
  },
  'custom-api-flat-new': {
    summary: 'a cold apply of the Custom API on the default (non-protected) configuration path: the root, then each child, each one flat POST at its stable id',
    argv: APPLY,
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(org.spec({ minimumPluginVersion: '2.25.0', customApis: customApiSpec().customApis })),
    answer: org.answerWith(CONFIGURATION),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/customapis`, count: 1, bodyIncludes: ['"uniquename":"contoso_Calc"'] }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/customapirequestparameters`, count: 1, bodyIncludes: ['"CustomAPIId@odata.bind":"/customapis(d75c30a6-2e3f-511f-b7f3-1e94c67bae31)"'] }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/customapiresponseproperties`, count: 1 }],
  },
  // A create answered 2xx whose connection is cut after the headers is not a lost answer: the status was delivered, so the build
  // meets it as it always did — it neither reads the row back nor sends it again.
  'custom-api-parameter-cut': {
    summary: 'a cold apply of the Custom API on the default configuration path, its request parameter\'s create carried out and answered, the answer cut after its headers: the parameter is not read back nor sent again',
    argv: APPLY,
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(org.spec({ minimumPluginVersion: '2.25.0', customApis: customApiSpec().customApis })),
    answer: org.answerWith({ ...CONFIGURATION, inject: [{ op: /^POST \/customapirequestparameters$/, answer: org.cutAfterHeaders() }] }),
    facts: [{ kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/customapirequestparameters`, count: 1 }],
  },
  'duplicate-rule-lost': {
    summary: 'a cold apply whose rule create was carried out but its answer lost: the rule is read back at its id, found, and the build goes on',
    argv: APPLY,
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(duplicateRuleSpec()),
    answer: org.answerWith({ ...DUPLICATE_RULES, inject: [{ op: /^POST \/duplicaterules$/, answer: org.lost(true) }] }),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/duplicaterules`, count: 1 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/duplicateruleconditions`, count: 1 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/duplicaterules(7df914f5-cd0c-522a-b0de-52eb6ed27b82)/Microsoft.Dynamics.CRM.PublishDuplicateRule`, count: 1 }],
  },
  'duplicate-rule-lost-unapplied': {
    summary: 'a cold apply whose rule create was never carried out and its answer lost: the rule reads absent twice, is sent once more, and the build goes on',
    argv: APPLY,
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(duplicateRuleSpec()),
    answer: org.answerWith({ ...DUPLICATE_RULES, inject: [{ op: /^POST \/duplicaterules$/, answer: org.lost(false) }] }),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/duplicaterules`, count: 2 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/duplicateruleconditions`, count: 1 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/duplicaterules(7df914f5-cd0c-522a-b0de-52eb6ed27b82)/Microsoft.Dynamics.CRM.PublishDuplicateRule`, count: 1 }],
  },
  'duplicate-rule-lost-lagging': {
    summary: 'a cold apply whose rule create was carried out, its answer lost and the first read of it lagging: the second read finds it, and the create is not sent again',
    argv: APPLY,
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(duplicateRuleSpec()),
    answer: org.answerWith({ ...DUPLICATE_RULES, inject: [{ op: /^POST \/duplicaterules$/, answer: org.lost(true) }, { op: LOST_RULE_READ, answer: RULE_NOT_FOUND }] }),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/duplicaterules`, count: 1 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/duplicateruleconditions`, count: 1 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/duplicaterules(7df914f5-cd0c-522a-b0de-52eb6ed27b82)/Microsoft.Dynamics.CRM.PublishDuplicateRule`, count: 1 }],
  },
  'duplicate-rule-lost-resend-exists': {
    summary: 'a cold apply whose rule create was carried out, its answer lost and both reads of it lagging: the create sent once more is answered "already exists", the rule is read once more, found, and the build goes on',
    argv: APPLY,
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(duplicateRuleSpec()),
    answer: org.answerWith({ ...DUPLICATE_RULES, inject: [{ op: /^POST \/duplicaterules$/, answer: org.lost(true) }, { op: LOST_RULE_READ, answer: RULE_NOT_FOUND }, { op: LOST_RULE_READ, call: 2, answer: RULE_NOT_FOUND }, { op: /^POST \/duplicaterules$/, call: 2, answer: RULE_EXISTS }] }),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/duplicaterules`, count: 2 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/duplicateruleconditions`, count: 1 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/duplicaterules(7df914f5-cd0c-522a-b0de-52eb6ed27b82)/Microsoft.Dynamics.CRM.PublishDuplicateRule`, count: 1 }],
  },
  'duplicate-rule-lost-unreadable': {
    summary: 'a cold apply whose rule create was carried out, its answer lost and its read refused: nothing tells whether it landed, so the build stops with the unit pending',
    argv: APPLY,
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(duplicateRuleSpec()),
    answer: org.answerWith({ ...DUPLICATE_RULES, inject: [{ op: /^POST \/duplicaterules$/, answer: org.lost(true) }, { op: LOST_RULE_READ, answer: RULE_READ_REFUSED }] }),
    facts: [{ kind: 'end', status: 1 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/duplicaterules`, count: 1 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/duplicateruleconditions`, count: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/duplicaterules(7df914f5-cd0c-522a-b0de-52eb6ed27b82)/Microsoft.Dynamics.CRM.PublishDuplicateRule`, count: 0 }],
  },
  'duplicate-rule-lost-rerun': {
    summary: 'the apply run again, in a new process, over what an apply whose rule create was never carried out and its answer lost left (it read the rule absent and sent it again): nothing of the rule is sent again',
    argv: RERUN,
    cwd: '<run>/app',
    setup: org.setupSpec(duplicateRuleSpec(), { prior: { argv: APPLY, cut: { op: /^POST \/duplicaterules$/, unapplied: true } }, envOptions: DUPLICATE_RULES }),
    answer: org.answerWith(DUPLICATE_RULES),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/duplicaterules`, count: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/duplicateruleconditions`, count: 0 }],
  },
  'duplicate-rule-cut': {
    summary: 'a cold apply whose rule create was carried out and answered, the answer cut after its headers: the rule is not read back nor sent again',
    argv: APPLY,
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(duplicateRuleSpec()),
    answer: org.answerWith({ ...DUPLICATE_RULES, inject: [{ op: /^POST \/duplicaterules$/, answer: org.cutAfterHeaders() }] }),
    facts: [{ kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/duplicaterules`, count: 1 }],
  },
  'duplicate-rule-publish-cut': {
    summary: 'a cold apply whose rule publication was carried out and answered, the answer cut after its headers: the rule\'s state is not read and the publication is not sent again',
    argv: APPLY,
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(duplicateRuleSpec()),
    answer: org.answerWith({ ...DUPLICATE_RULES, inject: [{ op: /^POST \/duplicaterules\([^)]+\)\/Microsoft\.Dynamics\.CRM\.PublishDuplicateRule$/, answer: org.cutAfterHeaders() }] }),
    facts: [{ kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/duplicaterules(7df914f5-cd0c-522a-b0de-52eb6ed27b82)/Microsoft.Dynamics.CRM.PublishDuplicateRule`, count: 1 }],
  },
  // A table create whose answer was lost (the SDK calls its outcome unknown and not to be sent again): the table is read back by its key,
  // and adopted when its identities match. The read identifies matching metadata; it does not establish who created it or that the SDK resent
  // the create. Missing after three reads, or unreadable, the build stops and is not run again. A missing table is no proof the create did
  // not run: a table just made can read as missing for a moment.
  'table-create-lost': {
    summary: 'a cold apply whose table create was carried out but its answer lost: the table is read back, found, and the build goes on without running again',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(viewSpec()),
    answer: org.answerWith({ inject: [{ op: TABLE_CREATE, answer: org.lost(true) }] }),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/EntityDefinitions`, count: 1 }],
  },
  'table-create-lost-lagging': {
    summary: 'a cold apply whose table create was carried out, its answer lost and the first read of it lagging: the second read finds it, and the create is not sent again',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(viewSpec()),
    answer: org.answerWith({ inject: [{ op: TABLE_CREATE, answer: org.lost(true) }, { op: TABLE_READ, call: 1, answer: TABLE_NOT_FOUND }] }),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/EntityDefinitions`, count: 1 }],
  },
  'table-create-lost-unapplied': {
    summary: 'a cold apply whose table create was never carried out and its answer lost: the table reads missing three times, and the build stops without sending the create again',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(viewSpec()),
    answer: org.answerWith({ inject: [{ op: TABLE_CREATE, answer: org.lost(false) }] }),
    facts: [{ kind: 'end', status: 1 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/EntityDefinitions`, count: 1 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/savedqueries`, count: 0 }],
  },
  'table-create-lost-unreadable': {
    summary: 'a cold apply whose table create was carried out, its answer lost and every read of it refused: nothing tells whether it landed, so the build stops',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(viewSpec()),
    answer: org.answerWith({ inject: [{ op: TABLE_CREATE, answer: org.lost(true) }, ...[1, 2, 3].map((call) => ({ op: TABLE_READ, call, answer: TABLE_READ_REFUSED }))] }),
    facts: [{ kind: 'end', status: 1 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/EntityDefinitions`, count: 1 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/savedqueries`, count: 0 }],
  },
  'table-create-lost-rerun': {
    summary: 'the apply run again, in a new process, over what an apply whose table create was never carried out and its answer lost left (it stopped): the table is created once and the build completes',
    argv: RERUN,
    cwd: '<run>/app',
    setup: org.setupSpec(viewSpec(), { prior: { argv: APPLY, fails: true, cut: { op: TABLE_CREATE, unapplied: true } } }),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/EntityDefinitions`, count: 1 }],
  },
  'table-create-cut': {
    summary: 'a cold apply whose table create was carried out and answered, the answer cut after its headers: the table is read back, found, and the create is not sent again',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(viewSpec()),
    answer: org.answerWith({ inject: [{ op: TABLE_CREATE, answer: org.cutAfterHeaders() }] }),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/EntityDefinitions`, count: 1 }],
  },
  // A relationship or column create whose answer was lost is read back by its key in the same way: adopted when it reads as the one sent,
  // and otherwise the build stops without sending that create again in this run.
  'relationship-create-lost': {
    summary: 'a cold apply of two tables and a lookup whose relationship create was carried out but its answer lost: the relationship is read back, found, and the build goes on without running again',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(lookupSpec()),
    answer: org.answerWith({ inject: [{ op: RELATIONSHIP_CREATE, answer: org.lost(true) }] }),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/RelationshipDefinitions`, count: 1 }],
  },
  'relationship-create-lost-unapplied': {
    summary: 'the same apply, the relationship create never carried out and its answer lost: the relationship reads missing three times, and the build stops without sending the create again',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(lookupSpec()),
    answer: org.answerWith({ inject: [{ op: RELATIONSHIP_CREATE, answer: org.lost(false) }] }),
    facts: [{ kind: 'end', status: 1 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/RelationshipDefinitions`, count: 1 }],
  },
  'column-create-lost': {
    summary: 'a rebuild that adds one column to a built table, the column create carried out but its answer lost: the column is read back, found, and the build goes on without running again',
    argv: RERUN,
    cwd: '<run>/app',
    setup: org.setupSpec(markerSpec(), { prior: { spec: viewSpec(), argv: APPLY } }),
    answer: org.answerWith({ inject: [{ op: COLUMN_CREATE, answer: org.lost(true) }] }),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/EntityDefinitions(LogicalName='contoso_project')/Attributes`, count: 1 }],
  },
  'column-create-lost-unapplied': {
    summary: 'the same rebuild, the column create never carried out and its answer lost: the column reads missing three times, and the build stops without sending the create again',
    argv: RERUN,
    cwd: '<run>/app',
    setup: org.setupSpec(markerSpec(), { prior: { spec: viewSpec(), argv: APPLY } }),
    answer: org.answerWith({ inject: [{ op: COLUMN_CREATE, answer: org.lost(false) }] }),
    facts: [{ kind: 'end', status: 1 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/EntityDefinitions(LogicalName='contoso_project')/Attributes`, count: 1 }],
  },
  'page-new': {
    summary: 'a cold apply (without --verify) of an app whose navigation is one generative page: the page is created before the app, and the mandatory page verify reads it back',
    argv: APPLY,
    cwd: '<run>/app',
    reach: org.PAGE_WITNESS,
    setup: org.setupSpec(pageSpec(), { files: PAGE_FILES }),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }],
  },
  'page-unchanged': {
    summary: 'the apply again (as a maker runs it, not --non-interactive), in a new process over what the cold page apply (page-new) left, the page source unchanged',
    argv: RERUN,
    idsFrom: CHAINED_IDS,
    cwd: '<run>/app',
    reach: org.PAGE_WITNESS,
    setup: org.setupSpec(pageSpec(), { files: PAGE_FILES, chain: { scenario: 'page-new' } }),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }],
  },
  'page-changed': {
    summary: 'the apply again (as a maker runs it, not --non-interactive), in a new process over what the cold page apply (page-new) left, the page source edited in the app folder between the runs',
    argv: RERUN,
    idsFrom: CHAINED_IDS,
    cwd: '<run>/app',
    reach: org.PAGE_WITNESS,
    setup: org.setupSpec(pageSpec(), { files: PAGE_FILES, chain: { scenario: 'page-new', after: editPageSource } }),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }],
  },
  'whole-build-retry': {
    summary: 'a cold apply whose view existence read is answered 503 on every try of the HTTP client: the views phase halts as transient, the build waits and runs every phase again in the same process, reusing the solution and table it made and creating the view',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(viewSpec()),
    answer: org.answerWith({ inject: VIEW_LOOKUP_UNAVAILABLE }),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: VIEW_CREATE, count: 1 }],
  },
  'workflow-rule-undeclared-pending': {
    summary: 'a rebuild after a build lost the answer to a declared business rule\'s activation (not carried out), the rule now gone from the spec: the workflow gate is bound by the unproved effect alone, nothing reads or writes the rule, and the build ends pending',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(undeclaredRuleSpec(), UNPROVED_ACTIVATION),
    answer: org.answerWith({ workflows: true }),
    facts: [{ kind: 'end', status: 1 }],
  },
  'workflow-rule-legacy-fenced': {
    summary: 'the same rebuild, the rule declared again without reconcile "declared" (the legacy path, which would write the unproved row): the business-rules phase leaves it unread and unwritten before any request, and the build ends pending',
    argv: APPLY,
    cwd: '<run>/app',
    setup: org.setupSpec(legacyRuleSpec(), UNPROVED_ACTIVATION),
    answer: org.answerWith({ workflows: true }),
    facts: [{ kind: 'end', status: 1 }],
  },
};

// A whole build sends about a hundred requests; each is recorded whole (its headers, body and answer).
const maxBytes = 768 * 1024;
// The in-memory organisation answers asynchronously (helpers/route-oracle-org.js), so every answer is given on a turn of its
// own, in send order, in recording and replay alike.
const answerTurn = 'immediate';

// `specs`: the apps the verify scenarios (../verify/scenarios.js) build and then verify, and the plan scenarios (../plan/scenarios.js)
// plan and preview, so the operations record the same apps.
// Recorded on the product route (`route: 'product'`): the build command line runs on the host the product selects for it, with no host
// named and no preload; the recorder answers its own Node requests and runs its backoffs on a logical clock (route-oracle-recorder.js runEntry).
module.exports = {
  operation: 'build', entry: ENTRY, route: 'product', maxBytes, answerTurn, scenarios,
  specs: { appSpec, THEME, PUBLISH, REBUILD, APPLY, ruleSpec, declaredFormSpec, declaredDashboardSpec, noteFormSpec, managedSpec, protectedSpec, SETTINGS, CONFIGURATION, configSpec, pageSpec, PAGE_FILES, CHAINED_IDS, viewSpec },
};
