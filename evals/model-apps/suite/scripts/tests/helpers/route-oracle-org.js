'use strict';
// The environment a route-oracle scenario of a build, data stage or verify is recorded against (record-route-oracle.js): the
// stateful in-memory organisation (fake-lifecycle-org.js), answering each send the command line makes through the recorder's
// port. Each scenario module states its spec, its arguments and what it injects; this module holds what they share.
//
//   setupSpec(spec, { prior })   the scenario's set-up: writes `<run>/app/app-spec.json` and, for a `prior` build, runs that build
//                                first (in the set-up child, in process) so the run starts from the folder and the environment it left
//   answerWith(options)          the scenario's `answer`: one organisation per run, made on the first send
//
// Determinism. A recording must be the same every time it is made, and a check replays the answers without this module at all —
// so nothing the organisation draws may come from the run's own seeded streams (helpers/route-oracle-recorder.js fixRun): the
// organisation is loaded with an id source of its own (ORG_ID_PREFIX), which it keeps for the life of the process.
//
// A prior build. The set-up child builds the prior spec over a fresh organisation with the same id source, through the real
// command line in process (helpers/reach-cli.js), and saves every request it sent in the work folder, outside the run folder, so
// it is not an input of the scenario. The recording child replays those requests into its own fresh organisation before it
// answers its first send: same requests in the same order over the same id source, so the same environment.

const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');

const ENVIRONMENT = 'https://contoso.crm.dynamics.com';
// Placeholder identities of that environment, as RetrieveCurrentOrganization answers them.
const ENVIRONMENT_ID = '11111111-1111-4111-8111-111111111111';
const ORGANIZATION_ID = '22222222-2222-4222-8222-222222222222';
const TENANT_ID = '33333333-3333-4333-8333-333333333333';
const ORG_ID_PREFIX = 'f0e00000-0000-4000-8000-';
// The organisation's state from a prior build, beside the run folder of the set-up (`<work>/seed/run`) and of the recording
// (`<work>/run/run`): `<work>/org-prior.json`.
const priorFile = (runDir) => path.join(runDir, '..', '..', 'org-prior.json');
// The requests of a chained first run (setupSpec `chain`), beside it: `<work>/org-chain.json`; that run's own folders are `<work>/chain`.
const chainFile = (runDir) => path.join(runDir, '..', '..', 'org-chain.json');

let loaded = null;
// Loads the organisation's modules with an id source of their own: they take `randomUUID` from node:crypto when they load
// (`const { randomUUID } = require('node:crypto')`), so it is swapped in for the load alone. Refused if they were loaded before.
function orgModules() {
  if (loaded) return loaded;
  const crypto = require('node:crypto');
  for (const name of ['./fake-lifecycle-org.js', './fake-lifecycle-metadata.js']) {
    if (require.cache[require.resolve(name)]) throw new Error(`route-oracle-org: ${name} was loaded before its id source was set`);
  }
  let n = 0;
  const own = () => `${ORG_ID_PREFIX}${(n += 1).toString(16).padStart(12, '0')}`;
  const real = crypto.randomUUID;
  crypto.randomUUID = own;
  try {
    loaded = { ...require('./fake-lifecycle-org.js'), ...require('./app-theme-seed.js') };
  } finally {
    crypto.randomUUID = real;
  }
  return loaded;
}

// The duplicate-rule tables' organisation (helpers/fake-config-org.js), loaded as orgModules loads the lifecycle organisation: with
// an id source of its own, under its own prefix, so the ids it mints (the publish job's, a condition's) are the same in every run.
const RULES_ID_PREFIX = 'f0e10000-0000-4000-8000-';
let rulesLoaded = null;
function rulesModule() {
  if (rulesLoaded) return rulesLoaded;
  const crypto = require('node:crypto');
  if (require.cache[require.resolve('./fake-config-org.js')]) throw new Error('route-oracle-org: ./fake-config-org.js was loaded before its id source was set');
  let n = 0;
  const own = () => `${RULES_ID_PREFIX}${(n += 1).toString(16).padStart(12, '0')}`;
  const real = crypto.randomUUID;
  crypto.randomUUID = own;
  try {
    rulesLoaded = require('./fake-config-org.js');
  } finally {
    crypto.randomUUID = real;
  }
  return rulesLoaded;
}

// The app-theme setting definitions an environment has (helpers/app-theme-seed.js seeds the same two): both hold text, and with
// nothing set the platform resolves the "no theme" sentinel `""`.
// https://learn.microsoft.com/en-us/power-apps/maker/model-driven-apps/modern-theme-overrides
const THEME_DEFINITIONS = [['f0e0aa00-0000-4000-8000-000000000001', 'CustomThemeDefinition'], ['f0e0aa00-0000-4000-8000-000000000002', 'OverrideAppHeaderColor']];
// Each environment numbers its own solution component types; the organisation does not model `solutioncomponentdefinitions`, so
// the one read of it a theme makes (for appsetting) is answered here with a placeholder number (verify-theme-spec.test.js does too).
const APPSETTING_TYPE = 10049;

function makeOrg(options = {}) {
  const { createLifecycleOrg } = orgModules();
  const org = createLifecycleOrg({ origin: ENVIRONMENT, ...(options.org || {}) });
  if (options.themeDefinitions) {
    for (const [id, name] of THEME_DEFINITIONS) org.seedRow('settingdefinitions', { settingdefinitionid: id, uniquename: name, displayname: name, datatype: 1, defaultvalue: '""', isoverridable: true, overridablelevel: 0 });
  }
  return org;
}

const jsonAnswer = (status, value, headers = {}) => ({ status, headers: { 'content-type': 'application/json; odata.metadata=minimal', 'odata-version': '4.0', ...headers }, body: JSON.stringify(value) });
// Dataverse's OData error envelope: { "error": { "code": "0x…", "message": "…" } }
const odataError = (status, code, message, headers = {}) => jsonAnswer(status, { error: { code, message } }, headers);
// A connection reset after the request went out (the answer is lost); `applied`: the environment carried the request out.
const lost = (applied) => ({ lost: 'ECONNRESET', message: 'socket hang up', applied: Boolean(applied) });
// The environment carries the request out and answers it, and the connection is cut after the answer's headers, before any of its
// body: the run is handed the status and headers, then the response ends incomplete (helpers/route-parity-node-request.js `cutAfter`).
const cutAfterHeaders = () => ({ cutAfterHeaders: true });

// The privileges a process flow's table lists (fixed placeholder ids; Append, AppendTo, Assign and Share are listed beside the four
// the SDK reads, as a table's metadata lists them).
const FLOW_TABLE_PRIVILEGES = [['Create', 1], ['Read', 2], ['Write', 3], ['Delete', 4], ['Append', 5], ['AppendTo', 6], ['Assign', 7], ['Share', 8]];
// Answers the organisation does not model, before it is asked.
function answeredHere(req, options, env) {
  // The app setting row's layer-qualified unique key, Active, as an environment holds it (engine/features/app/
  // app-theme-identity.js shows the observed shape); the organisation models no key of a system table.
  if (options.themeDefinitions && req.method === 'GET' && req.path.startsWith("/EntityDefinitions(LogicalName='appsetting')/Keys?")) {
    return jsonAnswer(200, { value: [{ LogicalName: 'uniquerelationshipattribute', KeyAttributes: ['componentstate', 'overwritetime', 'parentappmoduleid', 'settingdefinitionid'], EntityKeyIndexStatus: 'Active' }] });
  }
  // What the columns of a business rule's values hold, which the build asks before it creates or switches on a rule of a table that was
  // there (engine/features/process-flows/rule-column-types.js). The organisation serves no narrowed read of a table's attributes:
  //   GET /EntityDefinitions(LogicalName='contoso_project')/Attributes?$select=LogicalName,AttributeType&$filter=LogicalName eq 'contoso_status'
  //   -> { "value": [{ "LogicalName": "contoso_status", "AttributeType": "Picklist" }] }
  if (env && env.wire && req.method === 'GET' && req.path === "/EntityDefinitions(LogicalName='contoso_project')/Attributes?$select=LogicalName,AttributeType&$filter=LogicalName eq 'contoso_status'") {
    return jsonAnswer(200, { value: [{ LogicalName: 'contoso_status', AttributeType: 'Picklist' }] });
  }
  // A business process flow's own table, which the newer bundle reads on every fetch of a flow to report the roles that hold
  // its privileges (BpfSecurityApi readBpfSecurityRoles; a failed read is "roles not read", never an error):
  //   GET /EntityDefinitions(LogicalName='new_projectflow')?$select=LogicalName,IsBPFEntity,Privileges
  //   -> { "LogicalName": "new_projectflow", "IsBPFEntity": true, "Privileges": [{ "PrivilegeId": "<id>", "PrivilegeType": "Create" }, …] }
  //   GET /roleprivilegescollection?$select=roleid,privilegeid,privilegedepthmask&$filter=privilegeid eq <id> or …  ->  { "value": [] }
  // Neither the organisation nor the workflow table models a flow's table, so it is answered here for a flow the workflow
  // table holds (the flow's unique name is its table's logical name), with no role granted on it: the oracle's environment
  // models no security roles. A read of any other table's privileges is left unanswered, so the recorder refuses it.
  // https://learn.microsoft.com/en-us/power-automate/business-process-flows-overview
  const flowTable = /^\/EntityDefinitions\(LogicalName='([^']+)'\)\?\$select=LogicalName,IsBPFEntity,Privileges$/.exec(req.path);
  if (env && env.wire && req.method === 'GET' && flowTable
    && [...env.wire.rows.values()].some((row) => row.kind === 'bpf' && String(row.uniquename || '').toLowerCase() === flowTable[1])) {
    return jsonAnswer(200, {
      LogicalName: flowTable[1], IsBPFEntity: true,
      Privileges: FLOW_TABLE_PRIVILEGES.map(([PrivilegeType, n]) => ({ PrivilegeId: `b9f00000-0000-4000-8000-${String(n).padStart(12, '0')}`, PrivilegeType })),
    });
  }
  if (env && env.wire && req.method === 'GET' && /^\/roleprivilegescollection\?\$select=roleid,privilegeid,privilegedepthmask&\$filter=privilegeid eq b9f00000-/.test(req.path)) {
    return jsonAnswer(200, { value: [] });
  }
  if (req.method === 'GET' && /^\/solutioncomponentdefinitions\?/.test(req.path) && req.path.includes("primaryentityname eq 'appsetting'")) {
    return jsonAnswer(200, { value: [{ solutioncomponenttype: APPSETTING_TYPE, primaryentityname: 'appsetting' }] });
  }
  // The organisation's identity (the RetrieveCurrentOrganization function), which the organisation does not model: the
  // `Detail` an environment answers, as fake-power-platform.js gives it, with placeholder ids.
  // https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/retrievecurrentorganization
  if (req.method === 'GET' && req.path.startsWith('/RetrieveCurrentOrganization(')) {
    return jsonAnswer(200, { Detail: { EnvironmentId: ENVIRONMENT_ID, OrganizationId: ORGANIZATION_ID, TenantId: TENANT_ID, UrlName: 'contoso', UniqueName: 'contoso', FriendlyName: 'Contoso', State: 'Enabled', Endpoints: { Count: 1, IsReadOnly: false, Keys: ['WebApplication'], Values: [`${ENVIRONMENT}/`] } } });
  }
  // The languages the organisation has provisioned (the RetrieveProvisionedLanguages function, which the declared dashboard
  // reads), not modelled by the organisation: an environment with its base language only, `{ "RetrieveProvisionedLanguages": [1033] }`,
// unless the scenario provisions more (`provisionedLanguages`, e.g. [1033, 3082] for a build that writes its labels in Spanish).
  // https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/retrieveprovisionedlanguages
  if (req.method === 'GET' && /^\/RetrieveProvisionedLanguages(\(\))?$/.test(req.path)) {
    return jsonAnswer(200, { RetrieveProvisionedLanguages: options.provisionedLanguages || [1033] });
  }
  // The platform-tracked dependents of a web resource (the RetrieveDependentComponents function, which a reconciled web resource
  // reads before it binds or writes a row), not modelled by the organisation: none, as for a script no form or ribbon loads yet.
  //   GET /RetrieveDependentComponents(ObjectId=@p1,ComponentType=@p2)?@p1=<guid>&@p2=61  ->  { "value": [] }
  // Only for a web resource the organisation holds: a read of the dependents of any other id is left unanswered (the recorder
  // then refuses the recording), so an empty answer is never given for a row that does not exist.
  // https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/retrievedependentcomponents
  const dependents = /^\/RetrieveDependentComponents\(ObjectId=@p1,ComponentType=@p2\)\?@p1=([0-9a-f-]{36})&@p2=61$/.exec(req.path);
  if (options.webResourceDependents && req.method === 'GET' && dependents && env && env.org.find('webresourceset', (row) => String(row.webresourceid).toLowerCase() === dependents[1].toLowerCase()).length) {
    return jsonAnswer(200, { '@odata.context': `${ENVIRONMENT}/api/data/v9.0/$metadata#dependencies`, value: [] });
  }
  // A web resource's SAVED layer read without its content (the RetrieveUnpublished function), which a declared web resource reads
  // to compare its saved and published version tokens before it reads its content. The organisation does not layer web resources
  // and would refuse the function; it is answered from the row the organisation holds, its token equal to the published one the
  // row's other reads carry, so no saved change is pending:
  //   GET /webresourceset(<id>)/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=webresourceid,name,webresourcetype
  //   -> { "@odata.etag": "W/\"<versionnumber>\"", "webresourceid": "<id>", "name": "contoso_project.js", "webresourcetype": 3 }
  // unless the row's name is in `webResourceSaved.pending`: a saved change nobody published, the saved token one past the
  // published one (as measured after a maker's save). Any other id is left unanswered, so the recorder refuses the recording.
  // https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/retrieveunpublished
  const unpublished = /^\/webresourceset\(([0-9a-f-]{36})\)\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublished\(\)\?\$select=webresourceid,name,webresourcetype$/.exec(req.path);
  const savedRow = options.webResourceSaved && req.method === 'GET' && unpublished && env
    && env.org.find('webresourceset', (row) => String(row.webresourceid).toLowerCase() === unpublished[1].toLowerCase())[0];
  if (savedRow) {
    const pending = (options.webResourceSaved.pending || []).includes(savedRow.name);
    return jsonAnswer(200, {
      '@odata.context': `${ENVIRONMENT}/api/data/v9.0/$metadata#webresourceset(webresourceid,name,webresourcetype)/$entity`,
      '@odata.etag': `W/"${Number(savedRow.versionnumber) + (pending ? 1 : 0)}"`,
      webresourceid: savedRow.webresourceid, name: savedRow.name, webresourcetype: savedRow.webresourcetype,
    });
  }
  return null;
}

// A read of the Power Apps service client (the SDK's connectivity reads: the environment's row on the Business Application
// Platform, then its connections and connectors on the Power Apps runtime the row names), answered by fake-power-platform.js in
// the shapes the SDK measured, for this environment (ENVIRONMENT_ID, as RetrieveCurrentOrganization names it) with no connection
// unless `options.platform` (createCloud's config) gives some. A host it does not serve leaves the send unanswered.
function platformAnswer(req, options) {
  const { createCloud } = require('./fake-power-platform.js');
  const { FAKE_TOKEN } = require('./route-oracle-recorder.js');
  const cloud = createCloud({ org: ENVIRONMENT, environmentId: ENVIRONMENT_ID, tokens: { dataverse: FAKE_TOKEN, powerApps: FAKE_TOKEN }, ...(options.platform || {}) });
  return cloud.request({ url: req.url, method: req.method, headers: req.headers, body: req.text === '' ? null : req.text }).then(asAnswer, () => null);
}

// The workflow table. The organisation answers a business rule's create as an environment without the rule designer's preview
// does (404: rules skipped), so a scenario that builds a declared rule or process flow serves `workflows` from the in-memory
// workflow table of the declared-rule tests (helpers/workflow-wire.js), which models that preview and enforces If-Match.
const WORKFLOWS = /^\/workflows(?:\(|\?|$)/i;
// The duplicate-detection rules. The organisation does not model them (its 501 leaves the send unanswered), so a scenario that
// declares one serves the rule and condition tables, the rule's compound update and the publish job it queues from the strict
// configuration organisation the configuration tests drive the real SDK against (helpers/fake-config-org.js), as an environment
// answers them: `duplicaterules`, `duplicateruleconditions`, `CompoundUpdateDuplicateDetectionRule`, and the
// `asyncoperations` row of a job that organisation queued.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/duplicaterule
const DUPLICATE_RULES = /^\/(?:duplicaterules|duplicateruleconditions|CompoundUpdateDuplicateDetectionRule)(?:[(/?]|$)/;
const rulesJob = (env, p) => {
  const m = /^\/asyncoperations\(([^)]+)\)/.exec(p);
  return Boolean(m && env.rules.sets.get('asyncoperations').has(m[1].toLowerCase()));
};
// The modern command rows. The organisation's appaction table holds no hidden / disabled flags and no row version, so a scenario
// that declares commandStates serves the rows, and the one table read about them, from the command-state organisation the
// commandStates tests drive the feature's own transport against (helpers/command-state-org.js): a row read, the rows of a table
// page by page, and the conditional flag-only PATCH (If-Match the row's version, else 412 0x80060882). The app and its tables
// are the organisation's, as the build made them.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/appaction
const COMMAND_ROWS = /^\/(?:appactions(?:[(?]|$)|EntityDefinitions\(LogicalName='appaction'\))/;
const routeOf = (env, req) => {
  if (env.wire && WORKFLOWS.test(req.path)) return env.wire;
  if (env.rules && (DUPLICATE_RULES.test(req.path) || rulesJob(env, req.path))) return env.rules;
  if (env.commands && COMMAND_ROWS.test(req.path)) return env.commands;
  return env.org;
};
// What an environment answered that it does not model, across the organisation and the tables served beside it.
const unmodelledOf = (env) => env.org.unexpected.length + (env.rules ? env.rules.unexpected.length : 0) + (env.commands ? env.commands.unexpected.length : 0);

// One environment: the organisation, and the workflow table or the duplicate-rule tables when the scenario serves them.
// `duplicateRules`: `{ tables: [{ logicalName, attributes }] }`, the tables a rule may be declared on, with the columns it matches.
// `commandRows`: `[{ id, table, ...flags }]`, the command rows a maker made on the app's tables before the build (commandRow); each
// row's table is the organisation's table of that name, under the id the organisation holds it by (read when the row is answered).
function makeEnv(options = {}) {
  const env = { org: makeOrg(options), wire: null, rules: null, commands: null, commandRows: [] };
  if (options.workflows) env.wire = require('./workflow-wire.js').createWorkflowWire();
  if (options.duplicateRules) env.rules = rulesModule().createConfigOrg({ origin: ENVIRONMENT, tables: options.duplicateRules.tables });
  if (options.commandRows) {
    const { createCommandStateOrg, commandRow } = require('./command-state-org.js');
    const rows = options.commandRows.map(({ id, table, ...flags }) => {
      const row = commandRow(id, table, null, flags);
      Object.defineProperty(row, '_contextentity_value', { enumerable: true, get: () => (env.org.metadata.tables.get(table) || {}).MetadataId || null });
      return row;
    });
    env.commandRows = rows;
    env.commands = createCommandStateOrg({ writable: true, rows });
  }
  return env;
}

// A request to the environment as the plugin's transport hands it over; `cut` (a prior build's lost or refused answer) applies
// it, or not (`unapplied`), and answers `cut.answer` (`{ statusCode, headers, body }`) or, without one, a transport failure
// after the send instead, as the declared-rule tests do.
async function send(env, r, path_, cut = null) {
  const target = routeOf(env, { path: path_ });
  if (cut) {
    if (!cut.unapplied) joinRule(env, r, path_, await target.request(r));
    return cut.answer ? { ...cut.answer, headers: { ...(cut.answer.headers || {}) } } : { error: 'socket hang up', code: 'ECONNRESET' };
  }
  return joinRule(env, r, path_, await target.request(r));
}
// A duplicate rule created with the solution header joins that solution as its own row, under the duplicaterule table's
// ObjectTypeCode with rootcomponentbehavior 0, as a current environment lists it; the solution and its components are the
// organisation's, so the row the rule tables made is put there. Its conditions do not join (the build adds each).
//   POST /duplicaterules  MSCRM.SolutionUniqueName: ContosoOracleBuild  { "duplicateruleid": "<id>", ... }  -> 204
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/create-entity-web-api#create-a-record-in-a-solution
const RULE_COMPONENT_TYPE = 4414;
function joinRule(env, r, path_, res) {
  if (!env.rules || r.method !== 'POST' || !/^\/duplicaterules(?:\?|$)/.test(path_) || !(res.statusCode >= 200 && res.statusCode < 300)) return res;
  const header = Object.entries(r.headers || {}).find(([k]) => k.toLowerCase() === 'mscrm.solutionuniquename');
  const entityId = Object.entries(res.headers || {}).find(([k]) => k.toLowerCase() === 'odata-entityid');
  const id = entityId && /\(([^)]+)\)$/.exec(entityId[1]);
  const solution = header && env.org.find('solutions', (row) => String(row.uniquename).toLowerCase() === String(header[1]).toLowerCase())[0];
  if (solution && id) env.org.seedRow('solutioncomponents', { _solutionid_value: solution.solutionid, objectid: id[1].toLowerCase(), componenttype: RULE_COMPONENT_TYPE, rootcomponentbehavior: 0 });
  return res;
}
// The solution's translation export (the bound ExportTranslation action), which the organisation does not model: the captions of
// the tabs and sections of the forms it holds, each keyed by the id the element has in the form's FormXML, in the base language as
// the build wrote them, and in every other language `translations` gives — `{ <lcid>: { <base-language caption>: <caption> } }`, the
// translations a maker imported, which the platform keeps beside the form and a form read does not carry (host/translation-labels.js).
//   POST /solutions/Microsoft.Dynamics.CRM.ExportTranslation  { "SolutionName": "<uniquename>" }
//   -> 200 { "@odata.context": "…#Microsoft.Dynamics.CRM.ExportTranslationResponse", "ExportTranslationFile": "<base64 of a zip>" }
// The zip is STORED, not deflated as the platform's is: a deflated entry's bytes are zlib's choice and may change with the Node
// version, and the answer is recorded by its hash. The reader takes both (engine/codec/zip-read.js).
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/exporttranslation
const EXPORT_TRANSLATION = /^\/solutions\/Microsoft\.Dynamics\.CRM\.ExportTranslation$/;
const unescapeXml = (text) => text.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
function translationExport(env, translations, body) {
  const { workbookXml, exportZip } = require('./translation-export.js');
  // The export is of ONE solution, named by `SolutionName`: an unknown name is the service's not-found, and only the forms that
  // solution holds are in the workbook — never the forms of the whole organisation. A form is held by its own row (componenttype
  // 60) or, as the build adds every table it creates, through its table's row (componenttype 1) with rootcomponentbehavior 0
  // (Include Subcomponents), which gives the table's forms no row of their own (fake-lifecycle-org.js, "Solution components").
  let name = null;
  try { name = JSON.parse(body || '{}').SolutionName; } catch { /* not JSON: no name */ }
  const solution = typeof name === 'string' && env.org.find('solutions', (row) => String(row.uniquename).toLowerCase() === name.toLowerCase())[0];
  if (!solution) return odataError(404, '0x80040217', `The solution "${name}" was not found.`);
  const members = env.org.solutionComponents().filter((c) => String(c._solutionid_value).toLowerCase() === String(solution.solutionid).toLowerCase());
  const held = new Set(members.filter((c) => c.componenttype === 60).map((c) => String(c.objectid).toLowerCase()));
  const wholeTables = new Set(members.filter((c) => c.componenttype === 1 && c.rootcomponentbehavior === 0).map((c) => String(c.objectid).toLowerCase()));
  const tableHeld = (logical) => wholeTables.has(String((env.org.metadata.tables.get(logical) || {}).MetadataId || '').toLowerCase());
  const captions = [];
  for (const form of env.org.find('systemforms', (row) => typeof row.formxml === 'string' && (held.has(String(row.formid).toLowerCase()) || tableHeld(row.objecttypecode)))) {
    for (const m of form.formxml.matchAll(/<(?:tab|section)\b([^>]*)>\s*<labels>(.*?)<\/labels>/g)) {
      const id = /\bid="\{?([0-9A-Fa-f-]{36})\}?"/.exec(m[1]);
      // Every language the form holds a label in is a column of the export: a build in another language (--language-code 3082)
      // writes <label description="Resumen" languagecode="3082"/> with no 1033 label, and the export carries that caption in 3082.
      //   <tab id="{…}" …><labels><label description="Resumen" languagecode="3082" /></labels>
      const held = Object.fromEntries([...m[2].matchAll(/<label description="([^"]*)" languagecode="(\d+)"/g)].map((l) => [l[2], unescapeXml(l[1])]));
      if (!id || !Object.keys(held).length) continue;
      const text = held['1033'];
      const texts = { ...held };
      if (text !== undefined) for (const [lcid, byBase] of Object.entries(translations)) if (byBase[text] !== undefined) texts[lcid] = byBase[text];
      captions.push({ entity: form.objecttypecode, id: id[1].toLowerCase(), texts });
    }
  }
  const languages = [...new Set([1033, ...Object.keys(translations).map(Number), ...captions.flatMap((c) => Object.keys(c.texts).map(Number))])];
  const archive = exportZip(workbookXml({ languages, captions }), { method: 0 });
  return jsonAnswer(200, { '@odata.context': `${ENVIRONMENT}/api/data/v9.0/$metadata#Microsoft.Dynamics.CRM.ExportTranslationResponse`, ExportTranslationFile: archive.toString('base64') });
}

const outcomeOf = (res) => (res && res.error ? `lost ${res.code}` : String(res && res.statusCode));
const pathOf = (url) => { const at = url.indexOf('/api/data/'); return at < 0 ? url : decodeURIComponent(url.slice(url.indexOf('/', at + '/api/data/'.length))); };

// The org's `{ statusCode, headers, body }` as the recorder's answer `{ status, headers, body }`, the body as text.
const asAnswer = (res) => ({ status: res.statusCode, headers: { ...(res.headers || {}) }, body: Buffer.isBuffer(res.body) ? res.body.toString('utf8') : String(res.body === undefined ? '' : res.body) });

/**
 * The scenario's `answer`. `options`:
 *   org                options of createLifecycleOrg (`configuration: true`, …)
 *   themeDefinitions   seed the two app-theme setting definitions
 *   platform           createCloud's config (fake-power-platform.js) for the Power Apps service client's reads: connections, connectors
 *   inject             `[{ op: RegExp over "METHOD /path?query", call?: n (default 1), attempt?: n (default 1), answer }]`: the
 *                      answer given INSTEAD of the organisation's to that send (the organisation never sees it); an answer
 *                      `lost(applied)` makes is a transport failure after the send instead, the send carried out or not; one
 *                      `cutAfterHeaders()` makes is the organisation's own answer, cut after its headers
 *   after              `(req, env) => void`, run after the environment answered a send (a change another maker makes meanwhile)
 *   workflows          serve `workflows` from the in-memory workflow table (WORKFLOWS)
 *   duplicateRules     serve the duplicate-detection rules from the configuration organisation (DUPLICATE_RULES)
 *   commandRows        serve these command rows from the command-state organisation (COMMAND_ROWS)
 *   webResourceDependents  answer a web resource's dependents read with none (answeredHere)
 *   webResourceSaved   answer a web resource's saved-layer read (RetrieveUnpublished) from its row; `{ pending: [name] }` gives
 *                      those rows a saved change nobody published (answeredHere)
 *   translations       answer the solution's translation export from the forms the organisation holds (translationExport)
 *   prepare            `(env) => void`, run once the prior build's requests are replayed (a change made between the two runs)
 *   prior              the set-up's `prior` (setupSpec), when it has a `prepare` of its own: run again before the replay
 */
function answerWith(options = {}) {
  return (req, shared) => {
    if (!shared.ready) shared.ready = prepare(options);
    return shared.ready.then(async (env) => {
      // A replay that did not reproduce the prior build's answers: every send is left unanswered, so the recording is refused.
      if (env.broken) return null;
      const line = `${req.method} ${req.path}`;
      for (const rule of options.inject || []) {
        if (!(rule.op.test(line) && req.call === (rule.call || 1) && req.attempt === (rule.attempt || 1))) continue;
        if (rule.answer.cutAfterHeaders) {
          const whole = asAnswer(await send(env, { url: req.url, method: req.method, headers: req.headers, body: req.text === '' ? undefined : req.text }, req.path));
          return { ...whole, chunks: [whole.body], cutAfter: 0 };
        }
        if (rule.answer.lost && rule.answer.applied) await send(env, { url: req.url, method: req.method, headers: req.headers, body: req.text === '' ? undefined : req.text }, req.path);
        return rule.answer.lost ? { lost: rule.answer.lost, message: rule.answer.message } : rule.answer;
      }
      if (!req.url.startsWith(`${ENVIRONMENT}/`)) return platformAnswer(req, options);
      const here = answeredHere(req, options, env);
      if (here) return here;
      if (options.translations && req.method === 'POST' && EXPORT_TRANSLATION.test(req.path)) return translationExport(env, options.translations, req.text);
      // A route the organisation does not model is never recorded as if it were the service's answer: the organisation's 501 for
      // it leaves the send unanswered, and the recorder refuses the recording. A scenario that means that answer injects it.
      const unmodelled = unmodelledOf(env);
      const res = await send(env, { url: req.url, method: req.method, headers: req.headers, body: req.text === '' ? undefined : req.text }, req.path);
      if (unmodelledOf(env) !== unmodelled) return null;
      if (options.after) options.after(req, env);
      return asAnswer(res);
    });
  };
}

async function prepare(options) {
  const env = makeEnv(options);
  const config = global.__modelAppsRouteOracleConfig;
  const chained = config && chainFile(config.runDir);
  if (chained && fs.existsSync(chained)) await replayChain(env, JSON.parse(fs.readFileSync(chained, 'utf8')));
  const file = config && priorFile(config.runDir);
  if (file && fs.existsSync(file)) {
    if (options.prior && options.prior.prepare) await options.prior.prepare(env);
    for (const { cut, got, ...r } of JSON.parse(fs.readFileSync(file, 'utf8'))) {
      const res = await send(env, r, pathOf(r.url), cut);
      if (outcomeOf(res) !== got) { env.broken = `${r.method} ${r.url} answered ${outcomeOf(res)} on replay, ${got} in the prior build`; break; }
    }
  }
  if (options.prepare) await options.prepare(env);
  return env;
}

// The environment a chained first run left (setupSpec `chain`): its requests sent again, in the order it sent them, into this run's
// fresh organisation — the same requests over the same id source, so the same rows under the same ids. What the organisation does
// not hold (the platform hosts, answeredHere) changed nothing and is not sent. Each request must be answered as the first run's
// was; one that is not breaks the environment, and the recording is refused. The request the interrupt cut off was never answered:
// `commit` says whether the service carried it out (it is sent, its answer unread) or never received it (it is not sent).
async function replayChain(env, chain) {
  for (const s of chain.sends) {
    const r = { url: s.url, method: s.method, headers: s.headers, body: s.text === '' ? undefined : s.text };
    const p = pathOf(s.url);
    if (s.cancelled) {
      // `commit`: the service carried out the request the interrupt cut off. A replay the organisation does not accept (anything
      // but a 2xx) means it did NOT, and a scenario that claims a commit over it would claim one that never happened.
      if (chain.commit) {
        const res = await send(env, r, p);
        if (!(res && res.statusCode >= 200 && res.statusCode < 300)) { env.broken = `${s.method} ${s.url}, the request ${chain.scenario} cut off, was not carried out on replay (${outcomeOf(res)})`; return; }
      }
      continue;
    }
    if (!s.url.startsWith(`${ENVIRONMENT}/`) || answeredHere({ method: s.method, path: p }, chain.options || {}, env)) continue;
    const unmodelled = unmodelledOf(env);
    const res = await send(env, r, p);
    if (outcomeOf(res) !== s.got || unmodelledOf(env) !== unmodelled) {
      env.broken = `${s.method} ${s.url} answered ${outcomeOf(res)} on replay, ${s.got} in the first run (${chain.scenario})`;
      return;
    }
  }
}

// Runs `chain.scenario` — a recording of the same scenario module, whose run a cancel interrupts or which ends by itself — for real: its recorded inputs,
// through the recorder's child, answered by its own scenario, as `record-route-oracle.js` records it; and refuses to go on unless
// the run records that recording byte for byte (so record it first). What the run left is this run's start: its run folder copied
// into `runDir`, and its requests saved for replayChain. Nothing is cleaned up between the two runs: a lock the interrupted build
// left is left (its pid made one no process has, the recorder's GONE_PID: see seedInputs), and the next build decides what to do
// with it, as it would on the maker's machine. Not carried over: the first run's temporary folder and home, which are its own.
async function runChain(chain, runDir) {
  const recorder = require('./route-oracle-recorder.js');
  const config = global.__modelAppsRouteOracleConfig;
  // The chained recording is the committed one: recordings live apart from their scenario module (evals/…/route-oracle/<operation>/),
  // so it is looked up there by the module's operation folder, never beside the module.
  const operation = path.basename(path.dirname(config.scenarioModule));
  const chained = path.join(require('./recordings-dir.js').recordingsDir('route-oracle'), operation, `${chain.scenario}.jsonl`);
  // Read as record-route-oracle.js reads a fixture.
  const expected = fs.readFileSync(chained, 'utf8').replace(/\r\n/g, '\n');
  const header = JSON.parse(expected.slice(0, expected.indexOf('\n')));
  // The first run is recorded again on the route its recording was made on (record-route-oracle.js buildRouteOf), and the state it
  // leaves is this one's start.
  const { buildRouteOf } = require('../record-route-oracle.js');
  const run = await recorder.runEntry({ header, mode: 'record', workDir: path.join(runDir, '..', '..', 'chain'), scenarioModule: config.scenarioModule, buildRoute: buildRouteOf(header) });
  const text = recorder.oracleLines(header, run);
  if (text !== expected) throw new Error(`chain: the first run no longer records ${chain.scenario}.jsonl; record it first:\n${recorder.diffLines(expected, text, { limit: 20 }).join('\n')}`);
  const roots = recorder.rootsOf(run.dirs);
  const killed = (run.events.find((e) => e.ev === 'host') || {}).pid;
  for (const e of recorder.listTree(run.dirs.run)) {
    const to = path.join(runDir, ...e.rel.split('/'));
    if (e.dir) { fs.mkdirSync(to, { recursive: true }); continue; }
    const bytes = fs.readFileSync(e.abs);
    let content = bytes.toString('utf8');
    if (!Buffer.from(content, 'utf8').equals(bytes)) { fs.writeFileSync(to, bytes); continue; }
    if (roots.some(([abs]) => content.includes(abs) || content.includes(JSON.stringify(abs).slice(1, -1)))) throw new Error(`chain: ${chain.scenario} left a local path in ${e.rel}`);
    let stamp = null;
    try { stamp = JSON.parse(content); } catch { /* not a lock */ }
    if (stamp && typeof stamp === 'object' && stamp.v === 1 && stamp.host === recorder.FIXED.hostname && Number.isInteger(stamp.pid)) {
      // A lock the first build held and left (an interrupted build's): its holder is that build's process, which has ended.
      let code = null;
      try { process.kill(stamp.pid, 0); } catch (error) { code = error.code; }
      if (stamp.pid !== killed || code !== 'ESRCH') throw new Error(`chain: ${e.rel} is held by pid ${stamp.pid}, not the ended first run (${killed}, ${code || 'running'})`);
      content = JSON.stringify({ ...stamp, pid: recorder.GONE_PID });
    }
    fs.writeFileSync(to, content);
  }
  // The first run's requests in the order it sent them, each with its answer's outcome; the one the cancel cut off (the send just
  // before the `cancel` event) is marked. A request sent and not answered when the process ended, but for that one, may or may not
  // have reached the organisation: refused, as no replay can say which.
  const answers = new Map(run.events.filter((e) => e.ev === 'answer').map((e) => [`${e.op}#${e.call}#${e.attempt}`, e]));
  const sends = [];
  run.events.forEach((e, i) => {
    if (e.ev !== 'send') return;
    const a = answers.get(`${e.op}#${e.call}#${e.attempt}`);
    const cancelled = !a && run.events[i + 1] && run.events[i + 1].ev === 'cancel';
    if (!a && !cancelled) throw new Error(`chain: ${e.op} was in flight when ${chain.scenario} ended`);
    const body = e.body || {};
    const sentText = body.text !== undefined ? body.text : body.json !== undefined ? body.json : body.base64 !== undefined ? Buffer.from(body.base64, 'base64').toString('utf8') : '';
    sends.push({ method: e.method, url: e.url, headers: Object.fromEntries((e.headers || []).map(([k, , v]) => [k, v])), text: sentText, ...(cancelled ? { cancelled: true } : { got: a.lost ? `lost ${a.lost}` : String(a.status) }) });
  });
  // A cancel at a send cuts that send off; one delivered after a create's acknowledge (`after`) leaves every send answered.
  const cuts = header.inputs.cancel && !header.inputs.cancel.after ? 1 : 0;
  if (sends.filter((s) => s.cancelled).length !== cuts) throw new Error(`chain: ${chain.scenario} has ${cuts ? 'no request its cancel cut off' : 'a request no answer reached'}`);
  fs.writeFileSync(chainFile(runDir), JSON.stringify({ scenario: chain.scenario, commit: Boolean(chain.commit), options: chain.options || {}, sends }));
}

// The scenario's set-up: the spec, written as a maker's app folder holds it, and an optional prior build of `prior`
// (`{ spec, argv, cut, fails }`), run first through the real command line so the app folder and the environment start where it
// left them. `cut`: `{ op: RegExp over "METHOD /path", body: RegExp over the body (optional), unapplied, answer }`, the first send it matches loses its answer, or is
// answered `answer` (`{ statusCode, headers, body }`) instead of the environment's (the prior
// build then stops, which `fails: true` expects). `after({ app })`
// changes the app folder once the prior build ended (a maker's step between the runs). `prepare(env)` changes the environment before the prior build (pass the same
// `prior` to answerWith, which runs it again before it replays the prior build's requests; each must answer as it did). `envOptions` are answerWith's options the environment is made with.
// `chain`: `{ scenario, commit, after, options }` instead of a prior: a build run for real first — `scenario`, a recording of this
// module, interrupted by a cancel or ending by itself — then this one, in a new process, over the app folder and the environment it left (runChain).
// `commit`: the service carried out the request an interrupt cut off (or never received it); `after({ app })` as above;
// `options`: answerWith's options of `scenario`, and of this scenario too (the one environment both runs see).
function setupSpec(spec, { prior = null, chain = null, envOptions = {}, files = {} } = {}) {
  return async ({ runDir }) => {
    const app = path.join(runDir, 'app');
    fs.mkdirSync(app, { recursive: true });
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(app, name), text);
    if (chain) {
      await runChain(chain, runDir);
      if (chain.after) chain.after({ app });
    }
    if (prior) {
      const before = prior.spec || spec;
      fs.writeFileSync(path.join(app, 'app-spec.json'), `${JSON.stringify(before, null, 2)}\n`);
      const env = makeEnv(envOptions);
      if (prior.prepare) await prior.prepare(env);
      const sent = [];
      let cutLeft = prior.cut ? 1 : 0;
      // `cut.call`: the n-th send matching `cut.op` (and `cut.body`) is the one cut, counting every send of it, a resend included.
      let cutSeen = 0;
      const request = (r) => {
        const one = { url: r.url, method: r.method, headers: r.headers, body: r.body === undefined || r.body === null ? undefined : Buffer.isBuffer(r.body) ? r.body.toString('utf8') : String(r.body) };
        const p = pathOf(r.url);
        // What the organisation does not model is answered here, as in the recorded run (answeredHere); it changes nothing there, so the
        // replay (prepare) has nothing to send for it.
        const here = answeredHere({ method: r.method, path: p }, envOptions, env);
        if (here) return Promise.resolve({ statusCode: here.status, headers: here.headers, body: here.body });
        const matches = cutLeft && prior.cut.op.test(`${r.method} ${p}`) && (!prior.cut.body || prior.cut.body.test(one.body || ''));
        const cut = matches && (cutSeen += 1) === (prior.cut.call || 1) ? { unapplied: Boolean(prior.cut.unapplied), ...(prior.cut.answer ? { answer: prior.cut.answer } : {}) } : null;
        if (cut) cutLeft = 0;
        const entry = cut ? { ...one, cut } : one;
        sent.push(entry);
        return send(env, one, p, cut).then((res) => { entry.got = outcomeOf(res); return res; });
      };
      const argv = prior.argv || ['--env', ENVIRONMENT, '--spec', '@app-spec.json', '--apply', '--non-interactive', '--publish'];
      const { runEntry } = require('./reach-cli.js');
      const cwd = process.cwd();
      process.chdir(app);
      let result;
      try {
        // On the route a maker's run takes: reach-cli loads the build's hosts over a socket answered by `request` too.
        result = await runEntry('build-model-app.js', { argv, request, auth: { preflightAuth: async () => ({ ok: true }) }, requires: priorStubs() });
      } finally {
        process.chdir(cwd);
      }
      const failed = Boolean(result.thrown) || (result.exitCode !== null && result.exitCode !== 0);
      // An apply that passed wrote through the engine host: one that passed without it ran on some other construction. An older
      // release (helpers/plugin-layout.js) has no engine host, so there the question is not asked.
      const modern = require('./plugin-layout.js').layoutOf(PLUGIN_ROOT).modern;
      if (!failed && argv.includes('--apply') && modern && result.engineHost !== true) throw new Error('the prior build passed without reaching the engine host');
      // `fails: 'either'`: a prior whose end is not the point (a fault swept over every write), only that its cut was reached.
      if ((prior.fails !== 'either' && failed !== Boolean(prior.fails)) || unmodelledOf(env) || (prior.cut && cutLeft)) {
        throw new Error(`the prior build ${failed ? 'failed' : 'passed'} (${result.exitCode}), cut ${prior.cut && cutLeft ? 'never reached' : 'as declared'}: ${[...env.org.unexpected, ...(env.rules ? env.rules.unexpected : []), ...(env.commands ? env.commands.unexpected.map((r) => `${r.method} ${r.path}`) : [])].join('; ')}\n${result.stderr}\n${result.processStderr}`);
      }
      // What the maker does to the app folder between the two runs (a step the build's own advice names), on disk only.
      if (prior.after) prior.after({ app });
      fs.writeFileSync(priorFile(runDir), JSON.stringify(sent));
    }
    fs.writeFileSync(path.join(app, 'app-spec.json'), `${JSON.stringify(spec, null, 2)}\n`);
  };
}

// What a prior build in the set-up child does not reach (data-stage-root.test.js replaces the same edges): the language read,
// the changed-only flow's live identity, the entry's own page backend and telemetry. Only the set-up's build runs with them; the
// recorded run replaces nothing. Each replaces the module only as the entry requires it (helpers/cli-harness.js loadCli): the set-up
// builds on the engine host, whose page backend (host/engine-build-parts.js) is the real one over the in-memory socket and is
// answered by this organisation's page requests, so the `makeGenpageSdk` stub here reaches no page the set-up writes. In an older
// release (helpers/plugin-layout.js) the same modules are under scripts/lib/ and the entry requires them as './lib/…'.
function priorStubs() {
  const layout = require('./plugin-layout.js').layoutOf(PLUGIN_ROOT);
  const lib = (name) => path.join(PLUGIN_ROOT, 'scripts', 'lib', name);
  const host = (name) => layout.file(`scripts/host/${name}`);
  const key = (name) => `./${layout.rel(`scripts/host/${name}`).slice('scripts/'.length)}`;
  return {
    [key('changed-only-flow.js')]: { ...require(host('changed-only-flow.js')), resolveLiveIdentity: async () => null },
    [key('entity-provision.js')]: { ...require(host('entity-provision.js')), resolveAuthoringLanguage: async () => 1033 },
    [key('genpage-sdk.js')]: { ...require(host('genpage-sdk.js')), makeGenpageSdk: () => ({ dispose: async () => ({ left: [] }) }) },
    './lib/telemetry/skill-completed.js': { ...require(lib(path.join('telemetry', 'skill-completed.js'))), emitSkillCompleted: async () => {} },
  };
}

// A one-table spec; `extra` is merged in at the top level (`app` merged with the base app).
function spec(extra = {}) {
  const base = {
    schemaVersion: 2,
    solution: { uniqueName: 'ContosoOracleBuild', displayName: 'Contoso Oracle Build', publisherPrefix: 'contoso' },
    app: { name: 'Oracle Build', uniqueName: 'contoso_oraclebuild', description: 'Projects' },
    entities: [{ schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Plan', subAreas: [{ entity: 'contoso_project' }] }] }] },
  };
  return { ...base, ...extra, app: { ...base.app, ...(extra.app || {}) } };
}

// The reach witnesses a scenario opts into (route-oracle-recorder.js installReach): the producers that send for the build's
// configuration, theme, web-resource, dashboard and table-publication paths and verify's translation export, each named where it
// can be scoped — an export, a method of what a factory returns, or an SDK method (whose callers name the producer) — and the
// plugin frames of every write. A scenario that does not opt in records exactly as before.
const REACH_WITNESS = Object.freeze({
  modules: [
    { file: 'scripts/host/configuration-create-writer.js', exports: [{ name: 'createDefaultConfigurationWriter', returns: ['executeCreateUnit', 'publishNewRuleOnce'] }] },
    { file: 'scripts/host/configuration-create-bindings.js', exports: ['postPlannedVariableValue'] },
    { file: 'engine/features/web-resources/web-resource-reconcile.js', exports: ['applyWebResourceUpdate'] },
    { file: 'scripts/host/dashboard-reconcile.js', exports: ['settleDeclaredDashboard', 'publishDeclaredDashboard'] },
    { file: 'scripts/host/managed-scope-publisher.js', exports: [{ name: 'createManagedTablePublisher', returns: ['flush'] }] },
    { file: 'scripts/host/translation-labels.js', exports: ['readTranslationLabels'] },
    { file: 'engine/managed/membership.js', exports: ['ensureSolutionComponent'] },
  ],
  sdk: ['pushArtifact', 'setSolutionVersion', 'addSolutionComponent', 'setAppTheme', 'createWebResource', 'updateWebResource'],
  sends: ['^(POST|PATCH|PUT|DELETE) '],
  // engine/compat/ is gone (its modules are in engine/transport/), but every recording carries this list as it was recorded, so the
  // prefix stays: it matches nothing now, and taking it out would change every recording that names it.
  transport: ['engine/transport/', 'engine/compat/', 'scripts/host/publication-barrier.js', 'scripts/host/managed-feature-contract.js'],
});

// The page scenarios' witnesses: REACH_WITNESS's, and the page backend's own producers — the create, update and read of what
// host/genpage-sdk.js makeGenpageSdk returns and its environment-wide page list, each entered synchronously by its caller (the build's
// createPage, its pages phase, the inline verify's existence read), so the scope names both — and the SDK's page publishes and reads, which the backend makes through the same
// factory. Apart from REACH_WITNESS, so the recordings that opt into that one record exactly as before.
const PAGE_WITNESS = Object.freeze({
  ...REACH_WITNESS,
  modules: [...REACH_WITNESS.modules, { file: 'scripts/host/genpage-sdk.js', exports: [{ name: 'makeGenpageSdk', returns: ['create', 'update', 'read', 'enumerateEnv'] }] }],
  sdk: [...REACH_WITNESS.sdk, 'publishArtifact', 'fetchArtifact'],
});

module.exports = { ENVIRONMENT, ORG_ID_PREFIX, APPSETTING_TYPE, REACH_WITNESS, PAGE_WITNESS, answerWith, answeredHere, setupSpec, spec, jsonAnswer, odataError, lost, cutAfterHeaders, makeOrg, priorStubs };
