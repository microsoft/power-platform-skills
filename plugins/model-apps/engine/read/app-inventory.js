'use strict';
// What the app download reads about the app itself besides its pages and tables: the tables, icons and links its sitemap names
// (collectSitemap), its command bar, shell settings and the descriptions of its components, and the field security profiles a
// rebuild would not bring. Each read goes through the SDK it is handed; what cannot be read is reported, not left out quietly.
const { requestClientOf } = require('../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { withDescription } = require('../features/app/hydrate-spec.js');
const { omission } = require('../contract/managed-restore-report.js');
const { isRestrictedSolution } = require('../managed/system-solutions.js');
const { isPlatformIconRef, webResourceNameFromRef } = require('../contract/app-spec.js');
const { odataGuid, idComparisonKey, InvalidODataGuid } = require('../contract/odata-guid.js');
const { APP_COMPONENT_ENTITY_SOURCES, appComponentRows, currentAppLayer, prepareReads: prepareComponentReads } = require('../managed/app-components.js');
const { SYSTEM_ADMIN_PROFILE_ID, SYSTEM_ADMIN_PROFILE_NAME } = require('../features/tables/schema-feature-contract.js');
const { compareText } = require('../contract/compare-text.js');
const { compareArtifacts, rowsByIds, prepareReads: prepareBasicReads } = require('./download-basics.js');
const { diagnosticText } = require('../contract/token-shapes.js');
const { lazyFunctions, PREPARE } = require('../support/lazy-functions.js'); const { familiesOf, [PREPARE]: loadFamilies } = lazyFunctions(() => require('../support/sdk-families.js')); // the SDK's members where the SDK places them
const { odataLit, [PREPARE]: loadOData } = lazyFunctions(() => require('../contract/odata.js'));

// The distinct entity logical names + icon web-resource NAMES referenced by the app's sitemap. Returns
// TWO name sets:
//   `icons`     - BARE-NAME icon references (a locally-declared image web resource); fetched and
//                 re-emitted as webResources[] so the build recreates them (existing behavior).
//   `customRefs`- web-resource NAMES extracted from a PLATFORM icon/vectorIcon PATH reference
//                 (`/WebResources/<name>` or `$webresource:<name>`) on ANY area/subarea icon OR
//                 vectorIcon. These are fetched too - but re-declared ONLY when the WR is CUSTOM
//                 (unmanaged) - so a modern custom nav icon referenced by PATH survives a cross-env
//                 rebuild (previously the path was a dangling reference: the WR was never recreated on
//                 a target env that lacked it). An OOB/system path (a managed WR, or a virtual
//                 `/_imgs/...` image that isn't a real web resource) resolves to nothing / a managed WR
//                 and is left as a bare reference (it exists on every env / travels with its managed
//                 solution).
function collectSitemap(app) {
  const entities = new Set();
  const icons = new Set();
  const customRefs = new Set();
  const navRefs = new Set();   // web resources a URL SUBAREA targets (non-image types allowed)
  const addIcon = (v) => { if (!v) return; if (isPlatformIconRef(v)) { const n = webResourceNameFromRef(v); if (n) customRefs.add(n); } else icons.add(v); };
  for (const a of (app.siteMap && app.siteMap.areas) || []) {
    addIcon(a.icon); addIcon(a.vectorIcon);
    for (const g of a.groups || []) {
      for (const sa of g.subAreas || []) {
        if (sa.type === 'Entity' && sa.entity) entities.add(String(sa.entity).toLowerCase());
        addIcon(sa.icon); addIcon(sa.vectorIcon);
        // A URL subarea can TARGET a web resource rather than link out - the Site Map Designer's
        // "custom page backed by an HTML web resource" writes `$webresource:<name>`. Collected
        // SEPARATELY from icon refs because the type policy differs: such a page is `html`, which the
        // icon path's image-only gate excludes by design. Capturing it means the page travels with
        // the app instead of the rebuild emitting a nav entry the spec cannot recreate.
        // `webResourceNameFromRef` returns null for a real http(s) link, so those are untouched.
        if (sa.type === 'URL' && sa.url) {
          const wr = webResourceNameFromRef(sa.url);
          if (wr) navRefs.add(wr);
        }
      }
    }
  }
  return { entities: [...entities], icons: [...icons], customRefs: [...customRefs], navRefs: [...navRefs] };
}

// The entity logical names that are COMPONENTS of the app module, regardless of whether they appear
// in the sitemap. `collectSitemap` can only see tables the maker placed in navigation, but a
// model-driven app routinely includes tables reachable only through a lookup, sub-grid, or related
// view - an app built on account/contact typically also carries task, email, appointment, phonecall,
// systemuser, team and annotation with no sitemap entry of their own. Reconstructing entities from
// the sitemap alone silently dropped those (ADO 6603388), so the download->edit->rebuild round trip
// lost hidden app dependencies.
//
// Dataverse entity set -> the App Spec artifact class it inventories, so a failed read is reported
// in the author's vocabulary ("forms could not be inventoried") rather than Dataverse's.
const INVENTORY_KIND_BY_SET = { savedquery: 'views', savedqueryvisualization: 'charts', systemform: 'forms' };

// The command-bar customisations of the app's tables: the modern commands (`appaction` rows) a rebuild into another environment drops,
// because a download does not reconstruct `commands[]` (a deployed bar holds what the spec's buttons cannot state - Power Fx actions and
// visibility, classic-rule visibility, buttons migrated from the classic ribbon). They are listed so the not-round-tripped report names
// them as it names forms, views and charts; nothing is written from them.
//
// Read by `contextvalue`, the logical name of the table a table-bound command is on (the column the teardown scopes these rows by), 20
// tables to a request, and only UNMANAGED rows: a managed command ships with its solution and exists wherever that is installed. A row
// is this app's when it is TABLE-scoped (no app: every app that shows the table renders it) or scoped to THIS app; one scoped to another
// app is that app's. A Group row (type 3) is a container whose buttons are rows of their own, and an inactive row is not rendered. A row
// is answered as
//   { "appactionid": "<guid>", "name": "contoso_Escalate!<hex>", "buttonlabeltext": "Escalate", "contextvalue": "contoso_project",
//     "type": 0, "statecode": 0, "_appmoduleid_value": null }
// See https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/appaction and
// https://learn.microsoft.com/power-apps/maker/model-driven-apps/commanding-scopes
async function readCommandInventory(sdk, appId, tables) {
  const app = idComparisonKey(appId).toLowerCase();
  const names = [...new Set((tables || []).map((t) => String(t || '').toLowerCase()).filter(Boolean))].sort(compareText);
  const out = [];
  for (let i = 0; i < names.length; i += 20) {
    const onTables = names.slice(i, i + 20).map((t) => `contextvalue eq '${odataLit(t)}'`).join(' or ');
    const rows = await familiesOf(sdk).records.queryRecords('appaction', {
      select: ['appactionid', 'name', 'buttonlabeltext', 'contextvalue', 'type', 'statecode', '_appmoduleid_value'],
      filter: `ismanaged eq false and (${onTables})`,
      paginate: true,
    });
    for (const r of rows || []) {
      if (!r || !r.appactionid) continue;
      const owner = idComparisonKey(r._appmoduleid_value).toLowerCase();
      if ((owner && owner !== app) || Number(r.type) === 3 || Number(r.statecode) === 1) continue;
      const label = typeof r.buttonlabeltext === 'string' && r.buttonlabeltext.trim() ? r.buttonlabeltext : r.name;
      out.push({ id: r.appactionid, name: label, entity: String(r.contextvalue || '').toLowerCase() });
    }
  }
  return out;
}

// Read the two app-shell settings the BUILD writes but the download previously dropped, so a
// downloaded spec round-trips them instead of silently reverting an app to the classic shell when it
// is rebuilt into a fresh environment (#514).
//
// Only an EXPLICIT app-scope override is emitted. An absent row means "inherits the environment", and
// the build treats an omitted field the same way - so omitting is the faithful representation, and
// emitting a value for an inherited setting would invent an override the app never had.
//
// Encoding, and the trap it hides:
//   NewLookAlwaysOn            stored as the string 'true' / 'false'
//   HeaderAndNavigationRefresh stored as a Number TRI-STATE where 2 = on, 1 = OFF, 0 = platform
//                              default. A truthy read reports 1 - which means disabled - as enabled,
//                              which is the same mistake that made `ai.appFeatures: false` disable a
//                              live app's features.
const SHELL_SETTINGS = {
  NewLookAlwaysOn: { field: 'newLook', decode: (v) => (String(v).toLowerCase() === 'true' ? true : (String(v).toLowerCase() === 'false' ? false : undefined)) },
  HeaderAndNavigationRefresh: { field: 'headerNavigationRefresh', decode: (v) => (String(v) === '2' ? true : (String(v) === '1' ? false : undefined)) },
};

async function readAppShellSettings(sdk, appId) {
  const out = {};
  try {
    const defs = await familiesOf(sdk).records.queryRecords('settingdefinition', {
      select: ['settingdefinitionid', 'uniquename'],
      filter: Object.keys(SHELL_SETTINGS).map((n) => `uniquename eq '${odataLit(n)}'`).join(' or '),
      top: 10,
    });
    const byId = new Map((defs || []).map((d) => [odataGuid(d.settingdefinitionid).toLowerCase(), d.uniquename]));
    if (!byId.size) return out;
    // Bound the read by the two DEFINITIONS, not by `$top`. Dataverse honours `$top` as a hard cap and
    // omits `@odata.nextLink`, so an app-scoped read that leans on a row
    // limit can return a partial page - and here a partial page is not a visible truncation but a WRONG
    // ANSWER, because an absent row is indistinguishable from "inherits the environment". The app would
    // round-trip without its override and rebuild into the classic shell, silently, which is the exact
    // loss this function exists to stop. Filtering server-side makes the result at most one row per
    // definition, so no number of unrelated settings on the app can push the shell rows off the page.
    const defFilter = [...byId.keys()].map((id) => `_settingdefinitionid_value eq ${odataGuid(id)}`).join(' or ');
    const rows = await familiesOf(sdk).records.queryRecords('appsetting', {
      select: ['value', '_settingdefinitionid_value'],
      filter: `_parentappmoduleid_value eq ${odataGuid(appId)} and (${defFilter})`,
      top: 10,
    });
    for (const r of rows || []) {
      // Both sides of this join are normalized because a miss here is SILENT - an unrecognized id just
      // `continue`s and the setting vanishes from the spec. Measured live, Dataverse returns both
      // `settingdefinitionid` and `_settingdefinitionid_value` as bare lower-case GUIDs, so this is
      // belt-and-braces on a fail-quiet path rather than a fix for an observed mismatch.
      const name = byId.get(idComparisonKey(r && r._settingdefinitionid_value).toLowerCase());
      const spec = name && SHELL_SETTINGS[name];
      if (!spec) continue;
      const decoded = spec.decode(r.value);
      if (decoded !== undefined) out[spec.field] = decoded;
    }
  } catch (error) {
    if (error instanceof InvalidODataGuid) throw error;
    // Best-effort, like every other capture here: a tenant without these setting definitions, or a
    // caller without read access to appsettings, still gets a usable spec. Losing an optional shell
    // setting must never fail a download.
  }
  return out;
}

async function readDescriptionInventory(sdk, appId, solutionScope, referencedGlobalChoices, componentInventory, { tables, securedColumns } = {}) {
  // `incomplete[]` records an artifact class whose read FAILED. Without it the whole app-component
  // block shared one broad catch, so a 403 on `systemform` left `forms: []` - indistinguishable from
  // an app with no forms, which is EXACTLY the reported bug (AB#6686423) reappearing inside the fix
  // for it. It is a sibling key for the same reason `roleRestrictedForms` is: only the whitelisted
  // keys reach `app-spec.json`, so this informs the CLI without changing the spec shape.
  //
  // `tables` are the app's tables, whose command bars are inventoried (readCommandInventory); a caller that names none reads none.
  // `securedColumns` are the { table, column } logical names the download emits with isSecured, whose field security profiles are
  // named (readFieldSecurityProfiles); a caller that names none looks for profiles in the app's solution only.
  const inventory = { views: [], charts: [], forms: [], businessRules: [], globalChoices: [], commands: [], roleRestrictedForms: [], fieldSecurityProfiles: [], incomplete: [] };
  const fail = (kind, err) => inventory.incomplete.push({ kind, reason: (err && err.message) ? diagnosticText(err.message).slice(0, 200) : 'read failed' });
  try {
    const layer = componentInventory ? componentInventory.layer : await currentAppLayer(requestClientOf(sdk), appId);
    const parent = layer.ok ? layer.appModuleIdUnique : null;
    if (parent) {
      // Caught PER ARTIFACT CLASS, not once around the loop: one failed query must not hide the
      // other two, and the caller has to be told WHICH class it cannot vouch for.
      for (const src of APP_COMPONENT_ENTITY_SOURCES) {
        try {
          const problem = componentInventory && componentInventory.componentProblems.get(src.componentType);
          if (problem) throw new Error(problem);
          const rows = componentInventory
            ? componentInventory.components.get(src.componentType) || []
            : await appComponentRows(sdk, parent, src.componentType);
          // This inventory feeds the not-round-tripped report; a capped component read would turn
          // "unknown tail" into a smaller authoritative count. Page completely instead.
          const ids = (rows || []).map((r) => r && r.objectid).filter(Boolean);
          if (src.set === 'savedquery') {
            inventory.views.push(...await rowsByIds(sdk, 'savedquery', 'savedqueryid', ids, ['savedqueryid', 'name', 'returnedtypecode', 'description'], (r) =>
              withDescription({ id: r.savedqueryid, name: r.name, entity: r.returnedtypecode }, r.description)));
          } else if (src.set === 'savedqueryvisualization') {
            inventory.charts.push(...await rowsByIds(sdk, 'savedqueryvisualization', 'savedqueryvisualizationid', ids, ['savedqueryvisualizationid', 'name', 'primaryentitytypecode', 'description'], (r) =>
              withDescription({ id: r.savedqueryvisualizationid, name: r.name, entity: r.primaryentitytypecode }, r.description)));
          } else if (src.set === 'systemform') {
            // `formxml` is pulled ONLY to detect a role restriction - it is never stored. A form's
            // security roles live inside formxml as `<DisplayConditions>` (there is no
            // systemform<->role relationship), and `forms[]` is not reconstructed by this download at
            // all, so a restricted form would come back as one every role can see. That is a silent
            // WIDENING of access on a cross-environment rebuild, which is why it is worth one extra
            // column on a query this download already makes.
            //
            // The flag is kept OFF the form entries and on a sibling key, because
            // `sanitizeDescriptionInventory` whitelists exactly five keys - so this reaches the
            // download CLI for its warning without leaking a new field into `app-spec.json`.
            const rawForms = await rowsByIds(sdk, 'systemform', 'formid', ids, ['formid', 'name', 'objecttypecode', 'description', 'formxml'], (r) => r);
            for (const r of rawForms) {
              if (!r || !r.objecttypecode || r.objecttypecode === 'none') continue;
              inventory.forms.push(withDescription({ id: r.formid, name: r.name, entity: r.objecttypecode }, r.description));
              if (isRoleRestrictedFormXml(r.formxml)) {
                inventory.roleRestrictedForms.push({ name: r.name, entity: r.objecttypecode });
              }
            }
          }
        } catch (err) {
          fail(INVENTORY_KIND_BY_SET[src.set] || src.set, err);
        }
      }
    } else {
      // No app-component parent means NONE of the three classes could be enumerated.
      for (const src of APP_COMPONENT_ENTITY_SOURCES) fail(INVENTORY_KIND_BY_SET[src.set] || src.set, new Error('the app\'s component list could not be read'));
    }
  } catch (err) {
    for (const src of APP_COMPONENT_ENTITY_SOURCES) fail(INVENTORY_KIND_BY_SET[src.set] || src.set, err);
  }

  // The app's own solution(s), resolved ONCE: the business-rule and the global-choice reads are both
  // scoped to them. `solutionScope` is one uniquename, EVERY candidate when the app is in several
  // (#587 item 9), or an Error when its membership could not be read (readModelApp decides which).
  // Built-in containers (Default/Active/Basic) hold every unmanaged customization in the org, so they
  // scope nothing and are dropped. A FAILED lookup is kept apart as `solutionError`, because "the app
  // has no solution" and "we could not look" are different facts: each dependent class must report the
  // second as unknown rather than as empty.
  let solutionError = solutionScope instanceof Error ? solutionScope : null;
  const solIds = [];
  if (!solutionError) {
    try {
      for (const name of [].concat(solutionScope || []).filter((n) => n && !isRestrictedSolution(n))) {
        const sols = await familiesOf(sdk).records.queryRecords('solution', { select: ['solutionid'], filter: `uniquename eq '${odataLit(name)}'`, top: 1 });
        if (sols && sols[0] && sols[0].solutionid) solIds.push(sols[0].solutionid);
      }
    } catch (err) {
      solutionError = err;
    }
  }

  try {
    if (solutionError) throw solutionError;
    // Solution component type 29 is Workflow - which is EVERY process kind, not just business
    // rules: classic workflows, actions, business process flows and modern flows all land here.
    // See component type values: https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/solutioncomponent
    //
    // So the rows must be narrowed after the fetch. A business rule is `category 2`, and `type 1`
    // is the DEFINITION - activating one makes Dataverse create a second `type 2` copy of it, so
    // without the type filter every active rule would appear twice in the inventory.
    //
    // Filtered client-side rather than in the query because `rowsByIds` batches on the id column;
    // both fields are requested in the select so the decision is made on real values, and a row
    // that reports NEITHER field is dropped rather than assumed to be a rule - fail closed, since
    // mislabelling somebody's classic workflow as a business rule is the failure mode here.
    const ids = [];
    for (const solId of solIds) {
      const comps = await familiesOf(sdk).records.queryRecords('solutioncomponent', { select: ['objectid', 'componenttype'], filter: `_solutionid_value eq ${odataGuid(solId)} and componenttype eq 29`, paginate: true });
      ids.push(...(comps || []).map((r) => r && r.objectid).filter(Boolean));
    }
    // rowsByIds de-duplicates, so a rule in two of the candidate solutions is listed once.
    const processes = await rowsByIds(sdk, 'workflow', 'workflowid', ids, ['workflowid', 'name', 'primaryentity', 'description', 'category', 'type'], (r) => r);
    for (const r of processes) {
      if (Number(r && r.category) !== 2 || Number(r && r.type) !== 1) continue;
      inventory.businessRules.push(withDescription({ id: r.workflowid, name: r.name, entity: r.primaryentity }, r.description));
    }
  } catch (err) {
    if (err instanceof InvalidODataGuid) throw err;
    // FAIL CLOSED, not silent. This used to swallow the error as "an inspection aid, not a rebuild
    // prerequisite", which was defensible while nothing consumed the list. It is not any more:
    // `notRoundTrippedSummary` now reports business rules as a class that does not round-trip, and it
    // reports a class only when it has rows - so a 403 or 500 here leaves the list empty and the
    // report silently asserts the app HAS no business rules. "Unknown" and "none" must never look
    // alike in a report whose entire purpose is naming what was left behind.
    fail('businessRules', err);
  }

  try {
    // Global option sets are not app components, but their Description is another Dataverse Label. This
    // is intentionally an inventory, not `globalChoices[]`: without options we cannot safely claim a
    // rebuildable choice definition.
    //
    // Read through the RAW client, NOT `sdk.queryRecords`. `queryRecords` resolves its first argument
    // to an entity SET name via `EntityDefinitions(LogicalName='<arg>')?$select=EntitySetName`, and
    // `GlobalOptionSetDefinitions` is a metadata collection rather than a table, so that lookup 404s
    // and the catch below would swallow it - leaving this inventory permanently empty while the
    // download still reported success. Same trap, and same fix, as readEntityWithDescriptions.
    //
    // `dataverse.get` RESOLVES on a non-2xx instead of throwing, so an unsuccessful or malformed
    // response has to be REJECTED explicitly. Coercing it to `[]` (the previous `|| []`) put the
    // failure beyond the catch's reach, so a metadata 403 was indistinguishable from an environment
    // with no global choices - and now that the report consumes this list, that reads as a positive
    // claim rather than an absence of information.
    //
    // Only UNMANAGED option sets are inventoried. A managed one ships with its solution and exists in
    // any environment that has that solution installed, so naming it as "not round-tripped" is false:
    // there is nothing for a rebuild to recreate. Measured live on a stock environment: 149 global
    // option sets total, of which exactly 1 was unmanaged - so reporting all of them buried the two
    // real findings (a form and a view) under 148 lines the maker can neither act on nor recognise.
    //
    // The filter is CLIENT-side because `GlobalOptionSetDefinitions` rejects `$filter` outright -
    // `?$filter=IsManaged eq false` answers HTTP 405 `0x80060888 "The query parameter $filter is not
    // supported on GlobalOptionSetDefinitions"`. `IsCustomOptionSet` is deliberately NOT the
    // discriminator: 59 of those 149 were "custom", nearly all of them first-party managed-solution
    // choices (msdyn_*, mspp_*), so it reproduces most of the noise.
    //
    // An ABSENT `IsManaged` keeps the row. This inventory's whole purpose is to avoid asserting an
    // absence it cannot substantiate, so an unreadable flag degrades to "report it" rather than to a
    // silent drop.
    //
    // And the inventory is SCOPED TO THE APP (#586 item 5): a set is listed only when the app's
    // SOLUTION owns it, or when a column this download emits REFERENCES it (so its description is
    // kept). The metadata collection is org-wide, so listing every unmanaged row told the author to
    // recreate metadata the app has nothing to do with - measured live, an isolated app whose spec
    // declared no global choices was reported as leaving two behind while its solution held zero
    // option-set components. Ownership is solution component type 9 (OptionSet), whose `objectid` is
    // the set's MetadataId - hence MetadataId in the $select, and the join is on normalized GUIDs.
    // See: https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/solutioncomponent
    if (solutionError) throw solutionError;
    const owned = new Set();
    for (const solId of solIds) {
      const comps = await familiesOf(sdk).records.queryRecords('solutioncomponent', { select: ['objectid'], filter: `_solutionid_value eq ${odataGuid(solId)} and componenttype eq 9`, paginate: true });
      for (const r of comps || []) if (r && r.objectid) owned.add(idComparisonKey(r.objectid).toLowerCase());
    }
    const referenced = new Set([...(referencedGlobalChoices || [])].map((n) => String(n).toLowerCase()));
    // Nothing in scope - no solution that could own a set, and no emitted column binding one - means
    // there is nothing of THIS app's to find, so the org-wide read is skipped rather than filtered to
    // an empty list. That is not an unknown: the sets the app binds are all declared in the spec.
    if (owned.size || referenced.size) {
      const res = await requestClientOf(sdk).get('/GlobalOptionSetDefinitions?$select=Name,Description,IsManaged,MetadataId');
      if (!res || res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res && res.status}`);
      if (!res.body || !Array.isArray(res.body.value)) throw new Error('the response carried no value[] array');
      inventory.globalChoices.push(
        ...res.body.value
          .filter((r) => r && r.IsManaged !== true)
          .filter((r) => owned.has(idComparisonKey(r.MetadataId).toLowerCase()) || referenced.has(String(r.Name || '').toLowerCase()))
          .map((r) => withDescription({ name: r.Name }, r.Description))
      );
    }
  } catch (err) {
    if (err instanceof InvalidODataGuid) throw err;
    fail('globalChoices', err);
  }

  // A failed read is UNKNOWN, never "the app has no commands" - the same rule as every class above.
  if (Array.isArray(tables)) {
    try {
      inventory.commands.push(...await readCommandInventory(sdk, appId, tables));
    } catch (err) {
      fail('commands', err);
    }
  }

  await readFieldSecurityProfiles(sdk, inventory, { solIds, solutionError, securedColumns });

  // Ordered here, once, for everything that reads the inventory - the spec's `descriptionInventory`, the not-round-tripped report
  // and the role-restriction warning. The rows are in the order Dataverse answered, which differs between two reads of one app; by
  // table, then name, then id (compareArtifacts) they do not.
  for (const key of ['views', 'charts', 'forms', 'businessRules', 'commands', 'roleRestrictedForms']) inventory[key].sort(compareArtifacts);
  inventory.globalChoices.sort((a, b) => compareText(a.name, b.name));
  inventory.fieldSecurityProfiles.sort((a, b) => compareText(a.name, b.name) || compareText(a.id, b.id));
  inventory.incomplete.sort((a, b) => compareText(a.kind, b.kind) || compareText(a.reason, b.reason));
  return Object.fromEntries(Object.entries(inventory).filter(([, value]) => value.length));
}

// Field security profiles: REPORTED, never declared. A profile is environment-wide security policy - its permissions say which
// secured columns its holders may read or change, and its users and teams say who holds it - and no binding store record proves
// that this app authored one, so a download that declared it would hand a rebuild the power to rewrite somebody else's grant.
// The download names the custom profiles it finds instead, in BOTH a plain and a managed download, and leaves fieldSecurityProfiles[]
// out of the spec: a rebuild then neither changes nor recreates them. The secured columns themselves still round-trip (isSecured).
//
// Two ways in, de-duplicated by id:
//   - the app's own solution(s): solution component type 70 is a Field Security Profile
//     (https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/solutioncomponent);
//   - a field permission on a column the download emits as secured - the profile that opens it, wherever it lives
//     (https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/fieldpermission).
// Only the profile id (`_fieldsecurityprofileid_value`) of a permission is read, and only the id and name of a profile: never a
// permission's can-read/create/update bits, and never the users or teams a profile is given to, so nothing about who may see what
// leaves the environment. System Administrator is dropped by its fixed id AND by its name - every org has it, every secured column
// opens to it, and naming it would only bury the custom profiles the note is for.
//
// A failed read is UNKNOWN, never "no profiles": one `incomplete` entry with a FIXED reason (the service's error text can quote the
// filter, i.e. the column names) - and what the other way in found is kept.
const FIELD_SECURITY_PROFILES_UNREAD = 'the field security profiles could not be read';
async function readFieldSecurityProfiles(sdk, inventory, { solIds = [], solutionError = null, securedColumns = [] } = {}) {
  let failed = false;
  const ids = [];
  try {
    if (solutionError) throw solutionError;
    for (const solId of solIds) {
      const comps = await familiesOf(sdk).records.queryRecords('solutioncomponent', { select: ['objectid'], filter: `_solutionid_value eq ${odataGuid(solId)} and componenttype eq 70`, paginate: true });
      ids.push(...(comps || []).map((r) => r && r.objectid).filter(Boolean));
    }
  } catch (error) {
    if (error instanceof InvalidODataGuid) throw error;
    failed = true;
  }
  // One request per table, naming its secured columns, so the read is bounded by what the download emits.
  const byTable = new Map();
  for (const { table, column } of securedColumns || []) {
    if (!table || !column) continue;
    const t = String(table).toLowerCase();
    if (!byTable.has(t)) byTable.set(t, new Set());
    byTable.get(t).add(String(column).toLowerCase());
  }
  for (const table of [...byTable.keys()].sort(compareText)) {
    try {
      const columns = [...byTable.get(table)].sort(compareText).map((c) => `attributelogicalname eq '${odataLit(c)}'`).join(' or ');
      const rows = await familiesOf(sdk).records.queryRecords('fieldpermission', { select: ['_fieldsecurityprofileid_value'], filter: `entityname eq '${odataLit(table)}' and (${columns})`, paginate: true });
      ids.push(...(rows || []).map((r) => r && r._fieldsecurityprofileid_value).filter(Boolean));
    } catch {
      failed = true;
    }
  }
  const isAdmin = (id) => String(id || '').replace(/[{}]/g, '').toLowerCase() === SYSTEM_ADMIN_PROFILE_ID;
  const custom = ids.filter((id) => !isAdmin(id));
  if (custom.length) {
    try {
      const rows = await rowsByIds(sdk, 'fieldsecurityprofile', 'fieldsecurityprofileid', custom, ['fieldsecurityprofileid', 'name'], (r) => r);
      const seen = new Set();
      for (const r of rows) {
        const id = String((r && r.fieldsecurityprofileid) || '').replace(/[{}]/g, '').toLowerCase();
        if (!id || seen.has(id) || isAdmin(id)) continue;
        if (String((r && r.name) || '').trim().toLowerCase() === SYSTEM_ADMIN_PROFILE_NAME.toLowerCase()) continue;
        seen.add(id);
        inventory.fieldSecurityProfiles.push({ id, name: r.name });
      }
    } catch {
      failed = true;
    }
  }
  if (failed) inventory.incomplete.push({ kind: 'fieldSecurityProfiles', reason: FIELD_SECURITY_PROFILES_UNREAD });
}

// The inventory's field security profiles as managed-restore-report omissions (id and name, fixed reason), for the NOTE and the
// result payload. Ownership-unproven is the honest code: the profile may well be this app's, but nothing binding says so.
function fieldSecurityProfileOmissions(inventory) {
  return ((inventory && inventory.fieldSecurityProfiles) || []).map((p) => omission({ kind: 'fieldSecurityProfile', id: p.id, name: p.name, code: 'ownership-unproven' }));
}

function fieldSecurityProfilesNote(omitted) {
  if (!omitted || !omitted.length) return '';
  const n = omitted.length;
  return `NOTE: ${n} field security profile${n === 1 ? '' : 's'} (${omitted.map((o) => o.name || o.id).join(', ')}) ${n === 1 ? 'is' : 'are'} not declared in fieldSecurityProfiles[]: ${omitted[0].reason}. ${n === 1 ? 'It stays' : 'They stay'} as ${n === 1 ? 'it is' : 'they are'} in this environment, and a rebuild neither changes nor recreates ${n === 1 ? 'it' : 'them'}; the secured columns keep isSecured. Declare a profile only if this app owns it.\n`;
}

// Does this form's `formxml` restrict it to particular security roles?
//
// The roles live INSIDE formxml, as a `<DisplayConditions>` child of `<form>` - `systemform` has no
// role relationship at all - e.g.:
//
//   <DisplayConditions Order="2" FallbackForm="false"><Role Id="{GUID}" /></DisplayConditions>
//
// The unrestricted default is the sibling shape `<DisplayConditions ...><Everyone /></...>`, or no
// element at all. Only the `<Role>` form is a restriction, so match on that specifically rather than
// on the presence of `<DisplayConditions>`, which every form has.
//
// Attribute order and casing vary between platform-authored and SDK-authored xml, so this matches
// the element name case-insensitively and does not assume `Id` is the first attribute.
function isRoleRestrictedFormXml(formxml) {
  const xml = String(formxml || '');
  const block = xml.match(/<DisplayConditions[\s\S]*?<\/DisplayConditions>/i);
  if (!block) return false;
  return /<Role\b/i.test(block[0]);
}

// Loads the family selector this file takes lazily (and the files its reads reach), ahead of a read's first call, so the read loads nothing
// while it runs: an entry that hands a read out calls it when the read is acquired (engine/support/lazy-functions.js PREPARE).
function prepareReads() { loadFamilies(); prepareComponentReads(); prepareBasicReads(); loadOData(); }

module.exports = { collectSitemap, readAppShellSettings, readDescriptionInventory, fieldSecurityProfileOmissions, fieldSecurityProfilesNote, isRoleRestrictedFormXml, prepareReads };
