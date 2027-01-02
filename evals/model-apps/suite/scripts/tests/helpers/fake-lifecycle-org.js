'use strict';
// A STATEFUL fake Dataverse that a whole App Spec lifecycle runs against — build, rebuild, download, verify and teardown — over the
// plugin's own az-token HTTP client and the REAL vendored SDK, so a test asserts on what reached the wire and on what the environment
// is left holding, never on which SDK method a mock saw:
//
//   const org = createLifecycleOrg();
//   const client = createAzHttpClient(org.origin, { getToken: () => TOKEN, request: org.request, sleep: async () => {} });
//
// What it holds, and the platform rules it keeps:
//
//   records    one store per entity set (`solutions`, `savedqueries`, `systemforms`, `appmodules`, `webresourceset`, `roles`, `workflows`,
//              …, and the entity set of every table the build creates, for sample data). Every row carries a row version: its
//              `@odata.etag` is `W/"<n>"`, every write moves it, and a conditional write (`If-Match`) on another version answers 412.
//              A view, form, chart, dashboard, app module and site map is a SOLUTION-AWARE row with two layers: the SAVED one, which
//              every write changes and which `RetrieveUnpublished` / `RetrieveUnpublishedMultiple` read (`componentstate` 1 while it
//              holds a change no publish has copied, 0 once one has), and the PUBLISHED one, which a plain read of the COLLECTION
//              normally answers and which a `PublishXml` that names the row — or its table, or its app — copies the saved one to.
//              A view, a chart and a site map are published by their create: with no publish sent, a plain read by id and a plain filtered
//              list both find the row at once, with `componentstate` 0, also on a table that was never published (live-verified on
//              2026-12-27, five kinds created directly over the Web API; a saved edit of a row already published was not measured). Of
//              the layered kinds only an app module stays hidden until its first publish. A form of a table (systemforms of any type but 0; live-verified for a Main form,
//              type 2, on 9.2.26115.1, and modelled alike for the other types, which this fake stores the same way) is not:
//                - a create publishes its identity, its token and `publishedon` with each tab's and section's caption BLANK
//                  (platform-labels.js withBlankContainerCaptions): the plain reads, by id and listed, find it at once, at its token, with
//                  `componentstate` 0, and its captions stay blank until a PublishXml that names its table (`<entities>`) or a
//                  PublishAllXml. A saved edit inside that window leaves the blank layer as it is (modelled, not measured);
//                - a saved-only PATCH leaves the published layer and its token as they were: both plain reads answer them;
//                - a PATCH's `If-Match` is checked against its PLAIN read's token, the published one (live-verified): that token is
//                  accepted (with `return=representation` the answer's etag is that token too) and the write lands in the saved
//                  layer; the saved token once the layers have split, or a stale one, answers 412 and nothing changes. Before the
//                  first saved edit the tokens are one. The older model checks the saved token, which its plain read answers;
//                - the plain read's token moves only when a publish takes a pending saved edit live (a table publish, or an app's
//                  publish of an app that holds the form): both reads then answer one NEW token and the earlier one is stale. The
//                  first table publish after the create, a publish with nothing pending, and saved edits leave it (live-verified);
//                - an app's PublishXml (`<appmodules>`) publishes NO content of a form the app holds: with a saved edit pending it
//                  moves the token to one NEW value on both layers (`componentstate` 0) and `publishedon` on both, the plain read
//                  still answering the OLD content; with none pending it changes nothing (modelled as for a dashboard). So equal
//                  tokens do not prove a form's content is published. `formCreateUnpublished: true` keeps the older model, in
//                  which a create published nothing and an app's publish left a form alone.
//              Standard dashboards (systemforms type 0) follow their own rules, each live-verified
//              on the reads by id and on the collection reads (9.2.26115.1: a plain read by id or by name answers the
//              published token P and content, RetrieveUnpublishedMultiple the saved token S and content):
//                - a create publishes the identity and the token: right after the POST both reads answer one version. Its
//                  captions may read blank on the plain read for a period (9.2.26115.1; never seen on 9.2.26102.148), token
//                  unchanged. By default this fake models that window at its worst (platform-labels.js
//                  CREATE_PUBLISHES_DASHBOARD_CAPTIONS): blank until the dashboard's own publish or its next saved-only PATCH,
//                  which makes the plain read the created content in full, its token unmoved (modelled); no later saved edit
//                  changes it until a publish. `createPublishesDashboardCaptions: true` is the case without a window, and
//                  `dashboardCaptionWindowReads: n` closes the window by itself after n plain reads of the row by id;
//                - a PATCH's `If-Match` is checked against the PUBLISHED token: the saved one or a stale one answers 412,
//                  `If-None-Match: *` 400, and nothing changes (9.2.26115.1); no GET answers 304;
//                - a saved-only PATCH leaves the published layer as it was: a plain read answers the OLD content and its unmoved
//                  token; RetrieveUnpublished the new content, a new token, `componentstate` 1;
//                - a PublishXml that names the dashboard (`<dashboards>`) copies the saved layer: both reads new, one token;
//                - an app's PublishXml (`<appmodules>`) changes nothing of a dashboard the app holds with no saved edit
//                  pending; with one pending it publishes the saved FormXML's non-label changes but not its caption text
//                  (platform-labels.js withLabelTextOf) and moves its version, so that both reads answer one NEW token (and
//                  `componentstate` 0) while their captions still differ.
//              Of the PublishXml forms compared live, only `<dashboards>` copies a dashboard (one that names no row, or a form of a
//              table, answers 204 and changes nothing); PublishAllXml (not measured) is modelled as publishing every row.
//              A type-0 row seeded never-published (`seedRow`) stands for another creation path: its identity is still found
//              by the plain reads, in its saved layer.
//   metadata   tables, columns, keys, relationships and global option sets (helpers/fake-lifecycle-metadata.js). Creating a table makes
//              what the platform makes with it: the system columns, the default views ("Active <plural>", "Inactive <plural>",
//              Quick Find, Advanced Find, Lookup and Associated) and the Main form "Information". Deleting it removes them, its rows and
//              its solution components.
//   solution   `solutions`, `publishers` and `solutioncomponents`: a component created with the `MSCRM.SolutionUniqueName` header or
//              added with AddSolutionComponent is a row of that solution; a view, form or chart of a table the solution holds with all
//              its subcomponents has no row of its own (helpers/fake-dataverse.js says why).
//   pages      the generative pages (`uxagentprojects`, their files and conversation), held by the stateful page fake the SDK's own
//              tests drive (helpers/fake-genpage-server.js), which takes their writes, a file's bytes and a `PublishXml`; their reads
//              are answered here from its state, so every query option a read carries is applied (pageRows, answerPageRead).
//   configuration  only in an org made with `{ configuration: true }`: environment variable definitions and values, connection
//              references and Custom APIs with their parameters and properties (CONFIGURATION_TABLES), each created as a deep insert
//              may send it and read back with the `$expand` of its child collection.
//
// The platform rules it keeps, and where each comes from. MEASURED or DOCUMENTED (the plugin's code or another fake records it):
//   - a read BY ID answers the saved row with its current token (the SDK reads a form it just created that way), except an app module,
//     whose read by id is its published projection — a draft app answers 404 (helpers/fake-apps-org.js) — and a type-0 dashboard with
//     a published layer, and a form of a table with one, whose read by id is that layer (live-verified; see `records` above);
//   - a site map is in the plain reads from its create on, and RetrieveUnpublished of one is refused (live-verified; createRow);
//   - an app never published is in the saved layer alone, and its unique name is taken all the same: a second app of that name is refused
//     (live-verified; createRow);
//   - a publish rotates the token of every row it names, changed or not (helpers/fake-dataverse.js, helpers/fake-genpage-server.js), but not, with
//     `siteMapKeepsToken: true`, of a site map with no saved edit pending, which its app's publish ships (live-verified; publishRow);
//   - one default form per table and form type: making one the default takes the flag off the other;
//   - an N:N link that exists is refused as a duplicate; an app's settings, and a role's grants, go with it when it is deleted;
//   - a File or Image column is `AttributeType: "Virtual"` with `AttributeTypeName` FileType / ImageType (Microsoft Learn); an Image
//     column is `AttributeOf` its `<name>id` and logical, and a table's first Image column becomes its primary image whatever the create
//     sent (MEASURED on a live environment; helpers/fake-lifecycle-metadata.js has the whole shape);
//   - a Money column's `<name>_base` twin has no AttributeOf, is not logical, is custom, and is told apart only by `IsBaseCurrency`
//     (live-measured, pinned in download-model-app.test.js);
//   - integer columns the SDK sends as text (`type: "0"`) are stored as numbers.
//   - a write under `Prefer: return=representation` answers the row it wrote. By default the answer also carries `OData-EntityId`
//     and an `ETag` header (what the recordings made before it was measured hold); the option `serviceRepresentation: true` answers
//     as the service does instead — 201 (create) or 200 (update) with `Preference-Applied: return=representation`, the row under
//     its `@odata.context` and `@odata.etag`, NO `OData-EntityId`, and an `ETag` header on the update only — and a `$batch` change
//     set's parts carry those headers and that row, with the HTTP reason phrases (the live-captured shapes of
//     helpers/managed-batch.js; https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/create-entity-web-api#create-with-data-returned
//     and …/update-delete-entities-using-web-api#update-with-data-returned). A 204 answer, without the preference, is unchanged.
// ASSUMED, because nothing measured says otherwise (a LIVE CHECK can settle each one):
//   - the Main form the platform makes for a new table has no form order (no `<DisplayConditions>`);
//   - a duplicate status reason value or key name is refused with words that say "already exists" (the plugin matches on them);
//   - the environment does not expose the business-rule designer's preview members (CreateProcessWithWfomJson), so the build skips
//     business rules as it documents; their success path is not modelled.
//
// Anything it does not model is answered 501 AND recorded in `org.unexpected`, naming the request: a test asserts the list is empty,
// so a new read or write shows up as a loud failure in the test that first sends it — never as a silent empty answer that the code
// under test might read as "nothing there". For a READ that holds before a single row or definition is looked at: the whole path, every
// query option, every column or property it names (in `$select`, `$filter`, `$orderby`, `$expand`), every navigation, cast and filter
// function, every record key (a row is addressed by its id) and every function argument is checked against an explicit schema
// (RECORD_SCHEMA below; the metadata read contract in fake-lifecycle-metadata.js), so a read over an empty collection is refused exactly
// as one over a full one — and every option a read is allowed to carry is APPLIED to the answer, never accepted and ignored.
// fake-lifecycle-org-contract.test.js pins that boundary, and the values and row counts the accepted reads answer.
//
// What a test compares: `inventory()` names what exists (identities: create/delete), `contents()` what each artifact holds (saved and
// published layers, whole definitions, page files) — the proof that a command left everything it did not make as it found it.
//
// Every request is recorded, in order, in `org.requests` as `{ method, path, body, headers, status }` with the path below the API root,
// decoded, query included, and the HTTP status it was answered with; a `$batch` also carries its `operations` (each `{ method, path,
// body, headers }`), which run atomically.
const { randomUUID } = require('node:crypto');
const { compileFilter, describeFilter, evaluateFilter } = require('./odata-filter.js');
const { createMetadataStore } = require('./fake-lifecycle-metadata.js');
const { withBlankCaptions, withBlankContainerCaptions, withLabelTextOf, CREATE_PUBLISHES_DASHBOARD_CAPTIONS } = require('./platform-labels.js');
const { FakeGenPageServer, API: PAGE_API, sqlGuidOrder } = require('./fake-genpage-server.js');
const { declareRoutes, firstResource } = require('./fake-routes.js');
const { dependentsOf } = require('./fake-lifecycle-dependents.js');

const API_ROOT = /^\/api\/data\/v9\.\d/;
const GUID_TEXT = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const lc = (value) => String(value == null ? '' : value).toLowerCase();
const bare = (id) => lc(id).replace(/[{}]/g, '');

// The system tables whose rows the lifecycle reads or writes, by logical name: entity set, primary id and name columns, object type
// code, the solution component type, and — for a solution-aware row with two layers — the column that names its table.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/about-entity-reference
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/solutioncomponent#componenttype-choicesoptions
const SYSTEM_TABLES = {
  solution: { set: 'solutions', id: 'solutionid', name: 'uniquename', otc: 7100 },
  publisher: { set: 'publishers', id: 'publisherid', name: 'uniquename', otc: 7101 },
  solutioncomponent: { set: 'solutioncomponents', id: 'solutioncomponentid', name: null, otc: 7103 },
  savedquery: { set: 'savedqueries', id: 'savedqueryid', name: 'name', otc: 1039, layered: true, tableColumn: 'returnedtypecode', componentType: 26 },
  systemform: { set: 'systemforms', id: 'formid', name: 'name', otc: 1030, layered: true, tableColumn: 'objecttypecode', componentType: 60 },
  savedqueryvisualization: { set: 'savedqueryvisualizations', id: 'savedqueryvisualizationid', name: 'name', otc: 1111, layered: true, tableColumn: 'primaryentitytypecode', componentType: 59 },
  appmodule: { set: 'appmodules', id: 'appmoduleid', name: 'name', otc: 9006, layered: true, componentType: 80 },
  appmodulecomponent: { set: 'appmodulecomponents', id: 'appmodulecomponentid', name: null, otc: 9007 },
  sitemap: { set: 'sitemaps', id: 'sitemapid', name: 'sitemapname', otc: 4709, layered: true, componentType: 62 },
  webresource: { set: 'webresourceset', id: 'webresourceid', name: 'name', otc: 9333, componentType: 61 },
  workflow: { set: 'workflows', id: 'workflowid', name: 'name', otc: 4703, componentType: 29 },
  appaction: { set: 'appactions', id: 'appactionid', name: 'name', otc: 10129 },
  // Its rows only, without a definition: one would take ids of the seeded stream, which recordings name.
  controlconfiguration: { set: 'controlconfigurations', id: 'controlconfigurationid', name: 'name', otc: 10130, rowsOnly: true },
  role: { set: 'roles', id: 'roleid', name: 'name', otc: 1036, componentType: 20 },
  roleprivileges: { set: 'roleprivilegescollection', id: 'roleprivilegeid', name: null, otc: 1037 },
  privilege: { set: 'privileges', id: 'privilegeid', name: 'name', otc: 1023 },
  businessunit: { set: 'businessunits', id: 'businessunitid', name: 'name', otc: 10 },
  systemuser: { set: 'systemusers', id: 'systemuserid', name: 'fullname', otc: 8 },
  team: { set: 'teams', id: 'teamid', name: 'name', otc: 9 },
  organization: { set: 'organizations', id: 'organizationid', name: 'name', otc: 1019 },
  settingdefinition: { set: 'settingdefinitions', id: 'settingdefinitionid', name: 'uniquename', otc: 10050 },
  appsetting: { set: 'appsettings', id: 'appsettingid', name: 'uniquename', otc: 10051, layered: true },
  organizationsetting: { set: 'organizationsettings', id: 'organizationsettingid', name: 'uniquename', otc: 10052 },
  uxagentproject: { set: 'uxagentprojects', id: 'uxagentprojectid', name: 'name', otc: 10200, pages: true },
  uxagentprojectfile: { set: 'uxagentprojectfiles', id: 'uxagentprojectfileid', name: 'filename', otc: 10201, pages: true },
  agentconversationmessage: { set: 'agentconversationmessages', id: 'agentconversationmessageid', name: null, otc: 10202, pages: true },
  // The two stock tables a Customer column points at.
  account: { set: 'accounts', id: 'accountid', name: 'name', otc: 1, stock: true },
  contact: { set: 'contacts', id: 'contactid', name: 'fullname', otc: 2, stock: true },
};
// Column security, modelled only for an org made with `{ fieldSecurity: true }` (a test that seeds profiles): a field security profile,
// its column permissions, and — as N:N links in `associations` — the users and teams it is given to (systemuserprofiles_association,
// teamprofiles_association). Their READS follow the read contract below; nothing writes them here, so any write to them is answered
// 501 and recorded in `unexpected`, as every unmodelled request is. Without the option they are not tables of the org at all.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/fieldsecurityprofile
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/fieldpermission
const FIELD_SECURITY_TABLES = {
  fieldsecurityprofile: { set: 'fieldsecurityprofiles', id: 'fieldsecurityprofileid', name: 'name', otc: 9020, componentType: 70 },
  fieldpermission: { set: 'fieldpermissions', id: 'fieldpermissionid', name: null, otc: 9019 },
};
// Protected configuration, modelled only for an org made with `{ configuration: true }` (a test that builds and downloads it): environment
// variable definitions and their values, connection references, and Custom APIs with their request parameters and response properties
// (and the definitions, not the rows, of the duplicate rule tables).
// A definition, a reference and a Custom API created with the solution header join that solution (an environment variable definition
// as type 380, the other two as their table's ObjectTypeCode, which is what a current environment lists them under); a value never
// joins one, and a Custom API's parameters and properties created inside it do not either — the build adds each with
// AddSolutionComponent (helpers/fake-config-org.js keeps the same rules, and says where each comes from). A Custom API's children
// arrive in its create as a deep insert, and a read may `$expand` a definition's values or a Custom API's children.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/environmentvariabledefinition
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/connectionreference
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/custom-api-tables
const CONFIGURATION_TABLES = {
  environmentvariabledefinition: { set: 'environmentvariabledefinitions', id: 'environmentvariabledefinitionid', name: 'schemaname', otc: 380, componentType: 380 },
  environmentvariablevalue: { set: 'environmentvariablevalues', id: 'environmentvariablevalueid', name: null, otc: 381 },
  connectionreference: { set: 'connectionreferences', id: 'connectionreferenceid', name: 'connectionreferencelogicalname', otc: 10132, componentType: 10132 },
  customapi: { set: 'customapis', id: 'customapiid', name: 'uniquename', otc: 10133, componentType: 10133 },
  customapirequestparameter: { set: 'customapirequestparameters', id: 'customapirequestparameterid', name: 'uniquename', otc: 10134 },
  customapiresponseproperty: { set: 'customapiresponseproperties', id: 'customapiresponsepropertyid', name: 'uniquename', otc: 10135 },
  // Definitions only: the build reads the ObjectTypeCode of every table protected configuration may add to a solution, duplicate rules
  // included, before its first write. No test of this org declares a duplicate rule, so their rows are not modelled.
  duplicaterule: { set: 'duplicaterules', id: 'duplicateruleid', name: 'name', otc: 4414 },
  duplicaterulecondition: { set: 'duplicateruleconditions', id: 'duplicateruleconditionid', name: null, otc: 4416 },
};
const PAGE_PATH = /^\/(uxagentprojects|uxagentprojectfiles|agentconversationmessages)\b/;
// The first resources this org answers (helpers/fake-routes.js), checked before any route pattern: its actions and functions, the
// metadata sets (fake-lifecycle-metadata.js `handle`), `$batch`, and the entity set of every table it models: the system tables above
// and the two whose definitions alone it holds. A table a run creates is served as its state now holds it (`held`, per request). Any
// other first resource is refused as unmodelled (501, recorded in `unexpected`, with the row fallback's message), whatever a pattern below
// would match.
// `privilegeobjecttypecodeses` is declared UNSERVED: it is answered 404, as a live environment answers it (see `dispatch`).
const ROUTES = declareRoutes({
  served: ['WhoAmI', 'RetrieveProvisionedLanguages', 'RetrieveAvailableLanguages', 'PublishXml', 'PublishAllXml', 'AddSolutionComponent', 'AddAppComponents',
    'RemoveAppComponents', 'InsertStatusValue', 'InsertOptionValue', 'SaveSettingValue', 'RetrieveSetting', '$batch', 'RetrieveDependenciesForDelete', 'RetrieveTotalRecordCount',
    'CreateCustomerRelationships', 'EntityDefinitions', 'RelationshipDefinitions', 'GlobalOptionSetDefinitions',
    ...[SYSTEM_TABLES, FIELD_SECURITY_TABLES, CONFIGURATION_TABLES].flatMap((tables) => Object.values(tables).map((t) => t.set)), 'fileattachments', 'imagedescriptors'],
  unserved: ['privilegeobjecttypecodeses'],
});

// THE READ CONTRACT of the record half: the columns a read may name, per system table, EXPLICITLY — `fields` the platform always fills
// (the fake fills them too, and a row without one is the fake's own modelling gap, refused loudly), `nullable` the ones a row may leave
// empty (answered `null`). A lookup is its `_<name>_value` column; `lookups` names the table a lookup points at (a filter may follow it
// to that row's key, `parentrootroleid/roleid`), `navigations` the collection-valued navigations a read may follow (`$filter` lambdas,
// `/<set>(<id>)/<navigation>`), `expands` the lookups `$expand` may embed. A table the build creates — and the two stock tables a
// Customer column points at — takes its columns from its own definition instead (schemaOfTable). Every read is checked against this
// BEFORE any row is looked at: an unknown column, option, navigation or path is answered 501 and recorded in `org.unexpected`, so an
// empty collection can never stand in for "nothing there" when the read was never modelled.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/about-entity-reference
const AUDIT = ['createdon', 'modifiedon', 'versionnumber'];
const RECORD_SCHEMA = {
  solution: { fields: ['solutionid', 'uniquename', 'friendlyname', 'version', 'ismanaged', 'isvisible', '_publisherid_value', ...AUDIT], nullable: ['description'], lookups: { publisherid: 'publishers' }, expands: { publisherid: 'publishers' } },
  publisher: { fields: ['publisherid', 'uniquename', 'friendlyname', 'customizationprefix', 'customizationoptionvalueprefix', ...AUDIT], nullable: ['description'] },
  solutioncomponent: { fields: ['solutioncomponentid', '_solutionid_value', 'objectid', 'componenttype', ...AUDIT], nullable: ['rootcomponentbehavior'], lookups: { solutionid: 'solutions' }, expands: { solutionid: 'solutions' } },
  savedquery: { fields: ['savedqueryid', 'name', 'returnedtypecode', 'querytype', 'isdefault', 'isquickfindquery', 'isprivate', 'fetchxml', 'layoutxml', 'statecode', 'statuscode', 'ismanaged', 'iscustomizable', 'canbedeleted', 'componentstate', ...AUDIT], nullable: ['description'] },
  systemform: { fields: ['formid', 'formidunique', 'name', 'objecttypecode', 'type', 'formxml', 'isdefault', 'formactivationstate', 'ismanaged', 'iscustomizable', 'canbedeleted', 'componentstate', ...AUDIT], nullable: ['description', 'formpresentation', 'istabletenabled', 'uniquename', 'publishedon'] },
  savedqueryvisualization: { fields: ['savedqueryvisualizationid', 'name', 'primaryentitytypecode', 'datadescription', 'presentationdescription', 'isdefault', 'ismanaged', 'iscustomizable', 'canbedeleted', 'componentstate', ...AUDIT], nullable: ['description', 'charttype', 'type'] },
  appmodule: { fields: ['appmoduleid', 'appmoduleidunique', 'name', 'uniquename', 'clienttype', 'ismanaged', 'statecode', 'statuscode', 'componentstate', ...AUDIT], nullable: ['description', 'aiappdescription', 'webresourceid', 'formfactor', 'navigationtype', '_modifiedby_value'], navigations: { appmoduleroles_association: 'roles' } },
  appmodulecomponent: { fields: ['appmodulecomponentid', '_appmoduleidunique_value', 'objectid', 'componenttype', 'rootcomponentbehavior', ...AUDIT], nullable: [] },
  sitemap: { fields: ['sitemapid', 'sitemapidunique', 'sitemapname', 'sitemapnameunique', 'sitemapxml', 'ismanaged', 'componentstate', ...AUDIT], nullable: ['_modifiedby_value'] },
  webresource: { fields: ['webresourceid', 'name', 'displayname', 'webresourcetype', 'content', 'ismanaged', 'iscustomizable', 'canbedeleted', ...AUDIT], nullable: ['description'] },
  workflow: { fields: ['workflowid', 'name', 'category', 'type', 'primaryentity', 'statecode', 'statuscode', 'ismanaged', ...AUDIT], nullable: ['description', 'uniquename', 'xaml', 'clientdata', 'businessprocesstype', 'processorder', 'mode', 'scope'] },
  controlconfiguration: { fields: ['controlconfigurationid', 'name', 'uniquename', 'entitylogicalname', ...AUDIT], nullable: ['metadatajson', '_attribute_value'] },
  appaction: { fields: ['appactionid', 'name', 'uniquename', 'context', 'contextvalue', 'location', 'type', 'ismanaged', 'statecode', 'statuscode', ...AUDIT], nullable: ['buttonlabeltext', 'sequence', 'onclickeventtype', 'onclickeventjavascriptfunctionname', 'onclickeventjavascriptparameters', 'grouptitle', 'isgrouptitlehidden', '_contextentity_value', '_parentappactionid_value', '_onclickeventjavascriptwebresourceid_value', '_iconwebresourceid_value', '_appmoduleid_value'], lookups: { parentappactionid: 'appactions' }, expands: { OnClickEventJavaScriptWebResourceId: 'webresourceset', IconWebResourceId: 'webresourceset' } },
  role: { fields: ['roleid', 'name', '_businessunitid_value', '_parentrootroleid_value', 'ismanaged', 'iscustomizable', '_createdby_value', '_modifiedby_value', ...AUDIT], nullable: ['description', '_parentroleid_value', '_roletemplateid_value'], lookups: { businessunitid: 'businessunits', parentrootroleid: 'roles', parentroleid: 'roles' }, navigations: { appmoduleroles_association: 'appmodules' } },
  roleprivileges: { fields: ['roleprivilegeid', 'roleid', 'privilegeid', 'privilegedepthmask', ...AUDIT], nullable: [] },
  privilege: { fields: ['privilegeid', 'name', 'accessright', 'canbebasic', 'canbelocal', 'canbedeep', 'canbeglobal', ...AUDIT], nullable: [] },
  businessunit: { fields: ['businessunitid', 'name', ...AUDIT], nullable: ['_parentbusinessunitid_value'], lookups: { parentbusinessunitid: 'businessunits' } },
  systemuser: { fields: ['systemuserid', 'fullname', 'domainname', '_businessunitid_value', ...AUDIT], nullable: [], lookups: { businessunitid: 'businessunits' }, navigations: { systemuserroles_association: 'roles' } },
  team: { fields: ['teamid', 'name', ...AUDIT], nullable: ['_businessunitid_value'], lookups: { businessunitid: 'businessunits' }, navigations: { teamroles_association: 'roles' } },
  organization: { fields: ['organizationid', 'name', 'languagecode', ...AUDIT], nullable: [] },
  settingdefinition: { fields: ['settingdefinitionid', 'uniquename', 'displayname', 'datatype', 'defaultvalue', 'isoverridable', 'overridablelevel', ...AUDIT], nullable: [] },
  appsetting: { fields: ['appsettingid', '_parentappmoduleid_value', '_settingdefinitionid_value', 'value', 'componentstate', ...AUDIT], nullable: ['uniquename'], lookups: { parentappmoduleid: 'appmodules', settingdefinitionid: 'settingdefinitions' } },
  organizationsetting: { fields: ['organizationsettingid', '_settingdefinitionid_value', 'value', 'uniquename', ...AUDIT], nullable: [], lookups: { settingdefinitionid: 'settingdefinitions' } },
  // Reachable only in an org made with `{ fieldSecurity: true }` (FIELD_SECURITY_TABLES).
  fieldsecurityprofile: { fields: ['fieldsecurityprofileid', 'name', 'ismanaged', ...AUDIT], nullable: ['description'] },
  fieldpermission: { fields: ['fieldpermissionid', '_fieldsecurityprofileid_value', 'entityname', 'attributelogicalname', 'canread', 'cancreate', 'canupdate', ...AUDIT], nullable: ['canreadunmasked'], lookups: { fieldsecurityprofileid: 'fieldsecurityprofiles' } },
  // Reachable only in an org made with `{ configuration: true }` (CONFIGURATION_TABLES). Every column a definition may leave empty is
  // nullable: the build sets only what the spec declares. `collections` are the collection-valued navigations `$expand` may embed and a
  // create may carry as a deep insert: the child set and the lookup on the child that points back.
  environmentvariabledefinition: {
    fields: ['environmentvariabledefinitionid', 'schemaname', 'type', 'isrequired', ...AUDIT],
    nullable: ['displayname', 'description', 'defaultvalue', 'valueschema', 'apiid', 'connectorid', 'parameterkey', '_parentdefinitionid_value', 'secretstore', 'hint', 'learnmoreurl', 'inputcontrolconfig', 'ismanaged', 'statecode', 'statuscode'],
    lookups: { parentdefinitionid: 'environmentvariabledefinitions' },
    collections: { environmentvariabledefinition_environmentvariablevalue: { set: 'environmentvariablevalues', fk: '_environmentvariabledefinitionid_value' } },
  },
  environmentvariablevalue: { fields: ['environmentvariablevalueid', '_environmentvariabledefinitionid_value', ...AUDIT], nullable: ['value', 'schemaname', 'ismanaged', 'statecode', 'statuscode'], lookups: { environmentvariabledefinitionid: 'environmentvariabledefinitions' } },
  connectionreference: {
    fields: ['connectionreferenceid', 'connectionreferencelogicalname', ...AUDIT],
    nullable: ['connectionreferencedisplayname', 'description', 'connectorid', '_customconnectorid_value', 'connectionid', 'connectionparametersconfig', 'connectionparametersetconfig', 'promptingbehavior', 'ismanaged', 'statecode', 'statuscode'],
  },
  customapi: {
    fields: ['customapiid', 'uniquename', ...AUDIT],
    nullable: ['name', 'displayname', 'description', 'bindingtype', 'boundentitylogicalname', 'isfunction', 'isprivate', 'allowedcustomprocessingsteptype', 'workflowsdkstepenabled', 'executeprivilegename', '_plugintypeid_value', 'ismanaged', 'statecode', 'statuscode'],
    collections: {
      CustomAPIRequestParameters: { set: 'customapirequestparameters', fk: '_customapiid_value' },
      CustomAPIResponseProperties: { set: 'customapiresponseproperties', fk: '_customapiid_value' },
    },
  },
  customapirequestparameter: { fields: ['customapirequestparameterid', 'uniquename', '_customapiid_value', ...AUDIT], nullable: ['name', 'displayname', 'description', 'type', 'logicalentityname', 'isoptional', 'ismanaged'], lookups: { customapiid: 'customapis' } },
  customapiresponseproperty: { fields: ['customapiresponsepropertyid', 'uniquename', '_customapiid_value', ...AUDIT], nullable: ['name', 'displayname', 'description', 'type', 'logicalentityname', 'ismanaged'], lookups: { customapiid: 'customapis' } },
  // The page tables are answered by the page fake (helpers/fake-genpage-server.js); their reads are checked here before it sees them.
  uxagentproject: { fields: ['uxagentprojectid', 'name', 'versionnumber', 'componentstate'], nullable: ['description', 'createdon', 'modifiedon'] },
  uxagentprojectfile: { fields: ['uxagentprojectfileid', 'filename', 'filetype', '_uxagentprojectid_value', 'versionnumber'], nullable: ['createdon', 'modifiedon'], lookups: { uxagentprojectid: 'uxagentprojects' } },
  agentconversationmessage: { fields: ['agentconversationmessageid', 'message', 'messagesender', '_regardingobjectid_value', 'createdon', 'versionnumber'], nullable: ['messagecontext', 'modifiedon'], lookups: { regardingobjectid: 'uxagentprojects' } },
};
// The query options each kind of read takes.
const READ_OPTIONS = {
  // `$count=true` answers `@odata.count`, every matching row up to 5000, whatever page the answer carries.
  // See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query/count-rows
  collection: ['$select', '$filter', '$orderby', '$top', '$expand', '$count'],
  single: ['$select', '$expand'],
  navigation: ['$select', '$filter', '$orderby', '$top'],
  unpublished: ['$select'],
  unpublishedMany: ['$select', '$filter', '$orderby', '$top'],
  // A create may `$expand` what it deep-inserted (a Custom API answers its new children's ids); expandsOf checks each navigation.
  write: ['$select', '$expand'],
};

// The fixed ids a fresh environment hands out, so a test can name them.
const IDS = {
  organization: '11111111-0000-4000-8000-000000000001',
  businessUnit: '11111111-0000-4000-8000-000000000002',
  user: '11111111-0000-4000-8000-000000000003',
  defaultPublisher: '11111111-0000-4000-8000-000000000004',
  defaultSolution: '11111111-0000-4000-8000-000000000005',
  systemAdministrator: '11111111-0000-4000-8000-000000000006',
  systemCustomizer: '11111111-0000-4000-8000-0000000000c5',
  basicUser: '11111111-0000-4000-8000-000000000007',
  // The SYSTEM user the platform installs the stock roles as: not the caller, so a stock role is never the caller's own.
  system: '11111111-0000-4000-8000-000000000008',
};

// What the platform itself puts into every new role, each at organization depth (mask 8), and which of them it leaves there when a
// replacement does not name them. Measured on a live environment (December 2026, root business unit, roles made with a plain create): the
// nine are there right after the create; after every ReplacePrivilegesRole the four SharePoint ones still are, and everything else that was
// not named is gone (the five plug-in ones, a Note or Account read added in between). fake-lifecycle-role-privileges.test.js holds this.
const SERVICE_ROLE_PRIVILEGES = Object.freeze([
  ['prvCreateSharePointData', true], ['prvReadSharePointData', true], ['prvReadSharePointDocument', true], ['prvWriteSharePointData', true],
  ['prvReadPluginAssembly', false], ['prvReadPluginType', false], ['prvReadSdkMessage', false], ['prvReadSdkMessageProcessingStep', false], ['prvReadSdkMessageProcessingStepImage', false],
].map(([name, kept], i) => Object.freeze({ id: `5e5b1ce0-0000-4000-8000-${String(i + 1).padStart(12, '0')}`, name, kept })));
const KEPT_BY_SERVICE = new Set(SERVICE_ROLE_PRIVILEGES.filter((p) => p.kept).map((p) => p.id));

class Unmodelled extends Error {}

function createLifecycleOrg(options = {}) {
  const origin = options.origin || 'https://contoso.crm.dynamics.com';
  const API = `${origin}/api/data/v9.0`;
  const baseLanguage = options.baseLanguage || 1033;
  const requests = [];
  const unexpected = [];
  let rowVersion = 5000;
  const nextVersion = () => { rowVersion += 1; return rowVersion; };
  // The solution's creation record (engine/build/writer/creation-record.js) is told by its set and its name (sample rows have version 8 UUIDs too). It takes no id and no version from the sequences
  // the other rows are numbered by, so what a later command reads and writes here is, to the byte, what it was without the record. What a teardown or a download does
  // about the record itself, creation-record-real-bundle.test.js holds: `inventory()`, `contents()` and `find()` leave it to `creationRecords()`.
  const creationRecordIds = new Set();
  const isCreationRecord = (id) => creationRecordIds.has(lc(id));
  let recordVersion = 900000;
  const versionOf = (id) => { if (!isCreationRecord(id)) return nextVersion(); recordVersion += 1; return recordVersion; };
  // Answers. The transport the plugin's client takes answers `{ statusCode, headers, body }` with the body as TEXT.
  const json = (statusCode, body, headers = {}) => ({ statusCode, headers: { 'content-type': 'application/json; odata.metadata=minimal', 'odata-version': '4.0', ...headers }, body: body === undefined ? '' : JSON.stringify(body) });
  const noContent = (headers = {}) => ({ statusCode: 204, headers: { 'odata-version': '4.0', ...headers }, body: '' });
  const failure = (statusCode, code, message) => json(statusCode, { error: { code, message } });
  // The service's representation answer (see the header, `serviceRepresentation`): the row under its `@odata.context`, which names
  // the set and what the write selected and expanded, e.g. `<api>/$metadata#customapis(customapiid)/$entity`.
  const serviceRepresentation = !!options.serviceRepresentation;
  const contextOf = (set, query, expands) => {
    const names = [...(query.$select ? listOf(query.$select) : []), ...expands.map((e) => `${e.name}(${e.opts.$select !== undefined ? listOf(e.opts.$select).join(',') : ''})`)];
    return `${API}/$metadata#${set}${names.length ? `(${names.join(',')})` : ''}/$entity`;
  };
  const represented = (statusCode, set, query, expands, body, etag) => json(statusCode, { '@odata.context': contextOf(set, query, expands), ...body },
    { ...(etag ? { etag } : {}), 'preference-applied': 'return=representation', 'cache-control': 'no-store' });

  // ---------------------------------------------------------------------------------------------------------------------------
  // Rows. `data` is the saved layer; `published` the published layer of a layered kind (null until a publish copies it).
  const sets = new Map(); // entity set -> Map<id, row>
  const associations = []; // { set, id, nav, toSet, toId }

  const publishes = []; // { entities: [], apps: [], other: [] } per PublishXml, PublishAllXml as { all: true }

  const metadata = createMetadataStore({
    baseLanguage,
    addComponent: (solutionName, component) => addComponentByName(solutionName, component),
    removeComponents: (ids) => removeComponents(ids),
    onTableCreated: (table, solutionName) => tableCreated(table, solutionName),
    onTableDeleted: (table) => tableDeleted(table),
  });

  // The system tables of this org: column security's two only when the test asked for them (FIELD_SECURITY_TABLES).
  const systemTables = { ...SYSTEM_TABLES, ...(options.fieldSecurity ? FIELD_SECURITY_TABLES : {}), ...(options.configuration ? CONFIGURATION_TABLES : {}),
    ...(options.webResourceLayers ? { webresource: { ...SYSTEM_TABLES.webresource, layered: true } } : {}) };
  const tableInfo = (logical) => {
    const system = systemTables[logical];
    if (system) return { logical, ...system };
    const t = metadata.tables.get(logical);
    return t ? { logical, set: t.EntitySetName, id: t.PrimaryIdAttribute, name: t.PrimaryNameAttribute, otc: t.ObjectTypeCode } : null;
  };
  const infoOfSet = (set) => {
    for (const [logical, t] of Object.entries(systemTables)) if (t.set === set) return { logical, ...t };
    for (const t of metadata.tables.values()) if (t.EntitySetName === set) return tableInfo(t.LogicalName);
    return null;
  };
  const rowsOf = (set) => {
    if (!sets.has(set)) sets.set(set, new Map());
    return sets.get(set);
  };
  function insertRow(set, data, { published = false } = {}) {
    const info = infoOfSet(set);
    if (set === 'webresourceset' && /_buildrecord_[0-9a-f]{8}$/.test(data.name)) creationRecordIds.add(bare(data[info.id]));
    const id = bare(data[info.id] || (isCreationRecord(data.objectid) ? `component-of-${data.objectid}` : randomUUID()));
    const version = versionOf(data.objectid || id);
    // Every row carries its creation time; the platform's default views of a table are made together, which is how the SDK tells
    // the generated "Active"/"Inactive" pair from other views (helpers/fake-dataverse.js seedDefaultViews does the same).
    const row = { set, id, data: { createdon: '2026-10-01T00:00:00Z', modifiedon: '2026-10-01T00:00:00Z', ...clone(data), [info.id]: id, versionnumber: version }, version, published: null, publishedVersion: null };
    rowsOf(set).set(id, row);
    if (published) publishRow(row);
    return row;
  }
  // A row of the platform's own making, beside those a request makes: it takes no id and no version from their sequences.
  const placeRow = (set, id, data) => rowsOf(set).set(id, { set, id, data: { createdon: '2026-10-01T00:00:00Z', modifiedon: '2026-10-01T00:00:00Z', ...data, [infoOfSet(set).id]: id, versionnumber: 1 }, version: 1, published: null, publishedVersion: null });
  // A publish copies the saved layer to the published one and MOVES the row's token (measured: the SDK re-baselines the copies it
  // holds after a publish of its own because the platform rotates them; helpers/fake-dataverse.js `publishBumpsVersion`,
  // helpers/fake-genpage-server.js publishProject) — so a copy held across a publish the SDK did not make is stale.
  // A dashboard's `publishedon`, a clock value: set by its create and moved by a publish that has a saved edit to publish (its own, or
  // an app's for the non-label content), on both layers. Live, it stayed put across an app publish with no save pending and across
  // the window after a create closing by itself; whether a publish inside that window moves it is not known (modelled: it does not).
  // A form of a table keeps the same clock: live, its create set it and an app publish over a pending save moved it on both reads;
  // that its table's publish moves it too, when a save is pending, is modelled to match.
  let publishedClock = 0;
  const publishedStamp = () => new Date(Date.UTC(2026, 9, 1, 1) + (publishedClock += 1) * 1000).toISOString().replace('.000Z', 'Z');
  const legacyForms = !!options.formCreateUnpublished;
  const isTableForm = (row) => row.set === 'systemforms' && Number(row.data.type) !== 0;
  function publishRow(row) {
    const info = infoOfSet(row.set);
    if (!info || !info.layered) return;
    if (row.set === 'systemforms' && (Number(row.data.type) === 0 || !legacyForms) && row.publishedVersion !== row.version) row.data.publishedon = publishedStamp();
    // Every row the publish names rotates, changed or not ("it rotates the project's token and EVERY row's", measured for pages; the
    // views and charts of a published table likewise). A form of a table does not: its token moves only when the publish takes a
    // pending saved edit live, to one new value on both reads; the first publish after its create (the creation alone pending) and a
    // publish with nothing pending leave it, though they copy the saved layer (live-verified for a Main form). The older model rotates.
    // `siteMapKeepsToken: true`: a site map with no saved edit pending keeps its token too when its app is published. That is what the service does: after a new app's first publish was
    // accepted, a DELETE of the site map with the token its create answered was 204 (live-verified), which is how a release that takes the app back after a lost publish answer does it.
    // With an edit pending it was not measured, and moves. It is an option because the recordings made before it was measured hold the tokens of the older model.
    const keepsToken = ((isTableForm(row) && !legacyForms) || (options.siteMapKeepsToken === true && row.set === 'sitemaps')) && row.published && row.publishedVersion === row.version;
    // The counter still advances, so every other row's token reads as it did before forms kept theirs (the recorded replays hold them).
    const rotated = versionOf(row.id);
    if (!keepsToken) {
      row.version = rotated;
      row.data.versionnumber = row.version;
    }
    row.published = clone(row.data);
    row.publishedVersion = row.version;
    delete row.createdContent;
  }
  const isLayered = (set) => !!(infoOfSet(set) || {}).layered;

  // ---------------------------------------------------------------------------------------------------------------------------
  // Solution components. A table is held with all its subcomponents (rootcomponentbehavior 0) when the build creates it in the
  // solution; its views, forms and charts then have no row of their own (see the header).
  const solutionByName = (name) => [...rowsOf('solutions').values()].find((row) => lc(row.data.uniquename) === lc(name));
  // A component row, as `solutioncomponents` answers it: `{ solutioncomponentid, _solutionid_value, objectid, componenttype,
  // rootcomponentbehavior }` (`rootcomponentbehavior` 0 Include Subcomponents, 1 Do not include, 2 Shell; null on any other kind).
  const componentRows = () => [...rowsOf('solutioncomponents').values()];
  function addComponent(solutionId, { objectid, componenttype, rootcomponentbehavior = null }) {
    const id = bare(objectid);
    if (componentRows().some((c) => bare(c.data._solutionid_value) === solutionId && bare(c.data.objectid) === id && c.data.componenttype === componenttype)) return;
    if ([26, 59, 60].includes(componenttype)) {
      const owner = ownerTableOf(componenttype, id);
      const table = owner && metadata.tables.get(owner);
      if (table && componentRows().some((c) => bare(c.data._solutionid_value) === solutionId && c.data.componenttype === 1 && bare(c.data.objectid) === bare(table.MetadataId) && c.data.rootcomponentbehavior === 0)) return;
    }
    insertRow('solutioncomponents', { _solutionid_value: solutionId, objectid: id, componenttype, rootcomponentbehavior: componenttype === 1 ? rootcomponentbehavior : null });
  }
  function addComponentByName(solutionName, component) {
    if (!solutionName) return;
    const solution = solutionByName(solutionName);
    if (!solution) throw new Unmodelled(`the solution ${solutionName} named by MSCRM.SolutionUniqueName does not exist`);
    addComponent(solution.id, component);
  }
  // A component that is deleted leaves every solution that held it.
  function removeComponents(ids) {
    const gone = new Set(ids.map(bare));
    for (const c of componentRows()) if (gone.has(bare(c.data.objectid))) rowsOf('solutioncomponents').delete(c.id);
  }
  function ownerTableOf(componenttype, id) {
    const set = { 26: 'savedqueries', 59: 'savedqueryvisualizations', 60: 'systemforms' }[componenttype];
    const row = set && rowsOf(set).get(bare(id));
    return row ? row.data[infoOfSet(set).tableColumn] : null;
  }

  // ---------------------------------------------------------------------------------------------------------------------------
  // What a new table comes with: its default views and its Main form, published, not deletable (views) — as the platform makes them.
  const labelText = (stored) => (stored && stored.UserLocalizedLabel ? stored.UserLocalizedLabel.Label : '');
  const classIds = { text: '{4273EDBD-AC1D-40d3-9FB2-095C621B552D}', lookup: '{270BD3DB-D9AF-4782-9025-509E298DEC0A}' };
  const braced = () => `{${randomUUID()}}`;
  function tableCreated(table) {
    recordPrivileges(table);
    if (table.IsIntersect) return;
    const logical = table.LogicalName;
    const plural = labelText(table.DisplayCollectionName) || logical;
    const primary = table.PrimaryNameAttribute;
    const fetch = (extra = '') => `<fetch version="1.0" mapping="logical"><entity name="${logical}"><attribute name="${primary}" /><attribute name="createdon" /><order attribute="${primary}" descending="false" />${extra}<attribute name="${table.PrimaryIdAttribute}" /></entity></fetch>`;
    const state = (value) => `<filter type="and"><condition attribute="statecode" operator="eq" value="${value}" /></filter>`;
    const layout = `<grid name="resultset" object="${table.ObjectTypeCode}" jump="${primary}" select="1" icon="1" preview="1"><row name="result" id="${table.PrimaryIdAttribute}"><cell name="${primary}" width="300" /><cell name="createdon" width="125" /></row></grid>`;
    const view = (name, querytype, extra = {}) => insertRow('savedqueries', { name, description: '', returnedtypecode: logical, querytype, isdefault: false, isquickfindquery: querytype === 4, iscustomizable: { Value: true, CanBeChanged: true }, canbedeleted: { Value: false, CanBeChanged: false }, isprivate: false, ismanaged: false, fetchxml: fetch(querytype === 0 || querytype === 4 ? state(extra.state || 0) : ''), layoutxml: layout, statecode: 0, statuscode: 1, ...extra.data }, { published: true });
    view(`Active ${plural}`, 0, { data: { isdefault: true } });
    view(`Inactive ${plural}`, 0, { state: 1 });
    view(`Quick Find Active ${plural}`, 4, { data: { isdefault: true } });
    view(`${plural} Advanced Find View`, 1, { data: { isdefault: true } });
    view(`${plural} Lookup View`, 64, { data: { isdefault: true } });
    view(`${plural} Associated View`, 2, { data: { isdefault: true } });
    const cell = (column, text, classid) => `<row><cell id="${braced()}"><labels><label description="${text}" languagecode="${baseLanguage}" /></labels><control id="${column}" classid="${classid}" datafieldname="${column}" /></cell></row>`;
    // The Main form the platform makes has no form order (no `<DisplayConditions>`), so a form the build orders is served before it
    // (engine/contract/form-order.js). Were it to carry `Order="0"`, every build that declares a Main form for a new table would warn that the
    // stock form may open first.
    const formxml = `<form><tabs><tab verticallayout="true" id="${braced()}" IsUserDefined="1"><labels><label description="General" languagecode="${baseLanguage}" /></labels><columns><column width="100%"><sections><section showlabel="false" showbar="false" IsUserDefined="0" id="${braced()}"><labels><label description="General" languagecode="${baseLanguage}" /></labels><rows>${cell(primary, labelText((table.Attributes.get(primary) || {}).DisplayName) || 'Name', classIds.text)}${cell('ownerid', 'Owner', classIds.lookup)}</rows></section></sections></column></columns></tab></tabs></form>`;
    insertRow('systemforms', { name: 'Information', description: 'A form for this entity.', objecttypecode: logical, type: 2, isdefault: true, formactivationstate: 1, formpresentation: 1, ismanaged: false, formidunique: randomUUID(), iscustomizable: { Value: true, CanBeChanged: true }, canbedeleted: { Value: true, CanBeChanged: true }, formxml }, { published: true });
  }
  // Deleting a table takes its rows, views, forms, charts and privileges (and every role's grant of them) with it. A privilege another
  // table lists too (activity tables share theirs) stays, and stays in the roles.
  // ASSUMED, not measured: that a shared privilege and the roles' grants of it outlive one of its tables. The documentation says only that
  // a table's own components are deleted with it.
  function tableDeleted(table) {
    const logical = table.LogicalName;
    const elsewhere = new Set([...metadata.tables.values()].flatMap((t) => (t.Privileges || []).map((p) => bare(p.PrivilegeId))));
    const privilegeIds = new Set((table.Privileges || []).map((p) => bare(p.PrivilegeId)).filter((id) => !elsewhere.has(id)));
    for (const id of privilegeIds) rowsOf('privileges').delete(id);
    for (const [id, row] of [...rowsOf('roleprivilegescollection')]) if (privilegeIds.has(bare(row.data.privilegeid))) rowsOf('roleprivilegescollection').delete(id);
    for (const set of ['savedqueries', 'systemforms', 'savedqueryvisualizations']) {
      const column = infoOfSet(set).tableColumn;
      for (const [id, row] of [...rowsOf(set)]) if (row.data[column] === logical) { rowsOf(set).delete(id); removeComponents([id]); }
    }
    sets.delete(table.EntitySetName);
  }

  // ---------------------------------------------------------------------------------------------------------------------------
  // PublishXml: the rows it names go live. `<entities>` publishes a table's views, forms and charts; `<appmodules>` an app, its site map
  // and its settings; `<sitemaps>` and `<dashboards>` the rows they name. Web resources, option sets and relationships have no second
  // layer here: nothing to copy.
  // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/publishxml
  function publishXml(xml) {
    const names = (outer, inner) => [...String(xml).matchAll(new RegExp(`<${outer}>([\\s\\S]*?)</${outer}>`, 'g'))]
      .flatMap((m) => [...m[1].matchAll(new RegExp(`<${inner}>([^<]+)</${inner}>`, 'g'))].map((x) => x[1].trim()));
    const entities = names('entities', 'entity').map(lc);
    const apps = names('appmodules', 'appmodule').map(bare);
    const sitemaps = names('sitemaps', 'sitemap').map(bare);
    const dashboards = names('dashboards', 'dashboard').map(bare);
    publishes.push({ entities, apps, sitemaps, dashboards, xml: String(xml) });
    for (const set of ['savedqueries', 'systemforms', 'savedqueryvisualizations']) {
      const column = infoOfSet(set).tableColumn;
      for (const row of rowsOf(set).values()) if (entities.includes(lc(row.data[column]))) publishRow(row);
    }
    // A <dashboard> envelope publishes a type-0 dashboard only; one naming a form of a table leaves it alone (not measured). That is
    // the conservative direction for a test: no production path can pass by relying on a dashboard envelope publishing a form.
    for (const id of dashboards) { const row = rowsOf('systemforms').get(id); if (row && Number(row.data.type) === 0) publishRow(row); }
    if (options.webResourceLayers) for (const id of names('webresources', 'webresource').map(bare)) { const row = rowsOf('webresourceset').get(id); if (row) publishRow(row); }
    for (const id of sitemaps) { const row = rowsOf('sitemaps').get(id); if (row) publishRow(row); }
    for (const id of apps) {
      const app = rowsOf('appmodules').get(id);
      if (!app) continue;
      publishRow(app);
      for (const c of appComponentsOf(app)) {
        if (c.data.componenttype === 62) { const sm = rowsOf('sitemaps').get(bare(c.data.objectid)); if (sm) publishRow(sm); }
        // A dashboard the app holds is NOT published by the app's publish (live-verified): with no saved edit pending nothing of it
        // changes; with one pending its non-label FormXML changes are published but not its caption text, and its token moves so that
        // the plain read and RetrieveUnpublished answer the same one, and `componentstate` reads 0, while their captions still differ.
        // Of the PublishXml forms compared live, only a `<dashboards>` publish that names it copies its saved layer (PublishAllXml,
        // not measured, publishes every row: publishAll below).
        if (c.data.componenttype === 60) {
          const form = rowsOf('systemforms').get(bare(c.data.objectid));
          if (form && Number(form.data.type) === 0 && form.published && form.publishedVersion !== form.version) {
            form.version = nextVersion();
            form.data.versionnumber = form.version;
            form.publishedVersion = form.version;
            form.data.publishedon = publishedStamp();
            form.published = { ...form.published, formxml: withLabelTextOf(form.data.formxml, form.published.formxml), publishedon: form.data.publishedon };
          }
          // A form of a table the app holds is not published by it either (live-verified for a Main form): over a saved edit the
          // token moves to one new value on both layers and `publishedon` with it, and the published content stays OLD — the
          // edit measured was a caption, so whether a non-label change would go live, as a dashboard's does, is not known
          // (modelled: nothing does, the stricter reading for a reader that trusts equal tokens).
          if (form && isTableForm(form) && !legacyForms && form.published && form.publishedVersion !== form.version) {
            form.version = nextVersion();
            form.data.versionnumber = form.version;
            form.publishedVersion = form.version;
            form.data.publishedon = publishedStamp();
            form.published = { ...form.published, publishedon: form.data.publishedon };
          }
        }
      }
      for (const s of rowsOf('appsettings').values()) if (bare(s.data._parentappmoduleid_value) === id) publishRow(s);
    }
  }
  function publishAll() {
    publishes.push({ all: true });
    for (const set of sets.keys()) for (const row of rowsOf(set).values()) publishRow(row);
  }
  const appComponentsOf = (app) => [...rowsOf('appmodulecomponents').values()].filter((c) => bare(c.data._appmoduleidunique_value) === bare(app.data.appmoduleidunique));

  // ---------------------------------------------------------------------------------------------------------------------------
  // The read contract (RECORD_SCHEMA above): what a set's rows hold, and the check every read passes before a row is looked at.
  const listOf = (text) => String(text).split(',').map((x) => x.trim()).filter(Boolean);
  // A row is addressed by its id. An alternate-key expression (`/accounts(accountnumber='x')`, `/solutions(Unknown='x')`) or any other
  // text in a key's place is not modelled: it is refused, never resolved as an id that "does not exist" (a 404 would prove an absence
  // nothing measured).
  const GUID_KEY = new RegExp(`^${GUID_TEXT}$`);
  const idOf = (key, where) => {
    if (!GUID_KEY.test(String(key))) throw new Unmodelled(`the key (${key}) on ${where} is not modelled: a row is addressed by its id`);
    return bare(key);
  };
  function schemaOf(set) {
    const info = infoOfSet(set);
    if (!info) throw new Unmodelled(`no table has the entity set ${set}`);
    const explicit = RECORD_SCHEMA[info.logical];
    if (explicit) {
      return { info, fields: new Set(explicit.fields), nullable: new Set(explicit.nullable), lookups: explicit.lookups || {}, navigations: explicit.navigations || {}, expands: explicit.expands || {}, collections: explicit.collections || {} };
    }
    const table = metadata.tables.get(info.logical);
    if (!table) throw new Unmodelled(`the table of ${set} has no definition`);
    return schemaOfTable(table, info);
  }
  // A table's columns come from its own definition: a lookup (a Customer and an Owner too) is read as `_<name>_value`; a companion
  // (`AttributeOf`, e.g. a lookup's `<name>name`) is an annotation, not a column a read selects. What the platform always fills on a
  // row of it: its key, the audit columns, its state and status.
  function schemaOfTable(table, info) {
    const fields = new Set([table.PrimaryIdAttribute, 'createdon', 'modifiedon', 'versionnumber', 'statecode', 'statuscode']);
    const nullable = new Set();
    const lookups = {};
    for (const a of table.Attributes.values()) {
      if (a.AttributeOf) continue;
      const isLookup = ['Lookup', 'Customer', 'Owner'].includes(a.AttributeType);
      const name = isLookup ? `_${a.LogicalName}_value` : a.LogicalName;
      if (isLookup && Array.isArray(a.Targets) && a.Targets.length === 1) {
        const target = tableInfo(a.Targets[0]);
        if (target) lookups[a.LogicalName] = target.set;
      }
      if (!fields.has(name)) nullable.add(name);
    }
    return { info, fields, nullable, lookups, navigations: {}, expands: {}, collections: {} };
  }
  const knows = (schema, name) => schema.fields.has(name) || schema.nullable.has(name);
  // Refuses — before any row is enumerated — a read that names anything the set does not have: an option, a column (in `$select`,
  // `$orderby` or `$filter`), a navigation (a lambda, a path to a lookup's row, an `$expand`), a filter function. The filter is parsed
  // here, once, so an empty collection checks it exactly as a full one does. Answers what the read then needs: the schema, the parsed
  // filter with the columns it reads that the platform always fills, and the expands.
  function checkRead(set, query, kind, where) {
    const schema = schemaOf(set);
    for (const option of Object.keys(query || {})) if (!READ_OPTIONS[kind].includes(option)) throw new Unmodelled(`the query option ${option} is not modelled on ${where}`);
    // A form row has no time it was made: naming the column is refused, in either layer (live-verified).
    const column = (name, clause) => { if (set === 'systemforms' && name === 'createdon') throw Object.assign(new Error('refused'), { refusal: failure(400, '0x80060888', "Could not find a property named 'createdon' on type 'Microsoft.Dynamics.CRM.systemform'.") });
      if (!knows(schema, name)) throw new Unmodelled(`${schema.info.logical} has no column ${name} (${clause} on ${where})`); };
    if (query.$select !== undefined) for (const name of listOf(query.$select)) column(name, '$select');
    if (query.$orderby !== undefined) {
      for (const item of listOf(query.$orderby)) {
        const [name, dir, ...extra] = item.split(/\s+/);
        if (extra.length || (dir && !/^(asc|desc)$/i.test(dir))) throw new Unmodelled(`$orderby=${query.$orderby} on ${where}`);
        column(name, '$orderby');
      }
    }
    if (query.$top !== undefined && !/^\d+$/.test(query.$top)) throw new Unmodelled(`$top=${query.$top} on ${where}`);
    const expands = query.$expand !== undefined ? expandsOf(schema, query.$expand, where) : [];
    let filter = null;
    if (query.$filter !== undefined) {
      const ast = compileFilter(query.$filter);
      const read = describeFilter(ast);
      for (const name of read.fields) column(name, '$filter');
      for (const path of read.paths) {
        const target = schema.lookups[path.navigation];
        if (!target || !knows(schema, `_${path.navigation}_value`) || path.field !== infoOfSet(target).id) throw new Unmodelled(`the navigation path ${path.navigation}/${path.field} is not modelled on ${where}`);
      }
      for (const lambda of read.lambdas) {
        const target = schema.navigations[lambda.navigation];
        if (!target) throw new Unmodelled(`${schema.info.logical} has no navigation ${lambda.navigation} ($filter on ${where})`);
        const related = schemaOf(target);
        for (const name of lambda.fields) if (!knows(related, name)) throw new Unmodelled(`${related.info.logical} has no column ${name} (${lambda.navigation}/${lambda.op} on ${where})`);
      }
      filter = { ast, required: read.fields.filter((name) => !schema.nullable.has(name)) };
    }
    return { schema, filter, expands };
  }

  // ---------------------------------------------------------------------------------------------------------------------------
  // Rows as a read answers them: `$select` narrows the columns (the primary key and `@odata.etag` always come back); a lookup is read
  // as `_<name>_value`. A plain read of a layered row answers its published layer; RetrieveUnpublished* its saved one, with
  // `componentstate`: 0 when no publish is owed, 1 when one is. A selected column the row does not hold is `null` when the platform
  // lets it be empty, and refused otherwise: the platform would have filled it, and the fake does not model how.
  // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query/select-columns
  function shape(row, data, query, info, { saved = false } = {}) {
    const full = { ...data, '@odata.etag': etagOf(saved ? row.version : (row.publishedVersion || row.version)) };
    if (info.layered) full.componentstate = saved ? (row.publishedVersion === row.version ? 0 : 1) : 0;
    if (!query.$select) return full;
    return selectColumns(schemaOf(row.set), full, query, { '@odata.etag': full['@odata.etag'], [info.id]: full[info.id] });
  }
  // `$select` over one row: `extra` (the key, the token) always comes back, then each selected column — `null` when the platform lets it
  // be empty and the row holds none, refused when the platform always fills it (the fake does not model how it would be set).
  function selectColumns(schema, full, query, extra) {
    const out = { ...extra };
    for (const name of listOf(query.$select)) {
      if (full[name] !== undefined && full[name] !== null) out[name] = full[name];
      else if (['_createdby_value', '_modifiedby_value', '_ownerid_value'].includes(name) && schema.nullable.has(name)) out[name] = IDS.user; // a row of a table a run created is the calling user's, unless a test made it somebody else's
      else if (schema.nullable.has(name)) out[name] = null;
      else throw new Unmodelled(`${schema.info.logical} ${full[schema.info.id]} holds no ${name}, which the platform always fills`);
    }
    return out;
  }
  // The checked `$filter`, `$orderby` and `$top` over a list (each item read as `dataOf(item)`), the same for records and page rows:
  // a column the filter reads that the platform always fills must be there; the order is stable, so rows that tie keep the order the
  // list came in (the platform's own order for its set).
  function applyQuery(items, dataOf, query, checked, where, navigate) {
    const { schema, filter } = checked;
    let list = items;
    if (filter) {
      list = list.filter((item) => {
        const data = dataOf(item);
        for (const name of filter.required) if (data[name] === undefined || data[name] === null) throw new Unmodelled(`${schema.info.logical} ${data[schema.info.id]} holds no ${name}, which the platform always fills ($filter on ${where})`);
        return evaluateFilter(filter.ast, data, { navigate });
      });
    }
    if (query.$orderby !== undefined) {
      const keys = listOf(query.$orderby).map((item) => { const [field, dir] = item.split(/\s+/); return { field, sign: lc(dir) === 'desc' ? -1 : 1 }; });
      list = [...list].sort((a, b) => {
        for (const { field, sign } of keys) {
          const x = dataOf(a)[field];
          const y = dataOf(b)[field];
          if (x !== y) return (x == null ? -1 : y == null ? 1 : x > y ? 1 : -1) * sign;
        }
        return 0;
      });
    }
    if (query.$top !== undefined) list = list.slice(0, Number(query.$top));
    return list;
  }
  const etagOf = (version) => `W/"${version}"`;
  const readRows = (set, query, options = {}) => answerRows(set, [...rowsOf(set).values()], query, options);
  // The rows a read answers, out of `candidates` (a whole set, or the rows a navigation links): checked, filtered, ordered, cut, shaped.
  function answerRows(set, candidates, query, { saved = false, kind = 'collection', where = `/${set}` } = {}) {
    const checked = checkRead(set, query, kind, where);
    const { info } = checked.schema;
    const layered = !!info.layered;
    // A lambda over an N:N navigation (`appmoduleroles_association/any(x:x/roleid eq <id>)`) follows the row's links.
    const navigate = (data, nav) => {
      const id = bare(data[info.id]);
      const out = [];
      for (const a of associations) {
        if (a.nav !== nav) continue;
        if (a.set === set && a.id === id) out.push((rowsOf(a.toSet).get(a.toId) || {}).data);
        else if (a.toSet === set && a.toId === id) out.push((rowsOf(a.set).get(a.id) || {}).data);
      }
      return out.filter(Boolean);
    };
    const items = candidates
      // The plain systemforms lookup finds a new standard dashboard even without a published layer.
      .map((row) => ({ row, data: layered && !saved
        ? (row.published || (set === 'systemforms' && row.data.type === 0 ? row.data : null))
        : row.data }))
      .filter((x) => x.data)
      .map((x) => ({ ...x, read: layered ? { ...x.data, componentstate: saved && x.row.publishedVersion !== x.row.version ? 1 : 0 } : x.data }));
    return applyQuery(items, (x) => x.read, query, checked, where, navigate)
      .map((x) => withExpands(shape(x.row, x.data, query, info, { saved }), x.data, checked.expands));
  }

  // `$expand` of a single-valued navigation — a lookup — embeds the row it points at, with its own `$select`:
  //   /solutions?$select=solutionid,uniquename&$expand=publisherid($select=publisherid,customizationprefix)
  //   -> { "solutionid": "…", "uniquename": "…", "publisherid": { "publisherid": "…", "customizationprefix": "contoso" } }
  // The navigations modelled are the lookups the lifecycle expands (RECORD_SCHEMA `expands`); any other is refused by name.
  // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query/join-tables#expand-many-to-one-relationships
  //
  // A collection-valued navigation (RECORD_SCHEMA `collections`) embeds the child rows that point back at the row, each narrowed by its
  // own `$select`, in the order they were made:
  //   /customapis(<id>)?$select=customapiid&$expand=CustomAPIRequestParameters($select=customapirequestparameterid,uniquename)
  //   -> { "customapiid": "…", "CustomAPIRequestParameters": [ { "customapirequestparameterid": "…", "uniquename": "In" } ] }
  // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query/join-tables#expand-one-to-many-relationships
  function expandsOf(schema, text, where) {
    return metadata.parseExpand(text).map((item) => {
      const collection = schema.collections[item.name] || null;
      const target = collection ? collection.set : schema.expands[item.name];
      if (!target) throw new Unmodelled(`$expand=${item.name} on ${where} is not modelled`);
      for (const option of Object.keys(item.opts)) if (option !== '$select') throw new Unmodelled(`$expand=${item.name}(${option}) on ${where} is not modelled`);
      const related = schemaOf(target);
      if (item.opts.$select !== undefined) for (const name of listOf(item.opts.$select)) if (!knows(related, name)) throw new Unmodelled(`${related.info.logical} has no column ${name} ($expand=${item.name} on ${where})`);
      return { ...item, target, collection, parentKey: schema.info.id };
    });
  }
  function withExpands(out, data, expands) {
    for (const e of expands) {
      if (e.collection) {
        const parent = bare(data[e.parentKey]);
        out[e.name] = [...rowsOf(e.target).values()].filter((row) => bare(row.data[e.collection.fk]) === parent).map((row) => shape(row, row.data, e.opts, infoOfSet(e.target), { saved: true }));
        continue;
      }
      // A navigation is named in the schema's case (IconWebResourceId) while its lookup value is lower case (_iconwebresourceid_value).
      const id = data[`_${e.name.toLowerCase()}_value`];
      const row = id && rowsOf(e.target).get(bare(id));
      out[e.name] = row ? shape(row, row.data, e.opts, infoOfSet(e.target), { saved: true }) : null;
    }
    return out;
  }

  // `"parentappmoduleid@odata.bind": "/appmodules(<id>)"` -> `_parentappmoduleid_value: <id>`. The name before `@odata.bind` is the
  // lookup's navigation property: the lookup's own name for a single-target lookup (`contoso_ParentId@odata.bind` sets
  // `contoso_parentid`), and `<lookup>_<table>` for a polymorphic one (`regardingobjectid_account@odata.bind` sets `regardingobjectid`).
  // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/associate-disassociate-entities-using-web-api#associate-entity-records-on-create
  function bindLookups(set, body) {
    const info = infoOfSet(set);
    const table = info && metadata.tables.get(info.logical);
    const out = {};
    for (const [key, value] of Object.entries(body || {})) {
      const bind = /^(.+)@odata\.bind$/.exec(key);
      if (!bind) { out[key] = clone(value); continue; }
      const target = /\/?([A-Za-z_]\w*)\(([^)]+)\)$/.exec(String(value || ''));
      if (!target) throw new Unmodelled(`cannot read the bind ${key}: ${value}`);
      const targetId = idOf(target[2], `the bind ${key}`);
      let name = lc(bind[1]);
      if (table && !table.Attributes.has(name)) {
        const poly = /^(.+)_[a-z0-9]+$/.exec(name);
        if (poly && table.Attributes.has(poly[1])) name = poly[1];
      }
      out[`_${name}_value`] = targetId;
    }
    return out;
  }

  const ifMatchOf = (headers) => Object.entries(headers || {}).find(([k]) => lc(k) === 'if-match');
  // The option-set and whole-number columns of the system tables the SDK writes with a TEXT value (a dashboard's `type` comes as "0"):
  // the platform stores the number, so a filter `type eq 0` finds it.
  const INTEGER_COLUMNS = new Set(['type', 'formactivationstate', 'formpresentation', 'querytype', 'statecode', 'statuscode', 'category', 'mode', 'scope', 'webresourcetype', 'componenttype', 'rootcomponentbehavior', 'location', 'clienttype', 'navigationtype', 'charttype', 'businessprocesstype', 'processorder', 'datatype']);
  const coerce = (data) => Object.fromEntries(Object.entries(data).map(([k, v]) => [k, INTEGER_COLUMNS.has(k) && typeof v === 'string' && /^-?\d+$/.test(v) ? Number(v) : v]));
  const ifNoneMatchOf = (headers) => Object.entries(headers || {}).find(([k]) => lc(k) === 'if-none-match');
  const preferOf = (headers) => (Object.entries(headers || {}).find(([k]) => lc(k) === 'prefer') || [])[1] || '';
  const solutionHeader = (headers) => (Object.entries(headers || {}).find(([k]) => lc(k) === 'mscrm.solutionuniquename') || [])[1] || null;

  // The columns the platform fills in on a create, by entity set: a solution-aware row's unique-layer id and managed state, a form's
  // activation state, a view's and a form's managed properties and default flag (false until one is made the default).
  // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/appmodule#BKMK_AppModuleIdUnique
  const CREATE_DEFAULTS = {
    appmodules: () => ({ appmoduleidunique: randomUUID(), ismanaged: false, statecode: 0, statuscode: 1 }),
    sitemaps: () => ({ sitemapidunique: randomUUID(), ismanaged: false }),
    savedqueries: () => ({ ismanaged: false, iscustomizable: { Value: true, CanBeChanged: true }, canbedeleted: { Value: true, CanBeChanged: true }, statecode: 0, statuscode: 1, isprivate: false, isdefault: false, isquickfindquery: false }),
    systemforms: () => ({ ismanaged: false, iscustomizable: { Value: true, CanBeChanged: true }, canbedeleted: { Value: true, CanBeChanged: true }, formactivationstate: 1, formidunique: randomUUID(), isdefault: false }),
    savedqueryvisualizations: () => ({ ismanaged: false, iscustomizable: { Value: true, CanBeChanged: true }, canbedeleted: { Value: true, CanBeChanged: true } }),
    webresourceset: () => ({ ismanaged: false, iscustomizable: { Value: true, CanBeChanged: true }, canbedeleted: { Value: true, CanBeChanged: true } }),
    workflows: () => ({ ismanaged: false, statecode: 0, statuscode: 1 }),
    // `createdby` and `modifiedby` are the platform's to set — the calling user (WhoAmI's UserId) — whatever the request sends; an
    // update of a role sets `modifiedby` again.
    // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/role#BKMK_CreatedBy
    // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/role#BKMK_ModifiedBy
    roles: () => ({ ismanaged: false, iscustomizable: { Value: true, CanBeChanged: true } }),
    solutions: () => ({ ismanaged: false, isvisible: true }),
    appactions: () => ({ ismanaged: false, statecode: 0, statuscode: 1 }),
    environmentvariabledefinitions: () => ({ ismanaged: false, statecode: 0, statuscode: 1 }),
    environmentvariablevalues: () => ({ ismanaged: false, statecode: 0, statuscode: 1 }),
    connectionreferences: () => ({ ismanaged: false, statecode: 0, statuscode: 1 }),
    customapis: () => ({ ismanaged: false, statecode: 0, statuscode: 1 }),
    customapirequestparameters: () => ({ ismanaged: false }),
    customapiresponseproperties: () => ({ ismanaged: false }),
  };

  function createRow(set, body, headers, query = {}) {
    const info = infoOfSet(set);
    if (!info) throw new Unmodelled(`no table has the entity set ${set}`);
    // A deep insert: an array under a collection-valued navigation is the child rows, made in the same request and pointing back at the
    // new row (`{ "uniquename": "contoso_Ping", "CustomAPIRequestParameters": [ { "uniquename": "In", … } ] }`).
    // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/create-entity-web-api#create-related-table-rows-in-one-operation
    const { collections } = schemaOf(set);
    const own = { ...(body || {}) };
    const children = [];
    for (const [name, collection] of Object.entries(collections)) {
      if (own[name] === undefined) continue;
      if (!Array.isArray(own[name])) throw new Unmodelled(`a deep insert of ${name} that is not a list on ${set}`);
      children.push([collection, own[name]]);
      delete own[name];
    }
    const data = { ...(CREATE_DEFAULTS[set] ? CREATE_DEFAULTS[set]() : {}), ...coerce(bindLookups(set, own)) };
    // A Main form created through the Web API returns ClassicForm (0) when
    // presentation is omitted; the platform-generated Information form is AirForm (1).
    // https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/systemform#BKMK_FormPresentation
    if (set === 'systemforms' && data.type === 2 && data.formpresentation === undefined) data.formpresentation = 0;
    // A dashboard is a form of no table: the platform stores `objecttypecode` "none" for it.
    if (set === 'systemforms' && Number(data.type) === 0 && !data.objecttypecode) data.objecttypecode = 'none';
    const id = bare(data[info.id] || randomUUID());
    // The name of a web resource is checked before its id, for a create that comes after the other (live-verified); two at once meet the id.
    if (set === 'webresourceset' && options.webResourceLayers && [...rowsOf(set).values()].some((other) => lc(other.data.name) === lc(data.name))) return failure(400, '0x8004f115', 'A webresource with the same name already exists.');
    if (rowsOf(set).has(id)) return failure(412, '0x80040237', 'A record with matching key values already exists.');
    // A second app under a unique name another app has - a draft no publish has shown yet included - is refused; one under another unique name is
    // made, whatever its display name (live-verified: HTTP 400 with this code, its message the number alone).
    if (set === 'appmodules' && [...rowsOf(set).values()].some((other) => lc(other.data.uniquename) === lc(data.uniquename))) return failure(400, '0x80050135', '-2147155681');
    // A role of the root business unit is its own `parentrootroleid` (the stock roles are seeded so); a row of a table with a state
    // starts Active (statecode 0) with that state's default status (1) unless the request names another.
    // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/role#BKMK_ParentRootRoleId
    if (set === 'roles' && data._parentrootroleid_value === undefined) data._parentrootroleid_value = id;
    if (set === 'roles') data._createdby_value = data._modifiedby_value = IDS.user;
    const definition = (!SYSTEM_TABLES[info.logical] || SYSTEM_TABLES[info.logical].stock) && metadata.tables.get(info.logical);
    if (definition && definition.Attributes.has('statecode')) {
      if (data.statecode === undefined) data.statecode = 0;
      if (data.statuscode === undefined) data.statuscode = 1;
    }
    const row = insertRow(set, { ...data, [info.id]: id, createdon: '2026-10-01T00:00:00Z', modifiedon: '2026-10-01T00:00:00Z' });
    if (set === 'appmodules' && options.newAppDefaults) {
      associations.push({ set, id, nav: 'appmoduleroles_association', toSet: 'roles', toId: IDS.systemCustomizer });
      insertRow('appsettings', { _parentappmoduleid_value: id, _settingdefinitionid_value: [...rowsOf('settingdefinitions').values()].find((s) => s.data.uniquename === 'AppChannel').id, value: '1' });
    }
    if (set === 'roles') for (const [i, p] of SERVICE_ROLE_PRIVILEGES.entries()) placeRow('roleprivilegescollection', `5e5b1ce${i + 1}${id.slice(8)}`, { roleid: id, privilegeid: p.id, privilegedepthmask: 8 });
    // A business process flow's create makes its backing table, named by the flow's unique name, organization-owned, with its
    // privileges — modelled only when a test asks for it (`processFlowTables`), as a test that grants a persona the right to run the
    // flow needs that table's privileges. See: https://learn.microsoft.com/en-us/power-automate/business-process-flows-code
    if (set === 'workflows' && options.processFlowTables && Number(row.data.statecode) === 1 && Number(row.data.category) === 4 && row.data.uniquename) processFlowTable(String(row.data.uniquename).toLowerCase());
    // A type-0 dashboard's create publishes its identity and token (live-verified on 9.2.26102.148 and 9.2.26115.1: right after the POST
    // both reads answered one token), its captions blank in the modelled window unless a test asks for none (see the header). The
    // create's version is the published one; no second version is taken, so every token after it reads as before.
    if (set === 'systemforms' && Number(row.data.type) === 0) {
      row.data.publishedon = publishedStamp();
      row.published = clone(row.data);
      if (!(options.createPublishesDashboardCaptions ?? CREATE_PUBLISHES_DASHBOARD_CAPTIONS)) { row.published.formxml = withBlankCaptions(row.published.formxml); row.createdContent = clone(row.data); }
      row.publishedVersion = row.version;
    }
    // A view's, a chart's and a site map's create publishes the row as it is (see the header). So does a web resource's (live-verified on 9.2.26112): from
    // then on a PATCH changes its saved layer alone, `If-Match` is held to the published version, which every save and publish moves, and only a
    // publish that names it copies the saved content. `webResourceLayers: true` models that; without it a web resource is one row, as the recordings
    // made before hold it.
    if (['savedqueries', 'savedqueryvisualizations', 'sitemaps', ...(options.webResourceLayers ? ['webresourceset'] : [])].includes(set)) {
      row.published = clone(row.data);
      row.publishedVersion = row.version;
    }
    // A form of a table's create publishes its identity, token and `publishedon` with its captions blank until its table is
    // published (live-verified for a Main form, 9.2.26115.1: the plain read, the collection read and RetrieveUnpublished
    // answered one token, the first two with every tab and section caption `description=""`, a cell's kept). See the header.
    if (set === 'systemforms' && isTableForm(row) && !legacyForms) {
      row.data.publishedon = publishedStamp();
      row.published = { ...clone(row.data), formxml: withBlankContainerCaptions(row.data.formxml) };
      row.publishedVersion = row.version;
    }
    for (const [collection, items] of children) {
      for (const item of items) {
        const childInfo = infoOfSet(collection.set);
        const child = { ...(CREATE_DEFAULTS[collection.set] ? CREATE_DEFAULTS[collection.set]() : {}), ...coerce(bindLookups(collection.set, item)), [collection.fk]: id };
        const childId = bare(child[childInfo.id] || randomUUID());
        if (rowsOf(collection.set).has(childId)) throw new Unmodelled(`a deep insert of an existing ${childInfo.logical} ${childId}`);
        insertRow(collection.set, { ...child, [childInfo.id]: childId });
      }
    }
    const solution = solutionHeader(headers);
    if (solution && info.componentType) addComponentByName(solution, { objectid: id, componenttype: info.componentType });
    const location = `${API}/${set}(${id})`;
    // `Prefer: return=representation` answers the row as created — narrowed by the request's `$select`, and with what its `$expand`
    // names, as a read would be.
    const expands = query.$expand !== undefined ? expandsOf(schemaOf(set), query.$expand, `POST /${set}`) : [];
    if (/return=representation/i.test(preferOf(headers)) && serviceRepresentation) return represented(201, set, query, expands, withExpands(shape(row, row.data, query, info, { saved: true }), row.data, expands), null);
    if (/return=representation/i.test(preferOf(headers))) return json(201, withExpands(shape(row, row.data, query, info, { saved: true }), row.data, expands), { 'odata-entityid': location, etag: etagOf(row.version) });
    return noContent({ 'odata-entityid': location, etag: etagOf(row.version) });
  }

  function updateRow(set, id, body, headers, query = {}) {
    const info = infoOfSet(set);
    if (!info) throw new Unmodelled(`no table has the entity set ${set}`);
    const row = rowsOf(set).get(bare(id));
    const ifMatch = ifMatchOf(headers);
    const ifNoneMatch = ifNoneMatchOf(headers);
    if (!row) {
      if (ifMatch) return failure(404, '0x80040217', `${info.logical} With Id = ${id} Does Not Exist`);
      // A PATCH without a precondition is an UPSERT: it creates the row it names.
      // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/perform-conditional-operations-using-web-api#prevent-create-in-upsert
      return createRow(set, { ...body, [info.id]: bare(id) }, headers, query);
    }
    // A published type-0 dashboard's precondition is its PUBLISHED token, and `If-None-Match: *` is refused as a bad request (see the header).
    const dashboard = set === 'systemforms' && Number(row.data.type) === 0 && !!row.published;
    if (ifNoneMatch && ifNoneMatch[1] === '*') return dashboard ? failure(400, '0x80040216', 'An unexpected error occurred.') : failure(412, '0x80040237', 'A record with matching key values already exists.');
    // A form of a table's precondition is its PLAIN read's token, the published one (live-verified): `If-Match` with it is accepted and
    // the write lands in the saved layer; the saved token once the layers have split, or any stale token, is refused 412 and changes
    // neither layer. Before the first saved edit the two tokens are one, so either spelling is accepted there. The older model
    // (formCreateUnpublished) answers the saved token on the plain read, so its precondition stays the saved token.
    const formToken = set === 'systemforms' && isTableForm(row) && !legacyForms && row.published ? row.publishedVersion : null;
    const layeredFile = set === 'webresourceset' && options.webResourceLayers;
    const current = (tag) => tag === etagOf(formToken || (dashboard || layeredFile ? row.publishedVersion : row.version));
    if (ifMatch && ifMatch[1] !== '*' && !current(ifMatch[1])) return failure(412, '0x80060882', "The version of the existing record doesn't match the RowVersion property provided.");
    // The window after a create closes with the next save (modelled; see the header).
    if (dashboard && row.createdContent) { row.published = row.createdContent; delete row.createdContent; }
    Object.assign(row.data, coerce(bindLookups(set, body)), { modifiedon: '2026-10-01T00:00:01Z' });
    // Activating a flow that was a draft makes its backing table too (see createRow).
    if (set === 'workflows' && options.processFlowTables && body.statecode === 1 && Number(row.data.category) === 4 && row.data.uniquename) processFlowTable(String(row.data.uniquename).toLowerCase());
    if (set === 'roles') row.data._modifiedby_value = IDS.user;
    if (layeredFile) row.publishedVersion = versionOf(row.id);
    row.version = versionOf(row.id);
    row.data.versionnumber = row.version;
    // A table has ONE default form of each type: making a form the default takes the flag off the one that had it.
    if (set === 'systemforms' && body && body.isdefault === true) {
      for (const other of rowsOf('systemforms').values()) {
        if (other.id === row.id || other.data.objecttypecode !== row.data.objecttypecode || Number(other.data.type) !== Number(row.data.type) || other.data.isdefault !== true) continue;
        other.data.isdefault = false;
        other.version = nextVersion();
        other.data.versionnumber = other.version;
      }
    }
    // The representation of a form of a table answers its plain read's token, which a saved edit does not move (live-verified). The
    // ETag header of the 204 was not measured, so it keeps the saved token.
    const representedTag = etagOf(formToken || row.version);
    const representation = () => ({ ...shape(row, row.data, query, info, { saved: true }), '@odata.etag': representedTag });
    if (/return=representation/i.test(preferOf(headers)) && serviceRepresentation) return represented(200, set, query, [], representation(), representedTag);
    if (/return=representation/i.test(preferOf(headers))) return json(200, representation(), { etag: representedTag });
    return noContent({ 'odata-entityid': `${API}/${set}(${row.id})`, etag: etagOf(row.version) });
  }

  function deleteRow(set, id, headers) {
    const info = infoOfSet(set);
    if (!info) throw new Unmodelled(`no table has the entity set ${set}`);
    const row = rowsOf(set).get(bare(id));
    if (!row) return failure(404, '0x80040217', `${info.logical} With Id = ${id} Does Not Exist`);
    // A DELETE with `If-Match` is conditional, as a PATCH is (a guarded delete sends the token it fetched, alone or as a part of a
    // change set): a token the row no longer holds is refused 412 and nothing is deleted. A layered row holds a saved and a published
    // token once its layers split; which one a DELETE is checked against was not measured, so either is current here — a stale token
    // is one neither layer holds. A DELETE without the header deletes as before.
    // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/perform-conditional-operations-using-web-api#apply-optimistic-concurrency
    const ifMatch = ifMatchOf(headers);
    if (ifMatch && ifMatch[1] !== '*' && ![row.version, row.publishedVersion].some((v) => v !== undefined && ifMatch[1] === etagOf(v))) {
      return failure(412, '0x80060882', "The version of the existing record doesn't match the RowVersion property provided.");
    }
    rowsOf(set).delete(row.id);
    removeComponents([row.id]);
    for (const c of [...rowsOf('appmodulecomponents').values()]) if (bare(c.data.objectid) === row.id) rowsOf('appmodulecomponents').delete(c.id);
    for (let i = associations.length - 1; i >= 0; i -= 1) if (associations[i].id === row.id || associations[i].toId === row.id) associations.splice(i, 1);
    // A role's grants (`roleprivileges` rows) go with it.
    if (set === 'roles') for (const [rid, grant] of [...rowsOf('roleprivilegescollection')]) if (bare(grant.data.roleid) === row.id) rowsOf('roleprivilegescollection').delete(rid);
    // Deleting an unmanaged solution deletes the container and its component rows; the components themselves stay.
    if (set === 'solutions') for (const c of componentRows()) if (bare(c.data._solutionid_value) === row.id) rowsOf('solutioncomponents').delete(c.id);
    if (set === 'appmodules') {
      for (const c of [...rowsOf('appmodulecomponents').values()]) if (bare(c.data._appmoduleidunique_value) === bare(row.data.appmoduleidunique)) rowsOf('appmodulecomponents').delete(c.id);
      // An app's settings are part of it (`appsetting.parentappmoduleid` is a parental relationship): they go with it.
      for (const s of [...rowsOf('appsettings').values()]) if (bare(s.data._parentappmoduleid_value) === row.id) { rowsOf('appsettings').delete(s.id); removeComponents([s.id]); }
    }
    return noContent();
  }

  // ---------------------------------------------------------------------------------------------------------------------------
  // The environment before anything is built: its organization, root business unit and user, the default publisher and solution,
  // the two stock roles, the setting definitions the app settings bind, and the definitions of the system tables.
  function seedSystemTable(logical, info) {
    const table = metadata.makeTable({ SchemaName: logical, EntitySetName: info.set, ObjectTypeCode: info.otc, OwnershipType: 'OrganizationOwned', DisplayName: logical, DisplayCollectionName: logical, Attributes: info.name ? [{ '@odata.type': 'Microsoft.Dynamics.CRM.StringAttributeMetadata', SchemaName: info.name, IsPrimaryName: true, DisplayName: info.name }] : [] }, { custom: false });
    table.PrimaryIdAttribute = info.id;
    if (!info.name) table.PrimaryNameAttribute = null;
    for (const a of table.Attributes.values()) a.IsCustomAttribute = false;
    metadata.tables.set(logical, table);
    recordPrivileges(table);
  }
  function processFlowTable(logical) {
    if (metadata.tables.has(logical)) return;
    const table = metadata.makeTable({ SchemaName: logical, EntitySetName: `${logical}s`, ObjectTypeCode: 10000 + metadata.tables.size, OwnershipType: 'OrganizationOwned', DisplayName: logical, DisplayCollectionName: logical, Attributes: [] });
    table.IsBPFEntity = true;
    metadata.tables.set(logical, table);
    recordPrivileges(table);
  }
  // The privileges of a table are rows too (`privileges`), which a role's grant names by id.
  function recordPrivileges(table) {
    for (const p of table.Privileges || []) insertRow('privileges', { privilegeid: p.PrivilegeId, name: p.Name, accessright: p.PrivilegeType, canbebasic: p.CanBeBasic, canbelocal: p.CanBeLocal, canbedeep: p.CanBeDeep, canbeglobal: p.CanBeGlobal });
  }
  for (const [logical, info] of Object.entries(systemTables)) if (!info.rowsOnly) seedSystemTable(logical, info);
  for (const p of SERVICE_ROLE_PRIVILEGES) placeRow('privileges', p.id, { name: p.name, accessright: /^prv(Create|Read|Write)/.exec(p.name)[1], canbebasic: false, canbelocal: false, canbedeep: false, canbeglobal: true });
  // The two stock tables the platform relates every File and Image column to (fake-lifecycle-metadata.js mediaRelationshipOf), as
  // definitions only: nothing reads or writes their rows. MEASURED: `fileattachment` reads back `IsCustomEntity: false`.
  for (const [logical, otc] of [['fileattachment', 55], ['imagedescriptor', 1007]]) {
    const table = metadata.makeTable({ SchemaName: logical, EntitySetName: `${logical}s`, ObjectTypeCode: otc, OwnershipType: 'OrganizationOwned', DisplayName: logical, DisplayCollectionName: logical, Attributes: [] }, { custom: false });
    table.PrimaryIdAttribute = `${logical}id`;
    for (const a of table.Attributes.values()) a.IsCustomAttribute = false;
    metadata.tables.set(logical, table);
  }
  insertRow('organizations', { organizationid: IDS.organization, name: 'Contoso', languagecode: baseLanguage });
  insertRow('businessunits', { businessunitid: IDS.businessUnit, name: 'contoso', _parentbusinessunitid_value: null });
  insertRow('systemusers', { systemuserid: IDS.user, fullname: 'Maker', domainname: 'maker@contoso.onmicrosoft.com', _businessunitid_value: IDS.businessUnit });
  insertRow('publishers', { publisherid: IDS.defaultPublisher, uniquename: 'DefaultPublisherContoso', friendlyname: 'Default Publisher for Contoso', customizationprefix: 'new', customizationoptionvalueprefix: 10000 });
  insertRow('solutions', { solutionid: IDS.defaultSolution, uniquename: 'Default', friendlyname: 'Default Solution', version: '1.0', ismanaged: false, isvisible: false, _publisherid_value: IDS.defaultPublisher });
  // The two stock roles of the root business unit. A root role is its own `parentrootroleid`; System Administrator carries its fixed
  // role template id, which is how the SDK finds it to associate it with a new app.
  // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/role#BKMK_RoleTemplateId
  for (const [id, name, template] of [[IDS.systemAdministrator, 'System Administrator', '627090ff-40a3-4053-8790-584edc5be201'], [IDS.basicUser, 'Basic User', null]]) {
    insertRow('roles', { roleid: id, name, description: null, _businessunitid_value: IDS.businessUnit, _parentrootroleid_value: id, _parentroleid_value: null, _roletemplateid_value: template, ismanaged: true, iscustomizable: { Value: false }, _createdby_value: IDS.system, _modifiedby_value: IDS.system });
  }
  // `newAppDefaults: true`: what the service gives every new app by itself (live-verified: an app whose create sent the role System Administrator and one setting had these too).
  if (options.newAppDefaults) insertRow('roles', { roleid: IDS.systemCustomizer, name: 'System Customizer', description: null, _businessunitid_value: IDS.businessUnit, _parentrootroleid_value: IDS.systemCustomizer, _parentroleid_value: null, _roletemplateid_value: '119f245c-3cc8-4b62-b31c-d1a046ced15d', ismanaged: true, iscustomizable: { Value: false }, _createdby_value: IDS.system, _modifiedby_value: IDS.system });
  for (const name of options.settingDefinitions || ['NewLookAlwaysOn', 'HeaderAndNavigationRefresh', ...(options.newAppDefaults ? ['AppChannel'] : [])]) {
    insertRow('settingdefinitions', { settingdefinitionid: randomUUID(), uniquename: name, displayname: name, datatype: name === 'HeaderAndNavigationRefresh' ? 0 : 2, defaultvalue: name === 'HeaderAndNavigationRefresh' ? '0' : 'false', isoverridable: true, overridablelevel: 0 });
  }

  // ---------------------------------------------------------------------------------------------------------------------------
  // The page tables are served by the page fake, over the SDK's own HttpClient shape (`{ status, headers, body }`).
  const pageServer = new FakeGenPageServer();
  pageServer.languages = { base: baseLanguage, provisioned: options.provisionedLanguages || [baseLanguage], available: options.provisionedLanguages || [baseLanguage] };
  // The page tables. The page fake owns their state and takes their writes, and a file's bytes (`/uxagentprojectfiles(<id>)/filecontent/$value`);
  // their READS are answered here, from that state, so every option a read may carry is APPLIED — `$filter` (any expression the
  // checker admits), `$orderby`, `$top` and `$select` — where the page fake's routes match only the reads the SDK sends today. Which
  // rows a read sees is the page fake's rule (FakeGenPageServer.execute, measured there):
  //   - a plain read is the PUBLISHED layer: each page and file as its last publish left it, with the `versionnumber` the row has NOW;
  //     `MSCRM.IncludeUnpublished: true` shows the saved rows, drafts included, instead;
  //   - RetrieveUnpublishedMultiple() is the saved layer, `componentstate` 1 while a page holds a draft no publish has copied;
  //   - conversation messages have one layer, kept in the platform's order: by `createdon`, then — the turns of one change set share a
  //     second — by primary key in SQL uniqueidentifier order (both measured); a requested `$orderby` sorts over that order.
  // The reads a page table takes (anything else is refused):
  //   /uxagentprojects · /uxagentprojects(<id>) · /uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple() ·
  //   /uxagentprojectfiles · /uxagentprojectfiles(<id>)/filecontent/$value · /agentconversationmessages
  function checkPageRead(p, query) {
    const m = /^\/(uxagentprojects|uxagentprojectfiles|agentconversationmessages)(?:\(([^)]*)\))?(?:\/(.+))?$/.exec(p);
    if (!m) throw new Unmodelled(`GET ${p}`);
    const [, set, key, rest] = m;
    const read = (kind) => ({ set, kind, where: p, key: key === undefined ? null : idOf(key, `GET ${p}`) });
    if (key === undefined && !rest) return { ...read('collection'), checked: checkRead(set, query, 'collection', p) };
    if (key !== undefined && !rest && set === 'uxagentprojects') return { ...read('single'), checked: checkRead(set, query, 'single', p) };
    if (key === undefined && set === 'uxagentprojects' && rest === 'Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()') return { ...read('unpublishedMany'), checked: checkRead(set, query, 'unpublishedMany', p) };
    if (key !== undefined && set === 'uxagentprojectfiles' && rest === 'filecontent/$value') { noQuery(query, p); return read('content'); }
    throw new Unmodelled(`GET ${p}`);
  }
  // A page table's rows, whole, as the layer a read sees holds them (`saved`: drafts included).
  function pageRows(set, saved) {
    const pages = pageServer.state;
    const published = pageServer.publishedPages;
    if (set === 'uxagentprojects') {
      if (saved) return [...pages.projects.values()].map((p) => ({ uxagentprojectid: p.id, name: p.name, versionnumber: p.version, componentstate: p.draft || !published.has(p.id) ? 1 : 0, '@odata.etag': `W/"${p.etag}"` }));
      return [...published.values()].map(({ project }) => ({ uxagentprojectid: project.id, name: project.name, versionnumber: pages.projects.has(project.id) ? pages.projects.get(project.id).version : project.version, componentstate: 0, '@odata.etag': `W/"${project.etag}"` }));
    }
    if (set === 'uxagentprojectfiles') {
      const row = (file, projectId, version) => ({ uxagentprojectfileid: file.id, filename: file.filename, filetype: file.filetype, versionnumber: version, _uxagentprojectid_value: projectId, '@odata.etag': `W/"${file.etag}"` });
      if (saved) return [...pages.files.values()].map((file) => row(file, file.projectId, file.version));
      return [...published.entries()].flatMap(([id, page]) => (page.files || []).map((file) => row(file, id, pages.files.has(file.id) ? pages.files.get(file.id).version : file.version)));
    }
    return [...pages.messages.values()]
      .sort((a, b) => a.createdon.localeCompare(b.createdon) || sqlGuidOrder(a.id, b.id))
      .map((x) => ({ agentconversationmessageid: x.id, message: x.message, messagesender: x.sender, messagecontext: x.context, createdon: x.createdon, versionnumber: x.version, _regardingobjectid_value: x.regarding }));
  }
  function answerPageRead({ set, kind, key, where, checked }, query, headers) {
    const unpublished = Object.entries(headers || {}).some(([name, value]) => lc(name) === 'mscrm.includeunpublished' && String(value) === 'true');
    const rows = pageRows(set, kind === 'unpublishedMany' || unpublished);
    const { schema } = checked;
    const id = schema.info.id;
    const answer = (row) => (query.$select ? selectColumns(schema, row, query, { ...(row['@odata.etag'] ? { '@odata.etag': row['@odata.etag'] } : {}), [id]: row[id] }) : row);
    if (kind === 'single') {
      const row = rows.find((r) => r[id] === key);
      if (!row) return failure(404, '0x80040217', `${schema.info.logical} With Id = ${key} Does Not Exist`);
      return json(200, answer(row), { etag: row['@odata.etag'] });
    }
    return json(200, { value: applyQuery(rows, (row) => row, query, checked, where).map(answer) });
  }
  async function pageRequest(method, where, body, headers) {
    if (method === 'GET') {
      const read = checkPageRead(pathOf(where), queryOf(where));
      if (read.kind !== 'content') return answerPageRead(read, queryOf(where), headers);
    }
    const res = await pageServer.receive(method, `${PAGE_API}${where}`, body, { headers }, false, {});
    // The page fake answers what it does not route with a 404/405 "no route": that is a request this fake does not model either.
    const routeless = res.body && res.body.error && /^no route for /.test(String(res.body.error.message || ''));
    if (routeless) throw new Unmodelled(`${method} ${where} (the page fake has no route for it)`);
    const lowered = Object.fromEntries(Object.entries(res.headers || {}).map(([name, value]) => [name.toLowerCase(), value]));
    const bytes = Buffer.isBuffer(res.body) || res.body instanceof Uint8Array;
    return { statusCode: res.status, headers: bytes ? lowered : { 'content-type': 'application/json', ...lowered }, body: bytes ? Buffer.from(res.body) : (res.body === undefined ? '' : JSON.stringify(res.body)) };
  }

  // ---------------------------------------------------------------------------------------------------------------------------
  // The router. `where` is the path below the API root with its query; `body` the parsed JSON body.
  const queryOf = (where) => {
    const at = where.indexOf('?');
    const out = {};
    if (at === -1) return out;
    // Split on `&` only outside quotes and parentheses: a filter's text may hold either.
    let depth = 0;
    let quoted = false;
    let start = at + 1;
    const s = where;
    for (let i = at + 1; i <= s.length; i += 1) {
      const ch = s[i];
      if (ch === "'") quoted = !quoted;
      else if (!quoted && ch === '(') depth += 1;
      else if (!quoted && ch === ')') depth -= 1;
      if (i === s.length || (ch === '&' && !quoted && depth === 0)) {
        const part = s.slice(start, i);
        const eq = part.indexOf('=');
        if (eq > 0) out[part.slice(0, eq)] = part.slice(eq + 1);
        start = i + 1;
      }
    }
    return out;
  };
  const pathOf = (where) => (where.indexOf('?') === -1 ? where : where.slice(0, where.indexOf('?')));

  async function dispatch(method, where, body, headers) {
    const p = pathOf(where);
    const query = queryOf(where);
    const held = new Set([...metadata.tables.values()].filter((t) => t.IsCustomEntity === true).map((t) => t.EntitySetName));
    // Refused with the message the row fallback (`records`) gives a set no table has, so an undeclared name is reported as before.
    if (!ROUTES.admits(p, held)) throw new Unmodelled(`${method} ${p}: no table has the entity set ${firstResource(p)}`);
    if (PAGE_PATH.test(p)) return pageRequest(method, where, body, headers);
    const meta = metadata.handle(method, p, query, body, headers, API);
    if (meta) return meta.status === 204 ? noContent(meta.headers) : json(meta.status, meta.body, meta.headers);
    // `privilegeobjecttypecodeses` is not an entity set the platform serves: a live environment answers it as below. It is answered
    // here explicitly, so a build that still asks for it sees what a live one sees, while any OTHER unmodelled set keeps this fake's
    // 501 (below), which says "not modelled" rather than "absent". Which tables a privilege applies to is read from the tables' own
    // `Privileges` (GET EntityDefinitions?$select=LogicalName,Privileges, served by fake-lifecycle-metadata.js).
    if (method === 'GET' && p === '/privilegeobjecttypecodeses') {
      return json(404, { error: { code: '0x80060888', message: "Resource not found for the segment 'privilegeobjecttypecodeses'." } });
    }
    const action = await actions(method, p, query, body, headers, where);
    if (action) return action;
    return records(method, p, query, body, headers);
  }

  // ---------------------------------------------------------------------------------------------------------------------------
  // Actions and functions (unbound and bound). Each answers as the platform does; null when the path is not one.
  // An action or function takes the parameters in its body or its path, never a query option — but for the ones that read rows
  // (RetrieveUnpublished*: the options of a read) and RetrieveFilteredForms (its `@e`, `@t`, `@u` parameter aliases).
  const callerPrivileges = new Map();
  const ACTIONS = /^\/(WhoAmI(?:\(\))?|RetrieveProvisionedLanguages(?:\(\))?|RetrieveAvailableLanguages(?:\(\))?|PublishXml|PublishAllXml|AddSolutionComponent|AddAppComponents|RemoveAppComponents|InsertStatusValue|InsertOptionValue|SaveSettingValue|RetrieveSetting\(.*\)|\$batch|[A-Za-z_]\w*\([^)]+\)\/Microsoft\.Dynamics\.CRM\.(AddPrivilegesRole|ReplacePrivilegesRole)|[A-Za-z_]\w*\/Microsoft\.Dynamics\.CRM\.CreateMultiple)$/;
  async function actions(method, p, query, body, headers, where) {
    if (ACTIONS.test(p)) noQuery(query, p);
    // WhoAmI is a function, so `/WhoAmI()` is its call; Dataverse answers `/WhoAmI` alike, and so every parameterless function here
    // (the plugin's own reads send the bare name, the SDK the call).
    // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/whoami
    if (method === 'GET' && (p === '/WhoAmI' || p === '/WhoAmI()')) return json(200, { UserId: IDS.user, BusinessUnitId: IDS.businessUnit, OrganizationId: IDS.organization });
    if (method === 'GET' && /^\/RetrieveProvisionedLanguages(\(\))?$/.test(p)) return json(200, { RetrieveProvisionedLanguages: pageServer.languages.provisioned });
    if (method === 'GET' && /^\/RetrieveAvailableLanguages(\(\))?$/.test(p)) return json(200, { LocaleIds: pageServer.languages.available });
    if (method === 'POST' && p === '/PublishXml') {
      publishXml(body.ParameterXml);
      await pageServer.receive('POST', `${PAGE_API}/PublishXml`, body, { headers }, false, {});
      return noContent();
    }
    if (method === 'POST' && p === '/PublishAllXml') { publishAll(); return noContent(); }
    if (method === 'POST' && p === '/AddSolutionComponent') {
      const solution = solutionByName(body.SolutionUniqueName);
      if (!solution) return failure(400, '0x8004f01e', `Solution ${body.SolutionUniqueName} does not exist.`);
      addComponent(solution.id, { objectid: body.ComponentId, componenttype: Number(body.ComponentType), rootcomponentbehavior: body.DoNotIncludeSubcomponents ? 1 : 0 });
      return json(200, { id: randomUUID() });
    }
    // AddAppComponents { AppId, Components: [{ "@odata.type": "Microsoft.Dynamics.CRM.systemform", "formid": "<id>" }, …] }: one
    // appmodulecomponent row per component, bound to the app's unique layer (`appmoduleidunique`), as the platform keeps them.
    // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/addappcomponents
    if (method === 'POST' && (p === '/AddAppComponents' || p === '/RemoveAppComponents')) {
      const app = rowsOf('appmodules').get(bare(body.AppId));
      if (!app) return failure(404, '0x80040217', `appmodule With Id = ${body.AppId} Does Not Exist`);
      for (const c of body.Components || []) {
        const ref = componentRef(c);
        const held = appComponentsOf(app).find((x) => bare(x.data.objectid) === ref.id && x.data.componenttype === ref.type);
        if (p === '/RemoveAppComponents') { if (held) rowsOf('appmodulecomponents').delete(held.id); continue; }
        if (!held) insertRow('appmodulecomponents', { objectid: ref.id, componenttype: ref.type, rootcomponentbehavior: 0, _appmoduleidunique_value: app.data.appmoduleidunique });
      }
      app.version = nextVersion();
      app.data.versionnumber = app.version;
      return noContent();
    }
    // The privileges a user holds through roles and teams, of the names asked for. The one user modelled is the maker (System Administrator:
    // every privilege at Global depth), unless a test puts other entries for a name in `org.callerPrivileges`. The shape of an entry is live-verified.
    // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/retrieveusersetofprivilegesbynames
    const userPrivileges = /^\/systemusers\(([^)]+)\)\/Microsoft\.Dynamics\.CRM\.RetrieveUserSetOfPrivilegesByNames\(PrivilegeNames=@names\)$/.exec(p);
    if (method === 'GET' && userPrivileges) {
      if (idOf(userPrivileges[1], p) !== IDS.user || Object.keys(query).join() !== '@names') throw new Unmodelled(`${where} is not modelled`);
      const known = [...metadata.tables.values()].flatMap((t) => t.Privileges || []);
      return json(200, { RolePrivileges: JSON.parse(query['@names']).flatMap((name) => {
        const found = known.find((x) => x.Name === name);
        if (!found) return [];
        return (callerPrivileges.get(name) || [{ Depth: 'Global' }]).map((entry) => ({ PrivilegeId: found.PrivilegeId, BusinessUnitId: IDS.businessUnit, PrivilegeName: name, RecordFilterId: '00000000-0000-0000-0000-000000000000', RecordFilterUniqueName: '', ...entry }));
      }) });
    }
    // A bound action on a role: AddPrivilegesRole / ReplacePrivilegesRole { Privileges: [{ PrivilegeId, Depth, BusinessUnitId }] }.
    // The intersect rows carry the depth as a mask (1 Basic, 2 Local, 4 Deep, 8 Global).
    // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/addprivilegesrole
    const roleAction = /^\/roles\(([^)]+)\)\/Microsoft\.Dynamics\.CRM\.(AddPrivilegesRole|ReplacePrivilegesRole)$/.exec(p);
    if (method === 'POST' && roleAction) {
      const role = rowsOf('roles').get(idOf(roleAction[1], p));
      if (!role) return failure(404, '0x80040217', `role With Id = ${roleAction[1]} Does Not Exist`);
      const mask = { Basic: 1, Local: 2, Deep: 4, Global: 8 };
      const held = rowsOf('roleprivilegescollection');
      // ASSUMED, not measured: a grant of a privilege that is not there (its table was deleted) is refused whole, as any reference to a missing row.
      const missing = (body.Privileges || []).find((g) => !rowsOf('privileges').has(bare(g.PrivilegeId)) && ![...metadata.tables.values()].some((t) => (t.Privileges || []).some((p) => bare(p.PrivilegeId) === bare(g.PrivilegeId))));
      if (missing) return failure(404, '0x80040217', `privilege With Id = ${missing.PrivilegeId} Does Not Exist`);
      if (roleAction[2] === 'ReplacePrivilegesRole') for (const [id, row] of [...held]) if (bare(row.data.roleid) === role.id && !KEPT_BY_SERVICE.has(bare(row.data.privilegeid))) held.delete(id);
      for (const grant of body.Privileges || []) {
        const existing = [...held.values()].find((row) => bare(row.data.roleid) === role.id && bare(row.data.privilegeid) === bare(grant.PrivilegeId));
        const depth = mask[grant.Depth] || Number(grant.Depth) || 1;
        if (existing) existing.data.privilegedepthmask = Math.max(existing.data.privilegedepthmask, depth);
        else insertRow('roleprivilegescollection', { roleid: role.id, privilegeid: bare(grant.PrivilegeId), privilegedepthmask: depth });
      }
      return noContent();
    }
    // Who uses a component (fake-lifecycle-dependents.js), and how many rows tables hold, which the service counts about once a day.
    const dependents = /^\/RetrieveDependenciesForDelete\(ObjectId=([0-9a-f-]{36}),ComponentType=(\d+)\)$/i.exec(p);
    if (method === 'GET' && dependents) return json(200, { value: dependentsOf({ rowsOf, metadata, appComponentsOf }, dependents[1], Number(dependents[2])) });
    const counted = /^\/RetrieveTotalRecordCount\(EntityNames=\[([^\]]*)\]\)$/.exec(p);
    if (method === 'GET' && counted) {
      const names = counted[1].split(',').map((name) => name.replace(/'/g, ''));
      return json(200, { EntityRecordCountCollection: { Count: names.length, IsReadOnly: false, Keys: names, Values: names.map((name) => rowsOf(metadata.tables.get(name).EntitySetName).size) } });
    }
    const unpublished = /^\/([A-Za-z_]\w*)\(([^)]+)\)\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublished\(\)$/.exec(p);
    if (method === 'GET' && unpublished) {
      const { info } = checkRead(unpublished[1], query, 'unpublished', p).schema;
      // A web resource is stored as one row here, its saved read answering what a plain read does, unless `webResourceLayers` is set (see createRow).
      if (!info.layered && unpublished[1] !== 'webresourceset') throw new Unmodelled(`${unpublished[1]} has no unpublished layer (${p})`);
    // Live-verified: HTTP 400 for a site map (its RetrieveUnpublishedMultiple is answered). The code was not recorded.
    if (unpublished[1] === 'sitemaps') return failure(400, '0x80040216', 'RetrieveUnpublished is not answered for a site map.');
      const row = rowsOf(unpublished[1]).get(idOf(unpublished[2], p));
      if (!row) return failure(404, '0x80040217', `${unpublished[1]} With Id = ${unpublished[2]} Does Not Exist`);
      const shaped = shape(row, row.data, query, info, { saved: true });
      return json(200, shaped, { etag: shaped['@odata.etag'] });
    }
    const unpublishedMany = /^\/([A-Za-z_]\w*)\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)$/.exec(p);
    if (method === 'GET' && unpublishedMany) {
      if (!(infoOfSet(unpublishedMany[1]) || {}).layered) throw new Unmodelled(`${unpublishedMany[1]} has no unpublished layer (${p})`);
      return json(200, { value: readRows(unpublishedMany[1], query, { saved: true, kind: 'unpublishedMany', where: p }) });
    }
    // The business-rule designer's bound members (`CreateProcessWithWfomJson`, `RetrieveProcessWithWfomJson`) are a preview that most
    // environments do not expose; this one does not, and answers as Dataverse answers a member it does not declare. The SDK reads that
    // 404 as "business-rule authoring is not enabled here" (WFOM_API_UNAVAILABLE) and the build skips the rules with a warning
    // (references/app-spec-schema-advanced.md, businessRules[]). The success path of that preview is not modelled.
    const wfom = /^\/workflows\([^)]+\)\/Microsoft\.Dynamics\.CRM\.(CreateProcessWithWfomJson|RetrieveProcessWithWfomJson|UpdateProcessWithWfomJson)$/.exec(p);
    if (wfom) return failure(404, '0x8006088a', `Resource not found for the segment 'Microsoft.Dynamics.CRM.${wfom[1]}'.`);
    // RetrieveFilteredForms: the forms of one type a user may open, first to last — answered with ids only:
    //   { "value": [ { "@odata.type": "#Microsoft.Dynamics.CRM.systemform", "formid": "<guid>" }, … ] }
    // The user here holds System Administrator, which may open every form, so only the order is modelled, as engine/contract/form-order.js
    // records it measured: by the published `<DisplayConditions Order>`, a form with conditions but no Order after those with one, a
    // form with no conditions after every form that has them; forms that tie come in the order they were created.
    // See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrievefilteredforms
    if (method === 'GET' && /^\/systemforms\/Microsoft\.Dynamics\.CRM\.RetrieveFilteredForms\(EntityLogicalName=@e,FormType=@t,User=@u\)$/.test(p)) {
      // Its three parameter aliases, each as the SDK sends it: `@e='contoso_task'`, `@t=2`, and the user as a reference,
      // `@u={'@odata.id':'systemusers(<id>)'}`. The one user modelled is the maker (System Administrator, who may open every form).
      for (const option of Object.keys(query)) if (!['@e', '@t', '@u'].includes(option)) throw new Unmodelled(`the parameter ${option} is not modelled on ${p}`);
      const named = /^'([A-Za-z_]\w*)'$/.exec(String(query['@e'] || ''));
      const user = new RegExp(`^\\{'@odata\\.id':'systemusers\\((${GUID_TEXT})\\)'\\}$`).exec(String(query['@u'] || ''));
      if (!named || !/^\d+$/.test(String(query['@t'] || ''))) throw new Unmodelled(`the parameters @e=${query['@e']}, @t=${query['@t']} of ${p} are not modelled`);
      if (!user || bare(user[1]) !== IDS.user) throw new Unmodelled(`the user @u=${query['@u']} of ${p} is not modelled: only the maker is`);
      const entity = lc(named[1]);
      const type = Number(query['@t']);
      const rank = (xml) => {
        const conditions = /<DisplayConditions\b([^>]*)>/i.exec(String(xml || ''));
        if (!conditions) return [2, 0];
        const order = /\bOrder="(-?\d+)"/i.exec(conditions[1]);
        return order ? [0, Number(order[1])] : [1, 0];
      };
      const forms = [...rowsOf('systemforms').values()]
        .filter((row) => row.published && lc(row.published.objecttypecode) === entity && Number(row.published.type) === type && row.published.formactivationstate === 1)
        .map((row, at) => ({ id: row.id, at, rank: rank(row.published.formxml) }))
        .sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1] || a.at - b.at);
      return json(200, { value: forms.map((f) => ({ '@odata.type': '#Microsoft.Dynamics.CRM.systemform', formid: f.id })) });
    }
    if (method === 'POST' && p === '/$batch') return batch(body, headers);
    // CreateMultiple on a table's entity set: { "Targets": [ { "@odata.type": "Microsoft.Dynamics.CRM.contoso_project", …columns } ] } ->
    // { "Ids": [ "<guid>", … ] }, in the order of the targets. It is one transaction: a target that fails creates none of them.
    // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/createmultiple
    const createMultiple = /^\/([A-Za-z_]\w*)\/Microsoft\.Dynamics\.CRM\.CreateMultiple$/.exec(p);
    if (method === 'POST' && createMultiple) {
      const saved = snapshotState();
      const ids = [];
      for (const target of body.Targets || []) {
        const record = { ...target };
        delete record['@odata.type'];
        const res = createRow(createMultiple[1], record, headers);
        if (res.statusCode >= 300) { restoreState(saved); return res; }
        ids.push(/\(([^)]+)\)$/.exec(res.headers['odata-entityid'])[1]);
      }
      return json(200, { Ids: ids });
    }
    // InsertStatusValue { EntityLogicalName, AttributeLogicalName: "statuscode", Label, StateCode, Value? } adds a status reason under a state,
    // and InsertOptionValue { EntityLogicalName, AttributeLogicalName, Label, Value? } an option; each answers the value it was given (or
    // the next free one): `{ "NewOptionValue": 100000000 }`. A value that is already an option is refused.
    // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/insertstatusvalue
    if (method === 'POST' && (p === '/InsertStatusValue' || p === '/InsertOptionValue')) {
      const table = metadata.tables.get(lc(body.EntityLogicalName));
      const attribute = table && table.Attributes.get(lc(body.AttributeLogicalName));
      if (!attribute || !attribute.OptionSet) return failure(404, '0x80040217', `attribute ${body.EntityLogicalName}.${body.AttributeLogicalName} Does Not Exist`);
      const options = attribute.OptionSet.Options;
      const value = body.Value !== undefined && body.Value !== null ? Number(body.Value) : Math.max(100000000 - 1, ...options.map((o) => o.Value)) + 1;
      if (options.some((o) => o.Value === value)) return failure(400, '0x80047007', `An option with the value ${value} already exists.`);
      options.push({ Value: value, Label: metadata.label(body.Label), Description: metadata.label(null), Color: body.Color === undefined ? null : body.Color, IsManaged: false, ExternalValue: null, ...(p === '/InsertStatusValue' ? { State: Number(body.StateCode) } : {}) });
      return json(200, { NewOptionValue: value });
    }
    // SaveSettingValue { SettingName, Value, AppUniqueName?, SolutionUniqueName? }: an app-scoped value is the `appsettings` row of that
    // app and definition, written to the app's SAVED layer (a publish of the app makes it effective — the build's AI step relies on that,
    // sdk-build.js 8b); without an app it is the organization's value. RetrieveSetting(SettingName='x',AppUniqueName='y') answers the
    // EFFECTIVE value — the published app override, else the organization's, else the definition's default — as
    // `{ "SettingDetail": { "Value": "true", "DataType": 2 } }`.
    // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/savesettingvalue
    // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/retrievesetting
    if (method === 'POST' && p === '/SaveSettingValue') {
      const definition = settingDefinition(body.SettingName);
      if (!definition) return failure(404, '0x80040217', `settingdefinition With Name = ${body.SettingName} Does Not Exist`);
      if (body.AppUniqueName) {
        const app = [...rowsOf('appmodules').values()].find((row) => lc(row.data.uniquename) === lc(body.AppUniqueName));
        if (!app) return failure(404, '0x80040217', `appmodule With UniqueName = ${body.AppUniqueName} Does Not Exist`);
        const held = [...rowsOf('appsettings').values()].find((row) => bare(row.data._parentappmoduleid_value) === app.id && bare(row.data._settingdefinitionid_value) === definition.id);
        if (held) { held.data.value = String(body.Value); held.version = nextVersion(); held.data.versionnumber = held.version; } else insertRow('appsettings', { _parentappmoduleid_value: app.id, _settingdefinitionid_value: definition.id, value: String(body.Value), uniquename: `${app.data.uniquename}_${definition.data.uniquename}` });
      } else {
        const held = [...rowsOf('organizationsettings').values()].find((row) => bare(row.data._settingdefinitionid_value) === definition.id);
        if (held) held.data.value = String(body.Value); else insertRow('organizationsettings', { _settingdefinitionid_value: definition.id, value: String(body.Value), uniquename: definition.data.uniquename });
      }
      return noContent();
    }
    const setting = /^\/RetrieveSetting\((.*)\)$/.exec(p);
    if (method === 'GET' && setting) {
      // SettingName is required, AppUniqueName optional; nothing else is a parameter of the function.
      const args = functionParameters(setting[1], ['SettingName', 'AppUniqueName'], ['SettingName'], 'RetrieveSetting');
      const definition = settingDefinition(args.SettingName);
      if (!definition) return failure(404, '0x80040217', `settingdefinition With Name = ${args.SettingName} Does Not Exist`);
      const appUnique = args.AppUniqueName;
      const app = appUnique && [...rowsOf('appmodules').values()].find((row) => lc(row.data.uniquename) === lc(appUnique));
      const override = app && [...rowsOf('appsettings').values()].find((row) => row.published && bare(row.published._parentappmoduleid_value) === app.id && bare(row.published._settingdefinitionid_value) === definition.id);
      const org = [...rowsOf('organizationsettings').values()].find((row) => bare(row.data._settingdefinitionid_value) === definition.id);
      const value = override ? override.published.value : org ? org.data.value : definition.data.defaultvalue;
      return json(200, { SettingDetail: { Name: definition.data.uniquename, Value: value, DataType: definition.data.datatype } });
    }
    return null;
  }
  const settingDefinition = (name) => [...rowsOf('settingdefinitions').values()].find((row) => lc(row.data.uniquename) === lc(name));
  // A function's parameters in its path, `Name='text'` pairs (a quote inside doubled: 'O''Neil') separated by commas, checked against
  // the ones it takes BEFORE anything is resolved: an unknown, repeated or missing required parameter, or a value that is not a text
  // literal (an alias, a number), is not modelled — never answered as though the parameter were simply not given.
  // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/use-web-api-functions#passing-parameters-to-a-function
  function functionParameters(text, allowed, required, where) {
    const params = {};
    const pair = /\s*(\w+)\s*=\s*'((?:[^']|'')*)'\s*(,|$)/y;
    let at = 0;
    while (at < text.length) {
      pair.lastIndex = at;
      const m = pair.exec(text);
      if (!m || (m[3] === ',' && pair.lastIndex === text.length)) throw new Unmodelled(`the parameters (${text}) of ${where} are not modelled`);
      if (!allowed.includes(m[1]) || Object.prototype.hasOwnProperty.call(params, m[1])) throw new Unmodelled(`the parameter ${m[1]} of ${where} is not modelled`);
      params[m[1]] = m[2].replace(/''/g, "'");
      at = pair.lastIndex;
    }
    for (const name of required) if (!Object.prototype.hasOwnProperty.call(params, name)) throw new Unmodelled(`${where} without its ${name} is not modelled`);
    return params;
  }

  // A component of AddAppComponents, by its type: `{ "@odata.type": "Microsoft.Dynamics.CRM.savedquery", "savedqueryid": "<id>" }` or
  // the older `{ "@odata.id": "savedqueries(<id>)" }`. An app component's type is the solution component type of its kind.
  const APP_COMPONENT_TYPES = { systemform: 60, savedquery: 26, savedqueryvisualization: 59, sitemap: 62, appaction: 10129, entity: 1, uxagentproject: 10200 };
  function componentRef(c) {
    const typed = /Microsoft\.Dynamics\.CRM\.(\w+)$/.exec(String(c['@odata.type'] || ''));
    if (typed) {
      const kind = typed[1];
      if (kind === 'entity') return { id: bare(c.entityid || c.MetadataId), type: 1 };
      const info = SYSTEM_TABLES[kind];
      if (!info || !APP_COMPONENT_TYPES[kind]) throw new Unmodelled(`an app component of type ${kind}`);
      return { id: bare(c[info.id]), type: APP_COMPONENT_TYPES[kind] };
    }
    const ref = /^([A-Za-z_]\w*)\(([^)]+)\)$/.exec(String(c['@odata.id'] || ''));
    if (!ref) throw new Unmodelled(`an app component ${JSON.stringify(c)}`);
    const info = infoOfSet(ref[1]);
    return { id: bare(ref[2]), type: (info && APP_COMPONENT_TYPES[info.logical]) || 1 };
  }

  // ---------------------------------------------------------------------------------------------------------------------------
  // Rows: `/<set>`, `/<set>(<id>)`, `/<set>(<id>)/<navigation>` and `/<set>(<id>)/<navigation>/$ref` — and nothing else. A read is checked
  // against the set's schema first (checkRead); a write may carry only the `$select` of the row it answers with; a navigation must be one
  // the set declares.
  const noQuery = (query, where) => { const options = Object.keys(query || {}); if (options.length) throw new Unmodelled(`the query option ${options[0]} is not modelled on ${where}`); };
  function records(method, p, query, body, headers) {
    const m = /^\/([A-Za-z_]\w*)(?:\(([^)]*)\))?(?:\/(.+))?$/.exec(p);
    if (!m) throw new Unmodelled(`${method} ${p}`);
    const [, set, key, rest] = m;
    const info = infoOfSet(set);
    // The SDK finds a visualization by its column (`$expand=Attribute`), which these rows do not hold: refused in the words of a set that is not there.
    if (!info || (info.rowsOnly && query.$expand)) throw new Unmodelled(`${method} ${p}: no table has the entity set ${set}`);
    if (key !== undefined) idOf(key, `${method} ${p}`);
    // Column security is modelled for reading only: a write to a profile, a permission or a profile's links is not modelled.
    if (method !== 'GET' && Object.values(FIELD_SECURITY_TABLES).some((t) => t.set === set)) throw new Unmodelled(`${method} ${p}: a write to column security is not modelled`);
    if (!key && !rest) {
      if (method === 'GET') {
        const rows = readRows(set, query, { kind: 'collection', where: p });
        if (query.$count !== undefined && (query.$count !== 'true' || query.$top !== undefined)) throw new Unmodelled(`$count=${query.$count} on ${p}`);
        return json(200, { ...(query.$count ? { '@odata.count': Math.min(rows.length, 5000) } : {}), value: rows });
      }
      if (method === 'POST') { checkRead(set, query, 'write', p); return createRow(set, body, headers, query); }
    }
    if (key && !rest) {
      if (method === 'GET') {
        const { expands } = checkRead(set, query, 'single', p);
        // A read by id answers most rows as saved, with their current version — the SDK reads a form right after it creates it
        // (`systemforms(<id>)?$select=formid`, for the token of its next write) and the platform answers it (fake-dataverse.js models the
        // same). A plain collection read normally reads the published layer; type-0 dashboard identity is visible in both.
        // Views and charts included: their create publishes them (createRow), and what this read answers between a later saved edit and
        // its publish has not been measured - this fake answers the saved row.
        const row = rowsOf(set).get(bare(key));
        if (!row) return failure(404, '0x80040217', `${info.logical} With Id = ${key} Does Not Exist`);
        // An app module is the exception: its read by id is the PUBLISHED projection, so a draft that was never published answers 404
        // (measured; helpers/fake-apps-org.js) — which is why the download tells the maker to publish a new app first.
        if (set === 'appmodules' && !row.published) return failure(404, '0x80040217', `appmodule With Id = ${key} Does Not Exist`);
        // So is a type-0 dashboard with a published layer (live-verified): after a saved-only edit its read by id answered the OLD content
        // and the unmoved token. And so is a form of a table (live-verified for a Main form on 9.2.26115.1): right after its create the
        // read by id answered the tab and section captions blank, and after a saved-only edit the old content and token — the same
        // published layer the plain collection read answers. The older model (`formCreateUnpublished`) keeps the saved row it answered.
        const dashboardPublished = set === 'systemforms' && Number(row.data.type) === 0 && !!row.published;
        const formPublished = set === 'systemforms' && isTableForm(row) && !legacyForms && !!row.published;
        const filePublished = set === 'webresourceset' && !!options.webResourceLayers && !!row.published;
        const data = set === 'appmodules' || dashboardPublished || formPublished || filePublished ? row.published : row.data;
        const shaped = shape(row, data, query, info, { saved: !dashboardPublished && !formPublished && !filePublished });
        if (info.layered && !listOf(query.$select || '').includes('componentstate')) delete shaped.componentstate;
        // `dashboardCaptionWindowReads`: the window after a create closes by itself once that many plain reads have answered it.
        if (dashboardPublished && row.createdContent && options.dashboardCaptionWindowReads) {
          row.windowReads = (row.windowReads || 0) + 1;
          if (row.windowReads >= options.dashboardCaptionWindowReads) { row.published = row.createdContent; delete row.createdContent; }
        }
        // The checked `$expand` is applied as on a collection read: the lookup's row embedded, narrowed by its own `$select`.
        return json(200, withExpands(shaped, data, expands), { etag: shaped['@odata.etag'] });
      }
      if (method === 'PATCH') { checkRead(set, query, 'write', p); return updateRow(set, key, body, headers, query); }
      if (method === 'DELETE') { noQuery(query, p); return deleteRow(set, key, headers); }
    }
    if (key && rest) {
      const schema = schemaOf(set);
      const ref = /^([A-Za-z_]\w*)(?:\(([^)]+)\))?\/\$ref$/.exec(rest);
      if (ref && !schema.navigations[ref[1]]) throw new Unmodelled(`${info.logical} has no navigation ${ref[1]} (${method} ${p})`);
      if (ref && method === 'POST') {
        noQuery(query, p);
        const target = /\/([A-Za-z_]\w*)\(([^)]+)\)$/.exec(String(body['@odata.id'] || ''));
        if (!target || target[1] !== schema.navigations[ref[1]]) throw new Unmodelled(`cannot read the reference ${JSON.stringify(body)} for ${ref[1]}`);
        idOf(target[2], `the reference of ${p}`);
        // An N:N link that exists already is refused as a duplicate, as Dataverse does (sdk-build.js ensureAppAvailableToRole relies on it
        // and treats the refusal as "already linked").
        if (associations.some((a) => a.id === bare(key) && a.nav === ref[1] && a.toId === bare(target[2]))) return failure(400, '0x80040237', 'Cannot insert duplicate key.');
        associations.push({ set, id: bare(key), nav: ref[1], toSet: target[1], toId: bare(target[2]) });
        return noContent();
      }
      if (ref && method === 'DELETE') {
        for (const option of Object.keys(query)) if (option !== '$id') throw new Unmodelled(`the query option ${option} is not modelled on ${p}`);
        const toId = idOf(ref[2] || (/\(([^)]+)\)$/.exec(String(query.$id || '')) || [])[1], `DELETE ${p}`);
        const at = associations.findIndex((a) => a.id === bare(key) && a.nav === ref[1] && a.toId === toId);
        if (at === -1) return failure(404, '0x80040217', 'The association does not exist.');
        associations.splice(at, 1);
        return noContent();
      }
      const nav = /^([A-Za-z_]\w*)$/.exec(rest);
      if (nav && method === 'GET') {
        const target = schema.navigations[nav[1]];
        if (!target) throw new Unmodelled(`${info.logical} has no navigation ${nav[1]} (GET ${p})`);
        // The related rows, by the link either side made, answered as rows of the related set (its own schema, its own options).
        const linked = associations
          .filter((a) => a.nav === nav[1] && ((a.set === set && a.id === bare(key)) || (a.toSet === set && a.toId === bare(key))))
          .map((a) => rowsOf(target).get(a.set === set && a.id === bare(key) ? a.toId : a.id))
          .filter(Boolean);
        return json(200, { value: answerRows(target, linked, query, { saved: true, kind: 'navigation', where: p }) });
      }
    }
    throw new Unmodelled(`${method} ${p}`);
  }

  // ---------------------------------------------------------------------------------------------------------------------------
  // `$batch`: one change set, run atomically — every operation is applied to a copy of the state, and the copy is kept only when all
  // of them succeed; the answer then names every operation's status, or only the one that failed. Change sets of page rows go to the
  // page fake whole.
  // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/execute-batch-operations-using-web-api#change-sets
  async function batch(text) {
    const operations = parseBatch(String(text));
    if (operations.length && operations.every((op) => PAGE_PATH.test(pathOf(op.path)))) {
      const res = await pageServer.receiveBatch(`${PAGE_API}/$batch`, String(text));
      return { statusCode: res.status, headers: { 'content-type': 'multipart/mixed; boundary=batchresponse_00000000-0000-0000-0000-000000000001', ...(res.headers || {}) }, body: typeof res.body === 'string' ? res.body : JSON.stringify(res.body) };
    }
    const saved = snapshotState();
    const statuses = [];
    for (const op of operations) {
      // eslint-disable-next-line no-await-in-loop
      const res = await dispatch(op.method, op.path, op.body, op.headers);
      if (res.statusCode < 200 || res.statusCode >= 300) {
        restoreState(saved);
        return batchAnswer([{ contentId: op.contentId, status: res.statusCode, body: res.body }]);
      }
      statuses.push({ contentId: op.contentId, status: res.statusCode, headers: res.headers, ...(serviceRepresentation && res.body ? { body: boundEcho(op, res.body) } : {}) });
    }
    return batchAnswer(statuses);
  }

  // A create part's representation also names each lookup the part bound (`"CustomAPIId@odata.bind": "/customapis(<id>)"` ->
  // `"_customapiid_value": "<id>"`) although only the primary key was selected: the live-captured change set answer of a new
  // Custom API child carries it (helpers/managed-batch.js reqPart). Measured for a change set part only, so modelled there only.
  function boundEcho(op, text) {
    if (op.method !== 'POST' || !op.body || typeof op.body !== 'object') return text;
    const binds = Object.entries(op.body).filter(([k, v]) => k.endsWith('@odata.bind') && typeof v === 'string');
    if (!binds.length) return text;
    const out = JSON.parse(text);
    for (const [k, v] of binds) { const id = /\(([^)]+)\)$/.exec(v); if (id) out[`_${k.slice(0, -'@odata.bind'.length).toLowerCase()}_value`] = bare(id[1]); }
    return JSON.stringify(out);
  }
  // The operations of a `$batch` request, as the SDK renders it (boundaries differ per request):
  //   --batch_<id>
  //   Content-Type: multipart/mixed;boundary=changeset_<id>
  //
  //   --changeset_<id>
  //   Content-Type: application/http
  //   Content-Transfer-Encoding: binary
  //   Content-ID: 1
  //
  //   POST https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='contoso_item')/Attributes HTTP/1.1
  //   Content-Type: application/json;type=entry
  //   MSCRM.SolutionUniqueName: ContosoKitchen
  //
  //   {"@odata.type":"Microsoft.Dynamics.CRM.StringAttributeMetadata",…}
  //   --changeset_<id>--
  //   --batch_<id>--
  // RFC 2046: the CRLF before a delimiter belongs to the delimiter, not to the body.
  function parseBatch(text) {
    const outer = (/^--(\S+)/.exec(text) || [])[1];
    const inner = (/Content-Type:\s*multipart\/mixed;\s*boundary=(\S+)/i.exec(text) || [])[1];
    const boundary = inner || outer;
    if (!boundary) throw new Unmodelled('a $batch body without a boundary');
    return text.split(`--${boundary}`).slice(1).filter((segment) => !segment.startsWith('--')).map((segment) => {
      const mimeEnd = segment.search(/\r?\n\r?\n/);
      const mime = segment.slice(0, mimeEnd);
      const http = segment.slice(mimeEnd).replace(/^\r?\n\r?\n/, '');
      const headEnd = http.search(/\r?\n\r?\n/);
      const head = (headEnd === -1 ? http : http.slice(0, headEnd)).split(/\r?\n/);
      const [, method, url] = /^(\w+) (\S+) HTTP\/1\.1$/.exec(head[0]) || [];
      if (!method) throw new Unmodelled(`a $batch part without a request line: ${JSON.stringify(head[0])}`);
      const headers = {};
      for (const line of head.slice(1)) {
        const colon = line.indexOf(':');
        if (colon > 0) headers[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
      }
      const payload = headEnd === -1 ? '' : http.slice(headEnd).replace(/^\r?\n\r?\n/, '').replace(/\r?\n$/, '');
      const parsed = new URL(url, origin);
      const where = decodeURIComponent(parsed.pathname + parsed.search).replace(API_ROOT, '');
      // A part's body is JSON when its Content-Type says so; a file's content (a page's source) is kept as the text it is.
      const contentType = (Object.entries(headers).find(([k]) => lc(k) === 'content-type') || [])[1] || '';
      const body = !payload ? undefined : /json/i.test(contentType) ? JSON.parse(payload) : payload;
      return { contentId: (/^Content-ID:\s*(\S+)/im.exec(mime) || [])[1], method, path: where, headers, body };
    });
  }
  // The answer to a change set: the platform's own boundaries, one part per operation (or only the one that failed), Content-ID echoed.
  function batchAnswer(parts) {
    const outer = `batchresponse_${randomUUID()}`;
    const inner = `changesetresponse_${randomUUID()}`;
    const text = [
      `--${outer}`,
      `Content-Type: multipart/mixed; boundary=${inner}`,
      '',
      ...parts.map((part) => (serviceRepresentation ? servicePart(inner, part) : [
        `--${inner}`,
        'Content-Type: application/http',
        'Content-Transfer-Encoding: binary',
        `Content-ID: ${part.contentId}`,
        '',
        `HTTP/1.1 ${part.status} ${part.status < 300 ? (part.status === 204 ? 'No Content' : 'OK') : 'Bad Request'}`,
        ...Object.entries(part.headers || {}).filter(([k]) => /^(odata-entityid|location|etag)$/i.test(k)).map(([k, v]) => `${k === 'odata-entityid' ? 'OData-EntityId' : k}: ${v}`),
        'OData-Version: 4.0',
        ...(part.status >= 300 && part.body ? ['Content-Type: application/json; odata.metadata=minimal', '', String(part.body)] : ['']),
        '',
      ].join('\r\n'))),
      `--${inner}--`,
      `--${outer}--`,
      '',
    ].join('\r\n');
    return { statusCode: 200, headers: { 'content-type': `multipart/mixed; boundary=${outer}`, 'odata-version': '4.0' }, body: text };
  }
  // One part of a change set's answer as the service writes it (helpers/managed-batch.js holds the live capture):
  //   HTTP/1.1 201 Created
  //   Preference-Applied: return=representation
  //   Cache-Control: no-store
  //   Content-Type: application/json; odata.metadata=minimal
  //   OData-Version: 4.0
  //   <blank>
  //   {"@odata.context":"<api>/$metadata#customapirequestparameters(customapirequestparameterid)/$entity","@odata.etag":"W/\"…\"",…}
  // an update's part (200 OK) leads with its `ETag`; a 204 part has no body.
  const REASONS = { 200: 'OK', 201: 'Created', 204: 'No Content', 400: 'Bad Request', 404: 'Not Found', 412: 'Precondition Failed' };
  const PART_HEADER_NAMES = { etag: 'ETag', 'odata-entityid': 'OData-EntityId', 'preference-applied': 'Preference-Applied', 'cache-control': 'Cache-Control', 'content-type': 'Content-Type', 'odata-version': 'OData-Version' };
  function servicePart(inner, part) {
    const headers = Object.entries(part.headers || {}).filter(([k]) => PART_HEADER_NAMES[k.toLowerCase()]);
    const order = ['etag', 'odata-entityid', 'preference-applied', 'cache-control', 'content-type', 'odata-version'];
    headers.sort((a, b) => order.indexOf(a[0].toLowerCase()) - order.indexOf(b[0].toLowerCase()));
    const failed = part.status >= 300;
    return [
      `--${inner}`,
      'Content-Type: application/http',
      'Content-Transfer-Encoding: binary',
      `Content-ID: ${part.contentId}`,
      '',
      `HTTP/1.1 ${part.status} ${REASONS[part.status] || 'Error'}`,
      ...(failed ? ['Content-Type: application/json; odata.metadata=minimal', 'OData-Version: 4.0'] : headers.map(([k, v]) => `${PART_HEADER_NAMES[k.toLowerCase()]}: ${v}`)),
      '',
      part.body ? String(part.body) : '',
    ].join('\r\n');
  }
  // The whole environment, for a change set to roll back to.
  const snapshotState = () => structuredClone({ sets, associations, tables: metadata.tables, relationships: metadata.relationships, optionSets: metadata.optionSets });
  function restoreState(saved) {
    for (const [target, source] of [[sets, saved.sets], [metadata.tables, saved.tables], [metadata.relationships, saved.relationships], [metadata.optionSets, saved.optionSets]]) {
      target.clear();
      for (const [k, v] of source) target.set(k, v);
    }
    associations.splice(0, associations.length, ...saved.associations);
  }

  // ---------------------------------------------------------------------------------------------------------------------------
  // Paging, opt-in (`org.pageReads`): the fake answers every collection whole, as the platform does for a small one, unless a test
  // asks for a read to come in pages. A matched GET answering more than `size` rows is answered with the first `size` and a link to
  // the rest, on the same path with the same query and a `$skiptoken` added, as the platform links its pages, e.g.
  //   GET /settingdefinitions?$select=…&$filter=…   -> { "value": [ <row 1> ], "@odata.nextLink": "<origin>/api/data/v9.2/settingdefinitions?$select=…&$filter=…&$skiptoken=page2-1" }
  //   GET <that link>                              -> { "value": [ <row 2> ] }
  // `fail` answers the page of that number (2 and on) with that HTTP status instead, every time it is asked. A token the fake did not
  // hand out is not a page: it goes to the dispatch, which refuses the unknown query option as unmodelled.
  // https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query/page-results
  const paging = { match: null, size: 0, fail: null, pages: new Map(), next: 1 };
  function pageReads({ match, size = 1, fail = null } = {}) {
    Object.assign(paging, { match: match || null, size, fail });
  }
  const SKIPTOKEN = /[?&]\$skiptoken=(page\d+-\d+)$/;
  function pageOf(where) {
    const token = SKIPTOKEN.exec(where);
    return token && paging.pages.has(token[1]) ? paging.pages.get(token[1]) : null;
  }
  function paged(method, where, rawUrl, answer) {
    if (method !== 'GET' || !paging.match || !paging.match(where) || !answer || answer.statusCode !== 200) return answer;
    const body = JSON.parse(answer.body);
    if (!Array.isArray(body.value) || body.value.length <= paging.size) return answer;
    const run = paging.next++;
    const chunks = [];
    for (let i = 0; i < body.value.length; i += paging.size) chunks.push(body.value.slice(i, i + paging.size));
    const linkOf = (n) => `${rawUrl}&$skiptoken=page${run}-${n}`;
    chunks.forEach((rows, index) => {
      if (index === 0) return;
      const number = index + 1;
      const page = { ...body, value: rows };
      if (index < chunks.length - 1) page['@odata.nextLink'] = linkOf(number + 1);
      else delete page['@odata.nextLink'];
      paging.pages.set(`page${run}-${number}`, paging.fail && paging.fail.page === number
        ? failure(paging.fail.status, '0x80040216', 'scripted failure of a later page')
        : json(200, page));
    });
    return json(200, { ...body, value: chunks[0], '@odata.nextLink': linkOf(2) });
  }

  // ---------------------------------------------------------------------------------------------------------------------------
  // The transport: `request({ url, method, headers, body })` -> `{ statusCode, headers, body }`, as host/dataverse-auth.js makeRequest.
  async function request({ url, method, headers, body }) {
    const parsed = new URL(url);
    if (parsed.origin !== origin) throw new Error(`fake-lifecycle-org: a request to another origin: ${url}`);
    const where = decodeURIComponent(parsed.pathname + parsed.search).replace(API_ROOT, '');
    const type = (Object.entries(headers || {}).find(([k]) => lc(k) === 'content-type') || [])[1] || '';
    let parsedBody;
    if (body !== undefined && body !== null && body !== '') {
      if (Buffer.isBuffer(body) && !/json/i.test(type)) parsedBody = body;
      else if (/json/i.test(type) || !type) parsedBody = JSON.parse(String(body));
      else parsedBody = String(body);
    }
    const recorded = { method, path: where, body: parsedBody, headers };
    if (method === 'POST' && pathOf(where) === '/$batch') {
      try { recorded.operations = parseBatch(String(body)); } catch { /* recorded as sent; the dispatch below names the failure */ }
    }
    requests.push(recorded);
    const page = method === 'GET' ? pageOf(where) : null;
    if (page) {
      recorded.status = page.statusCode;
      return clone(page);
    }
    try {
      const answer = paged(method, where, url, await dispatch(method, where, parsedBody, headers));
      recorded.status = answer && answer.statusCode;
      // The service says when it answered a create, on its own clock: everything here is made at one moment. `dates: false`: not said, as in recordings made before this said it.
      if (options.dates !== false && method === 'POST' && answer && answer.headers && answer.headers['odata-entityid']) answer.headers.date = 'Thu, 01 Oct 2026 00:00:00 GMT';
      return answer;
    } catch (error) {
      if (error && error.refusal) { recorded.status = error.refusal.statusCode; return error.refusal; }
      unexpected.push(`${method} ${where}: ${error && error.message}`);
      return failure(501, '0x80040265', `fake-lifecycle-org does not model ${method} ${where}: ${error && error.message}`);
    }
  }

  // ---------------------------------------------------------------------------------------------------------------------------
  // What a test reads.
  const resourceOf = (path) => pathOf(path).replace(/^\//, '').replace(/\((?:[^()']|'[^']*')*\)/g, '');
  // Every request that changed something since `mark`, a `$batch` as its operations.
  function writes(since = 0) {
    return requests.slice(since).flatMap((r) => {
      if (r.method === 'GET') return [];
      if (r.operations) return r.operations.filter((op) => op.method !== 'GET').map((op) => ({ ...op, batched: true }));
      return [r];
    });
  }
  // `METHOD resource` per write ("POST EntityDefinitions/Attributes", "PATCH savedqueries", "POST PublishXml").
  const writeNames = (since = 0) => writes(since).map((w) => `${w.method} ${resourceOf(w.path)}`);
  const countBy = (list) => list.reduce((acc, name) => { acc[name] = (acc[name] || 0) + 1; return acc; }, {});
  // Reads by `GET resource`, for a budget.
  const readNames = (since = 0) => requests.slice(since).filter((r) => r.method === 'GET').map((r) => `GET ${resourceOf(r.path)}`);

  // Everything the environment holds, by IDENTITY, named so two inventories can be compared: what was made and what was deleted (a
  // teardown must take it back to the seed). What each artifact HOLDS is contents()'s to compare.
  function inventory() {
    const label = (t) => t.LogicalName;
    const out = {
      tables: [...metadata.tables.values()].map(label).sort(),
      columns: Object.fromEntries([...metadata.tables.values()].map((t) => [t.LogicalName, [...t.Attributes.keys()].sort()])),
      keys: Object.fromEntries([...metadata.tables.values()].filter((t) => t.Keys.size).map((t) => [t.LogicalName, [...t.Keys.keys()].sort()])),
      relationships: [...metadata.relationships.values()].map((r) => r.SchemaName).sort(),
      optionSets: [...metadata.optionSets.values()].map((s) => s.Name).sort(),
      rows: {},
      solutionComponents: componentRows().filter((c) => !isCreationRecord(c.data.objectid)).map((c) => `${c.data._solutionid_value} ${c.data.componenttype} ${c.data.objectid}`).sort(),
      associations: associations.map((a) => `${a.set}(${a.id}) ${a.nav} ${a.toSet}(${a.toId})`).sort(),
      pages: [...pageServer.state.projects.keys()].sort(),
      pageFiles: [...pageServer.state.files.keys()].sort(),
      pageMessages: [...pageServer.state.messages.keys()].sort(),
    };
    // A row is named by its id and name; the rows that have no name of their own — a role's grant, a component of a solution or of an
    // app — by what they link, so two inventories compare what the environment holds and not the ids a replace minted.
    const describe = {
      roleprivilegescollection: (d) => `${d.roleid} ${d.privilegeid} ${d.privilegedepthmask}`,
      solutioncomponents: (d) => `${d._solutionid_value} ${d.componenttype} ${d.objectid}`,
      appmodulecomponents: (d) => `${d._appmoduleidunique_value} ${d.componenttype} ${d.objectid}`,
      appsettings: (d) => `${d._parentappmoduleid_value} ${d._settingdefinitionid_value} ${d.value}`,
    };
    for (const [set, rows] of sets) {
      const info = infoOfSet(set);
      const named = [...rows.values()].filter((row) => !isCreationRecord(row.id) && !isCreationRecord(row.data.objectid));
      if (!named.length) continue;
      out.rows[set] = named.map((row) => (describe[set] ? describe[set](row.data) : `${row.id} ${info && info.name ? row.data[info.name] : ''}`.trim())).sort();
    }
    return out;
  }

  // Everything the environment holds BY CONTENT, keyed by identity — the proof that a command left another maker's work (and the
  // system's own rows and definitions) as it found it, where `inventory()` only proves what exists:
  //   `row <set> <id>`          a row's saved AND published layers, whole: a view's FetchXML and LayoutXML, a form's XML, a web resource's
  //                             content, a setting's value, a role's grant, a sample row's columns
  //   `table <logical>`         a definition whole: its columns (with their lengths, formats, ranges and option sets), keys and privileges
  //   `relationship <schema>` · `optionset <name>` (with its options) · `link <set>(<id>) <navigation> <set>(<id>)` (an N:N link)
  //   `page <id>` · `page file <id>` · `page message <id>` · `page published <id>`   a generative page, its files' content, its
  //                             conversation, and what its last publish made live
  // Each entry is `{ label, content }`, the content canonical (keys sorted, Maps as objects, bytes as base64). Nothing is normalized:
  // a row's `versionnumber` and `modifiedon` move on every write, and a publish that names a row moves its version — either is touching it.
  function contents() {
    const canon = (value) => {
      if (value instanceof Map) return canon(Object.fromEntries(value));
      if (value instanceof Set) return [...value].map(canon).sort();
      if (Buffer.isBuffer(value) || value instanceof Uint8Array) return { base64: Buffer.from(value).toString('base64') };
      if (Array.isArray(value)) return value.map(canon);
      if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canon(value[key])]));
      return value;
    };
    const out = {};
    for (const [set, rows] of sets) {
      const info = infoOfSet(set);
      for (const row of rows.values()) {
        if (isCreationRecord(row.id) || isCreationRecord(row.data.objectid)) continue;
        const name = info && info.name ? row.data[info.name] : null;
        out[`row ${set} ${row.id}`] = { label: `${set} ${row.id}${name ? ` "${name}"` : ''}`, content: canon({ saved: row.data, published: row.published }) };
      }
    }
    for (const table of metadata.tables.values()) out[`table ${table.LogicalName}`] = { label: `table ${table.LogicalName}`, content: canon(table) };
    for (const r of metadata.relationships.values()) out[`relationship ${r.SchemaName}`] = { label: `relationship ${r.SchemaName}`, content: canon(r) };
    for (const set of metadata.optionSets.values()) out[`optionset ${set.Name}`] = { label: `global option set ${set.Name}`, content: canon(set) };
    for (const a of associations) {
      const key = `link ${a.set}(${a.id}) ${a.nav} ${a.toSet}(${a.toId})`;
      out[key] = { label: key, content: true };
    }
    const pages = pageServer.state;
    for (const [id, project] of pages.projects) out[`page ${id}`] = { label: `page ${id} "${project.name}"`, content: canon(project) };
    for (const [id, file] of pages.files) out[`page file ${id}`] = { label: `page file ${id} "${file.filename}"`, content: canon(file) };
    for (const [id, message] of pages.messages) out[`page message ${id}`] = { label: `page message ${id}`, content: canon(message) };
    for (const [id, published] of pageServer.publishedPages) out[`page published ${id}`] = { label: `the published page ${id}`, content: canon(published) };
    return out;
  }

  return {
    origin,
    API,
    request,
    requests,
    unexpected,
    publishes,
    metadata,
    pageServer,
    associations,
    solutionComponents: () => componentRows().map((c) => clone(c.data)),
    rowsOf,
    infoOfSet,
    IDS,
    mark: () => requests.length,
    since: (mark) => requests.slice(mark),
    writes,
    writeNames,
    writeCounts: (since = 0) => countBy(writeNames(since)),
    readNames,
    readCounts: (since = 0) => countBy(readNames(since)),
    inventory,
    contents,
    creationRecords: () => [...rowsOf('webresourceset').values()].filter((row) => isCreationRecord(row.id)).map((row) => row.data),
    // Rows whose saved layer holds a change no publish has copied: by version, and for a type-0 dashboard also by content, since an
    // app publish makes its two tokens one without copying it (see publish above).
    // A systemform is unpublished while its published content differs from its saved one, whatever the tokens say: an app's publish
    // equalises a held form's or dashboard's tokens without publishing its content (see the header). Every column counts but the
    // ones a write or a publish stamps on its own.
    // The saved layer of a row falls back to its published one, as the service was seen to do to web resources by itself.
    loseSaved: (set, id) => { const row = rowsOf(set).get(bare(id)); row.data = clone(row.published); row.publishedVersion = versionOf(row.id); row.version = versionOf(row.id); row.data.versionnumber = row.version; },
    unpublished: () => [...sets].flatMap(([set, rows]) => (isLayered(set) ? [...rows.values()].filter((row) => row.publishedVersion !== row.version
      || (set === 'systemforms' && row.published && [...new Set([...Object.keys(row.data), ...Object.keys(row.published)])]
        .some((k) => !['versionnumber', 'publishedon', 'modifiedon'].includes(k) && JSON.stringify(row.published[k] ?? null) !== JSON.stringify(row.data[k] ?? null)))).map((row) => `${set} ${row.data.name || row.id}`) : [])),
    // A row by name, saved layer: what the platform holds whatever is published.
    find: (set, predicate) => [...rowsOf(set).values()].filter((row) => !isCreationRecord(row.id)).map((row) => row.data).filter(predicate),
    // What a test sets up that no lifecycle request makes (a column security profile, its permissions, a second user): a row put in
    // place as the platform holds it, and a component put in a solution, without a request — so neither is counted as a write.
    callerPrivileges,
    seedRow: (set, data, { published = false } = {}) => clone(insertRow(set, data, { published }).data),
    seedComponent: (solutionName, component) => addComponentByName(solutionName, component),
    // The table the platform makes when it activates a business process flow (see `processFlowTables`), for a flow a test seeds as a row.
    seedProcessFlowTable: (logical) => processFlowTable(String(logical).toLowerCase()),
    pageReads,
  };
}

module.exports = { createLifecycleOrg, SYSTEM_TABLES, RECORD_SCHEMA, IDS, ROUTES, SERVICE_ROLE_PRIVILEGES };
