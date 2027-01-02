'use strict';
// The reader a verify pass reads the deployed app through (engine/verify/verify-spec.js `read`), and the app's sitemap XML. Pure: every
// read goes to the SDK, the page backend and the clients the caller hands in, and the little Node work the reader needs - the translation
// export's request, the declared artifacts' live reads, the configuration and theme modules loaded where they are first needed, the
// command-state transport's URL parser and the bound on ending the page reads - is the host's (`host` below; scripts/host/verify-node.js
// is the command line's). The rules - which reads are shared, memoized, single-flighted or bounded, and what each answer means - are here.
//
// `host`, taken whole when the reader is made (engine/support/required-ports.js takePorts) - before the reader reads its arguments or
// reads anything - so a host that leaves a member out is refused by name (PORT_MISSING) with nothing read, and each member is read once per
// reader, not again at each use:
//   readTranslationLabels(dataverse, solutionUniqueName)       the solution's translation export (host/translation-labels.js)
//   readLiveForm / readLiveDashboard / readLiveRule / readLiveBpf (sdk, id)   one declared artifact's live definition
//   configurationCheck(sdk)                                      the reader's `configuration` member, over this reader's SDK
//   parseUrlFacts()                                              the URL parser the command-state transport parses with
//   ambientThemeRunFor(sdk)                                      the theme reads of a run that names none (opts.themeRunFor wins)
//   setTimer(fn, delayOf) / clearTimer(timer)                   the clock that bounds endPageReads (`delayOf()` answers the delay)

const { requestClientOf } = require('../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { readRelationshipsOf, findRelationshipHolder } = require('../features/tables/relationship-metadata.js');
const { odataLit } = require('../contract/odata.js');
const { mapLimit } = require('../support/map-limit.js');
const { depthFromMask } = require('../features/security/role-privileges.js');
const { appEntityComponentsFor, appMainFormsFor, appComponentRows, prepareReads: prepareComponentReads } = require('../managed/app-components.js');
const { readChoiceAttributes } = require('../features/tables/filter-labels.js');
const { readStatusReasons, readAlternateKeys } = require('../features/tables/status-reasons-keys.js');
const { readTableFlags } = require('../features/tables/schema-feature-contract.js');
const { readExistingDateBehaviors } = require('../features/tables/date-behavior.js');
const { verifyFieldSecurity } = require('../features/tables/field-security.js');
const { sameDashboardLayers } = require('../managed/formxml-layers.js');
const { orgLanguageOnce } = require('../features/tables/org-language.js');
const { appIdFor, roleMembership } = require('../features/app/app-roles.js');
const { createCommandStateTransport } = require('../features/commands/command-state-transport.js');
const { verifyCommandStates } = require('../features/commands/command-state-read.js');
const singleFlight = require('./single-flight-reads.js'); // its scheduler is taken when a reader is obtained (readerParts, below), not at --help
const { takePorts } = require('../support/required-ports.js');
const { READER_HOST_MEMBERS } = require('../contract/app-verify-ports.js');
const { lazyFunctions, lazyExport, PREPARE } = require('../support/lazy-functions.js'); const { familiesOf, [PREPARE]: loadFamilies } = lazyFunctions(() => require('../support/sdk-families.js')); // the SDK's members where the SDK places them
const { odataGuid, [PREPARE]: loadGuid } = lazyFunctions(() => require('../contract/odata-guid.js'));

const READER_PORTS = Object.freeze(Object.fromEntries(READER_HOST_MEMBERS.map((member) => [member, null])));

// Resolve the app's sitemap XML: appmodule (by unique name) -> appmodulecomponents (type 62) ->
// sitemaps. Returns '' when the app / sitemap can't be found.
async function sitemapXmlFor(sdk, appUnique) {
  const apps = await familiesOf(sdk).records.queryRecords('appmodule', { select: ['appmoduleid', 'appmoduleidunique'], filter: `uniquename eq '${odataLit(appUnique)}'`, top: 1 });
  const app = apps && apps[0];
  if (!app) return '';
  const comps = await appComponentRows(sdk, app.appmoduleidunique, 62, { top: 1 });
  const smId = comps && comps[0] && comps[0].objectid;
  if (!smId) return '';
  const sms = await familiesOf(sdk).records.queryRecords('sitemap', { select: ['sitemapxml'], filter: `sitemapid eq ${odataGuid(smId)}`, top: 1 });
  return (sms && sms[0] && sms[0].sitemapxml) || '';
}

// How many pages readerFor's pageCodes reads at once. A page read is its rows' bytes and its conversation, a handful of requests, so a few at a
// time keeps a verify of a large app quick without opening a wide fan of requests against one environment.
const PAGE_READ_CONCURRENCY = 4;

// The longest verify waits for the page backend to close and remove the workspace its reads were writing into - in readerFor's endPageReads, and again in the
// final dispose() before the process ends. That takes the storage calls already under way, a moment; this only bounds a backend that cannot answer.
const PAGE_READS_END_WAIT_MS = 10000;

function createVerifyReader(sdk, appUnique, opts, host) {
  const taken = takePorts('verify: the reader host', host, READER_PORTS);
  opts = opts || {};
  const { readTranslationLabels, readLiveForm, readLiveDashboard, readLiveRule, readLiveBpf } = taken;
  // The command rows are read with the run's raw client (opts.commandStateClient) at the SDK's own api root, as list-command-states.js reads them.
  const commandStateRoot = sdk && requestClientOf(sdk) && typeof requestClientOf(sdk).apiUrl === 'function' ? (path) => requestClientOf(sdk).apiUrl(path) : null;
  // Each table's first record read single-flighted (single-flight-reads.js): ONE scheduler for this reader, taken from the SDK's
  // records family once, and handed to every record query this reader makes of the SDK - its own and the app helpers' it calls. The
  // SDK itself is left as it is, for raw requests, every other member and the host's own readers. No record read, no scheduler.
  const parts = readerParts(); const scheduled = parts.singleFlightFirstReads(sdk);
  // This reader's own record query: the scheduler, else the records family's own, looked up as each query is sent - so a holder with
  // no record read fails as the call by family does.
  const recordQuery = typeof scheduled === 'function' ? scheduled : (set, options) => familiesOf(sdk).records.queryRecords(set, options);
  const orgBase = orgLanguageOnce((path) => requestClientOf(sdk).get(path));
  // The page backend (host/genpage-sdk.js): the environment's pages and one page's source. It reads by page id, so no app id is needed.
  const genpage = opts.genpage;
  const workspaceDir = opts.workspaceDir;
  const { fetchSitemap: _fetchSitemap, sitemapGenPageIds: _sitemapGenPageIds } = parts;
  const { manifestResourceName: _manifestResourceName, parseManifestBase64: _parseManifestBase64 } = parts;

  // Memoize fetchSitemap: both sitemapXml and sitemapPageIds share one live query (one snapshot).
  let sitemapP;
  const memoSitemap = () => (sitemapP || (sitemapP = _fetchSitemap(sdk, appUnique, { query: scheduled })));
  // Memoized app TABLE components - one live read per verify run, keyed by the wanted-table set.
  const appComponentsP = new Map();
  const appMainFormsP = new Map();
  // The user running verify, read once: servedMainForms asks the platform what THIS user is served. The id
  // is interpolated into the function's `User` alias, so only a canonical GUID is accepted.
  let callerIdP;
  const callerId = () => (callerIdP || (callerIdP = (async () => {
    const who = await requestClientOf(sdk).get('/WhoAmI');
    const id = who && who.status >= 200 && who.status < 300 && who.body ? String(who.body.UserId || '').replace(/[{}]/g, '').toLowerCase() : '';
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)) throw new Error(`WhoAmI returned no user id (HTTP ${who && who.status})`);
    return id;
  })()));

  // Per-id page code cache. A page is read by its id on demand rather than all pages at once.
  const codeById = new Map();

  // One catalog scan per verification pass, not per reader. A reader is reused across verifies;
  // keeping the first scan would report a table created between passes as missing, and a rejected
  // scan would fail every later pass. verifySpec calls beginVerificationPass at the start of each.
  //
  // The scan is a failure when the answer is no list of tables (a sign-in or proxy page, `{}`, `null`: scripts/host/maker-sdk.js
  // refuses it, TABLES_UNREADABLE). Read as "no tables", it reported every declared table as missing - a verdict about
  // the app from an answer that said nothing about it - and it is now the verify that fails, with the reason.
  let catalogP;
  // Set once verifySpec has ended this reader's page reads (endPageReads, below): no page read starts again until the next pass begins.
  let pageReadsEnded = false;
  const beginVerificationPass = () => { catalogP = null; pageReadsEnded = false; };
  const catalog = () => {
    if (!catalogP) {
      catalogP = Promise.resolve().then(() => familiesOf(sdk).discovery.findTables('')).catch((err) => {
        catalogP = null;
        throw err;
      });
    }
    return catalogP;
  };

  const base = {
    // findTables scans the whole EntityDefinitions catalog and filters client-side, so one
    // unfiltered read serves every findTable in this verify run. Caching a filtered page would
    // hide a later table whose name does not contain the first query.
    beginVerificationPass,
    // The configuration kinds (engine/features/configuration/configuration-artifacts.js verifyConfiguration), read through this reader's SDK: each declared item's
    // definition, its binding when the build was given one (--deployment-settings), a required variable's value, a Custom API's
    // implementation, a rule's publication and the solution's version. Reads only.
    // Under `configurationIdentity: "stable-v1"` the workspace's binding store (`managedManifest`, readVerifyManifest) names the one
    // row each item is checked at (engine/features/configuration/configuration-protected.js protectedVerifyPort): never a name lookup, never a write.
    configuration: taken.configurationCheck(sdk),
    findTable: async (logical) => {
      const l = String(logical).toLowerCase();
      const tables = await catalog();
      return (tables || []).find((x) => String(x.logicalName).toLowerCase() === l) || null;
    },
    findColumns: async (logical) => familiesOf(sdk).discovery.findColumns(logical),
    // Grid data visualization (preview) for one column. Passed straight through - including the raw
    // 404 the SDK emits on an environment where the preview is not provisioned, which verify-spec
    // interprets (it must stay distinguishable from the legitimate 'None' answer).
    columnVisualization: async (logical, columnLogical) => familiesOf(sdk).schema.getColumnVisualization(String(logical).toLowerCase(), String(columnLogical).toLowerCase()),
    // choiceAttributes(entity, { languageCode }): the table's choice columns with every option and every
    // language of its labels - what the build resolves a view filter's option LABEL against, so verify expects
    // the value the build wrote (engine/features/tables/filter-labels.js). Raw client like the relationship reads below, for the reason
    // that module gives. It never throws: a read that fails answers { state: 'error' }, reported as a label it could not resolve.
    choiceAttributes: (logical, o) => readChoiceAttributes(requestClientOf(sdk), logical, o || {}),
    /* the typed values an undeclared business rule holds, as stored; throws when unread */ ruleValues: async (id) => require('../features/process-flows/rule-column-types.js').readStoredValues(requestClientOf(sdk), id),
    queryRecords: (set, o) => recordQuery(set, o),
    // entityRelationships(childLogical): detailed rows for the relationship check. ManyToOne is
    // the 1:N seen from the child; ManyToMany is read from entity1. A failed read throws so
    // verify-spec's catch turns it into an empty list - fail closed, same as before.
    entityRelationships: async (childLogical) => {
      const client = requestClientOf(sdk);
      if (!client || typeof client.get !== 'function') throw new Error('relationship metadata client is not available');
      const logical = String(childLogical).toLowerCase();
      const manyToOne = await readRelationshipsOf(client, logical, 'ManyToOne');
      if (!manyToOne.ok) throw new Error(manyToOne.error || `HTTP ${manyToOne.status}`);
      const manyToMany = await readRelationshipsOf(client, logical, 'ManyToMany');
      if (!manyToMany.ok) throw new Error(manyToMany.error || `HTTP ${manyToMany.status}`);
      return [...manyToOne.rows, ...manyToMany.rows];
    },
    // Used when the typed collection on one side cannot see the holder (a 1:N is not in the
    // parent's ManyToMany list). The SchemaName key is case-sensitive; the helper falls back.
    relationshipHolder: async (schemaName, candidates) => findRelationshipHolder(requestClientOf(sdk), schemaName, { candidates }),
    // commandBar(entity): truthy when a command bar (appaction set) exists for the entity - the identity
    // the build/teardown use (resolveArtifact('command', { entity })). Best-effort - a resolve failure
    // reads as absent (fail-closed for a read-only check).
    commandBar: async (entity) => {
      const items = await familiesOf(sdk).discovery.resolveArtifact('command', { entity: String(entity).toLowerCase() });
      return !!(items && items[0] && items[0].id);
    },
    // webResource(name): the web resource of that name as a plain read answers it (its published layer), with its content - the same read
    // the build makes before it reuses one - or null when there is none:
    //   GET /webresourceset?$select=webresourceid,content&$filter=name eq 'contoso_/scripts/form.js'&$top=1
    //   { "value": [ { "webresourceid": "...", "content": "dmFyIEZvcm0gPSB7..." } ] }
    // commandStates(spec): each declared commandStates[] entry checked against its row's stored flags (engine/features/commands/command-state-read.js, through the feature transport over Node's URL parser - contract-host.js parseUrlFacts, the parse it was written against). Only when
    // the run gave its raw client: without one the capability is absent and verify fails every declared entry rather than pass it.
    ...(opts.commandStateClient && commandStateRoot ? {
      commandStates: async (spec) => verifyCommandStates(createCommandStateTransport({ client: opts.commandStateClient, apiUrl: commandStateRoot }, { url: { parse: taken.parseUrlFacts() } }), spec),
    } : {}),
    webResource: async (name) => {
      const rows = await recordQuery('webresource', { select: ['webresourceid', 'content'], filter: `name eq '${odataLit(name)}'`, top: 1 });
      const row = rows && rows[0];
      return row && row.webresourceid ? { id: row.webresourceid, content: row.content } : null;
    },
    // statusReasons(entity) / alternateKeys(entity): the table's status reasons, with their states, and its alternate keys, with their
    // columns - one narrow read each, made only for a table that declares any (engine/features/tables/status-reasons-keys.js). They never throw: a read that
    // fails answers { state: 'error', why }, which verify reports on the checks it was for.
    statusReasons: (logical) => readStatusReasons(requestClientOf(sdk), logical),
    alternateKeys: (logical) => readAlternateKeys(requestClientOf(sdk), logical),
    // Declared date behaviours, table flags and field security (host/verify-spec.js asks only for what a spec declares). Each read
    // answers what it could not read as unknown rather than throwing.
    dateBehaviors: (logical) => readExistingDateBehaviors(sdk, logical),
    tableFlags: (logical) => readTableFlags(sdk, logical),
    fieldSecurity: (spec) => verifyFieldSecurity(spec, { sdk, provision: sdk }),
    // rolePrivileges(roleId): what the deployed role actually GRANTS, as [{ privilegeId, depth }].
    // The `roleprivileges` intersect row carries `privilegedepthmask` - a BITMASK (1 Basic /
    // 2 Local / 4 Deep / 8 Global), which is NOT the same encoding as the `Depth` name the SDK
    // writes via ReplacePrivilegesRole, so it is translated here into the depth NAME the pure
    // comparison speaks in. A role with no privileges legitimately returns [];  a READ FAILURE
    // must propagate (verify-spec turns a non-array into a fail-closed finding) rather than look
    // like an empty grant.
    // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/roleprivileges
    rolePrivileges: async (roleId) => {
      const rows = await recordQuery('roleprivileges', {
        select: ['privilegeid', 'privilegedepthmask'],
        filter: `roleid eq ${odataGuid(roleId)}`,
        // Follow @odata.nextLink to completion rather than capping with `top`. Verified live: a
        // System Administrator role returned EXACTLY 5000 rows against the previous `top: 5000`,
        // i.e. it was silently truncated at the cap. A truncated page is the worst shape for this
        // check - a declared privilege that simply fell off the end reads as NOT HELD, so verify
        // reports a correctly configured role as missing privileges. Not combined with `top`:
        // Dataverse honors $top as a hard cap and omits @odata.nextLink, and the SDK rejects
        // paginate+top for exactly that reason.
        paginate: true,
      });
      return (rows || []).map((r) => ({
        privilegeId: String((r && r.privilegeid) || ''),
        // `privilegedepthmask` is a BITMASK and can carry several bits at once (7, 15, ...), so the
        // depth is the HIGHEST bit set - see depthFromMask in engine/features/security/role-privileges.js for why an
        // exact-match lookup made correctly configured roles report as too shallow.
        depth: depthFromMask(r && r.privilegedepthmask),
      }));
    },
    // retrieveSetting(name, { appUniqueName }): the EFFECTIVE app-scoped value of a Dataverse setting,
    // for the AI app-feature reconcile. Wired here (not in the pure core) so the reader stays injectable
    // and existence-only callers skip the check entirely. Errors PROPAGATE: verifySpec catches them per
    // feature and reports the read failure as a not-present check, which is the fail-closed direction -
    // a verify that cannot prove a feature is in effect must not claim it is.
    retrieveSetting: async (name, opts) => familiesOf(sdk).appSettings.retrieveSetting(name, opts || {}),
    // isdefault and formxml are two proofs of the same published systemform row. verifySpec asks
    // for both, so one select replaces the two GETs the verify trace counted. Not cached on the
    // reader: the same reader is reused across verifies, and the row can change between them.
    // verifySpec memoizes the promise for a single pass. The dashboard published/draft bracket
    // stays its own read.
    formRow: async (_entity, formId, more = []) => {
      const rows = await recordQuery('systemform', {
        select: ['formid', 'isdefault', 'formxml', ...more],
        filter: `formid eq ${odataGuid(formId)}`,
        top: 1,
      });
      const row = rows && rows[0];
      if (more.length && rows && rows.hasMore === true) return undefined; if (!row) return null; // `more`: the columns of a wider read (setting-reads.js), which takes no list cut short
      const ofAnother = String(row.formid).toLowerCase() !== odataGuid(formId).toLowerCase(); return { isDefault: row.isdefault === true, formxml: row.formxml || null, ...(more.length ? { active: row.formactivationstate } : {}), ...(ofAnother ? { ofAnother } : {}) };
    },
    // formDefaultState(entity, formId): a Main form's actual default flag. Kept for a reader that
    // is asked for the flag alone. Errors propagate as a fail-closed finding.
    // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/systemform
    formDefaultState: async (_entity, formId) => {
      const rows = await recordQuery('systemform', {
        select: ['formid', 'isdefault'],
        filter: `formid eq ${odataGuid(formId)}`,
        top: 1,
      });
      const row = rows && rows[0];
      return row ? { isDefault: row.isdefault === true } : null;
    },
    // formTopology(entity, formId): the deployed FormXml, so verify can prove the LAYOUT and not just
    // that a form row exists. Errors propagate to verify-spec, which reports the read failure as a
    // not-present check - a layout nobody could read is unverified, not correct. A direct call
    // always re-reads: a later verify on this reader must see a row that changed after the last one.
    formTopology: async (_entity, formId) => {
      const rows = await recordQuery('systemform', {
        select: ['formid', 'formxml'],
        filter: `formid eq ${odataGuid(formId)}`,
        top: 1,
      });
      const row = rows && rows[0];
      return (row && row.formxml) || null;
    },
    formLayer: (formId, layer, afterMs) => require('./form-content-checks.js').readFormLayer(requestClientOf(sdk), formId, layer, afterMs, taken.setTimer), // one layer of exactly this form, past every cache
    // translationLabels(solutionUniqueName): the captions of the solution's forms in EVERY provisioned language, from ONE translation export of the solution
    // (host/translation-labels.js) - what a tab's or a section's caption is compared with in a language the form's own read does not carry. Answers
    // { ok: true, languages, lookup } or { ok: false, reason } and never throws. verifySpec asks for it at most once a pass, and only when a caption needs it; it is not cached
    // here, because the reader is reused across verifies and the export is the published layer, which a later verify must see change. A caller that hands its own export client (opts.translationExportClient: the build's engine route) is asked alone, even when it has none.
    translationLabels: (solutionUniqueName) => readTranslationLabels(Object.prototype.hasOwnProperty.call(opts, 'translationExportClient') ? opts.translationExportClient : requestClientOf(sdk), solutionUniqueName),
    // servedMainForms(entity): the Main forms the platform serves the user running verify for a table,
    // first to last - the order a user without a remembered form opens them in (AB#6736948). The public
    // RetrieveFilteredForms function is the platform's own answer to "which forms may this user open,
    // in which order": it applies each form's security roles and <DisplayConditions Order>. It returns
    // ids only, e.g.
    //   { "value": [ { "@odata.type": "#Microsoft.Dynamics.CRM.systemform", "formid": "<guid>" }, ... ] }
    // so the names come from one systemform read. Each entry is { id, name }. Errors propagate: verify
    // reports an order it could not read as not verified.
    // See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrievefilteredforms
    servedMainForms: async (entity) => {
      const logical = String(entity).toLowerCase();
      const userId = await callerId();
      const res = await requestClientOf(sdk).get(`/systemforms/Microsoft.Dynamics.CRM.RetrieveFilteredForms(EntityLogicalName=@e,FormType=@t,User=@u)?@e='${odataLit(logical)}'&@t=2&@u={'@odata.id':'systemusers(${userId})'}`);
      // `dataverse.get` RESOLVES on a non-2xx, so the status is checked explicitly.
      if (!res || res.status < 200 || res.status >= 300) throw new Error(`RetrieveFilteredForms returned HTTP ${res && res.status}`);
      const bare = (id) => String(id || '').replace(/[{}]/g, '').toLowerCase();
      const ids = ((res.body && res.body.value) || []).map((r) => bare(r && r.formid)).filter(Boolean);
      const rows = await recordQuery('systemform', { select: ['formid', 'name'], filter: `objecttypecode eq '${odataLit(logical)}' and type eq 2`, top: 250 });
      const nameOf = new Map((rows || []).map((r) => [bare(r.formid), String(r.name || '')]));
      return ids.map((id) => ({ id, name: nameOf.get(id) || id }));
    },
    // dashboardComponents(dashboardId): the deployed dashboard's tiles, parsed by the SDK's own
    // dashboard deserializer - the path download already reads them through - so verify sees each
    // tile's TargetEntityType / ViewId / VisualizationId exactly as a rebuild would, instead of
    // regex-parsing FormXML a second way. Errors propagate: verify reports unreadable tiles as
    // unverified, never as correct.
    //
    // What is checked must be what users see: the PUBLISHED dashboard. The SDK's dashboard read is the
    // unpublished draft (RetrieveUnpublished), and verify runs in the build's workspace, where a plain fetch
    // keeps a copy holding unpushed edits while the server has not moved - so a fix saved in Maker but not
    // published, or never pushed at all, passed while users still saw the broken dashboard. The deserializer
    // is kept (download reads tiles through it, and a second FormXML parser would drift from it), and the
    // read is refused unless it IS the published dashboard: the server's draft FormXML is the published row's -
    // both before AND after the fetch the tiles come from (checked only after it, a draft the fetch had cached
    // and a maker then discarded passed, while the published dashboard was broken throughout). The fetch goes into
    // a throwaway workspace (opts.isolatedReader - isolatedReaderFor), never the build's, whose copy may hold
    // unpushed edits or be written by another process mid-read. Callers without one (tests) read through `sdk`.
    //
    // "IS the published dashboard" is decided in the languages the published read carries (engine/managed/formxml-layers.js,
    // sameFormXmlAcrossLayers), not by the two texts alone: the two reads do not carry the same languages. Live, in an
    // organization with Spanish provisioned beside its base language, the draft read held a 3082 label in every cell
    // that the published read did not, on a dashboard nothing had written since its publish, so every dashboard there
    // was "not published". A label in a language the published read carries none of is set aside; anything else that
    // differs - a tile, a cell, an attribute, a label in a language it carries - is a change, and a FormXML that is not
    // one well-formed XML document is one too. Two equal texts are the same dashboard, as before.
    //
    // For a user whose own language is the organization's second one, the published read carries both languages (the user's own first) and words a
    // caption another way than the draft, on a dashboard nothing has written since its publish. The two `@odata.etag`s are the same after a publish, and
    // after an app's publish, which does not copy the draft (live-verified). At the same token, for such a read, only captions outside the organization's
    // base language (orgBase: read once per reader, only then; unread, nothing is set aside) are excused - so an unpublished translation is not seen.
    //
    // Equal FormXML before and after does not prove the fetch between them read it: a draft saved and then put
    // back (A, then B, then A again) leaves both checks reading A while the fetch read B, and B's tiles passed. So
    // each check also takes the draft's `@odata.etag`, which RetrieveUnpublished returns in the body and which
    // moves on every write to the draft, even one that restores its content (live-measured; the SDK guards its own
    // form writes on the same token). The same token before and after means nothing was written in between, so
    // the fetch read the document both checks compared with the published row. A read with no token is refused,
    // like one with no FormXML.
    // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/retrieveunpublished
    // and https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/perform-conditional-operations-using-web-api
    // appTheme(spec): app.theme (Preview) as engine/features/app/app-theme.js verifyAppTheme reads it - [{ key, ok, state, code?, reasons? }].
    // Read on a throwaway SDK made with the strict theme read policy (opts.isolatedReader({ themeReads: true })): the
    // policy belongs to the SDK's client, and the run's own SDK was not made with it. Asked only for a spec that declares a
    // theme (host/verify-spec.js), so a spec without one loads nothing and reads nothing more; each check is its own theme run, or only the caller's (opts.themeRunFor: the build's engine route), never then the ambient one.
    appTheme: async (spec) => {
      if (!opts.isolatedReader) throw new Error('the app theme reader needs an isolated reader');
      const appId = await appIdFor(sdk, appUnique, { query: scheduled });
      if (!appId) throw new Error(`app ${appUnique} was not found`);
      const reader = await opts.isolatedReader({ themeReads: true });
      try {
        const { verifyAppTheme } = require('../features/app/app-theme.js');
        return await verifyAppTheme(spec, { sdk: reader.sdk, themeRun: opts.themeRunFor ? opts.themeRunFor(reader.sdk) : taken.ambientThemeRunFor(reader.sdk), appId, solution: spec.solution && spec.solution.uniqueName });
      } finally {
        reader.dispose();
      }
    },
    dashboardComponents: async (dashboardId) => {
      const publishedDashboard = async () => {
        const [row] = (await recordQuery('systemform', { select: ['formid', 'formxml'], filter: `formid eq ${odataGuid(dashboardId)}`, top: 1 })) || [];
        const draft = await requestClientOf(sdk).get(`/systemforms(${dashboardId})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formxml`);
        // `dataverse.get` RESOLVES on a non-2xx, so the status is checked explicitly.
        if (!draft || draft.status < 200 || draft.status >= 300) throw new Error(`the draft of dashboard ${dashboardId} could not be read (HTTP ${draft && draft.status})`);
        const draftXml = draft.body && draft.body.formxml;
        if (!row || typeof row.formxml !== 'string' || typeof draftXml !== 'string') throw new Error(`the FormXML of dashboard ${dashboardId} could not be read`);
        const version = draft.body['@odata.etag'];
        const same = sameDashboardLayers(row.formxml, draftXml, { published: row['@odata.etag'], saved: version }, orgBase);
        if (!(typeof same === 'boolean' ? same : await same)) throw new Error(`dashboard ${dashboardId} has changes that are not published \u2014 publish it in Power Apps, then run verify again`);
        if (typeof version !== 'string' || version === '') throw new Error(`the version of dashboard ${dashboardId} could not be read`);
        return { xml: row.formxml, version };
      };
      const before = await publishedDashboard();
      const reader = opts.isolatedReader ? await opts.isolatedReader() : { sdk, dispose: () => {} };
      let art;
      try {
        await familiesOf(reader.sdk).session.fetchArtifact('dashboard', dashboardId);
        art = await familiesOf(reader.sdk).session.getArtifact('dashboard', dashboardId);
      } finally {
        reader.dispose();
      }
      const after = await publishedDashboard();
      if (after.xml !== before.xml || after.version !== before.version) throw new Error(`dashboard ${dashboardId} changed while it was being read \u2014 verify again`);
      // No artifact, or a component list that is not a list, is not "no tiles": throw, so verify reports the
      // dashboard unverified instead of passing a check that read nothing. An artifact with no list at all
      // has no tiles, as download-model-app.js reads it.
      if (!art || (art.components !== undefined && !Array.isArray(art.components))) {
        throw new Error(`the SDK returned ${art ? 'a malformed component list' : 'no artifact'} for dashboard ${dashboardId}`);
      }
      return art.components || [];
    },
    // declaredForm (verify-spec verifyManagedForm): the form a committed managed form group binds, read by its id on a throwaway
    // workspace (opts.isolatedReader), never the build's, whose local copy may hold edits not yet pushed and would let verify judge
    // them instead of the service. With no isolated reader it throws, so the group is reported failed-to-read rather than passed.
    declaredForm: async (formId) => {
      if (!opts.isolatedReader) throw new Error('the declared form reader needs an isolated reader');
      const reader = await opts.isolatedReader();
      try {
        const form = await readLiveForm(reader.sdk, formId);
        if (!form) throw new Error(`form ${formId} was not found`);
        return form;
      } finally {
        reader.dispose();
      }
    },
    // declaredDashboard (verify-spec verifyManagedDashboard): the dashboard a committed managed dashboard group binds, read by its id on a
    // throwaway workspace, like declaredForm, with the reading SDK's language (the label a tile's name is read in, as the build's proof
    // read it). With no isolated reader it throws, so the group is reported failed-to-read rather than passed.
    declaredDashboard: async (dashboardId) => {
      if (!opts.isolatedReader) throw new Error('the declared dashboard reader needs an isolated reader');
      const reader = await opts.isolatedReader();
      try {
        const artifact = await readLiveDashboard(reader.sdk, dashboardId);
        if (!artifact) throw new Error(`dashboard ${dashboardId} was not found`);
        return { artifact, languageCode: reader.sdk.languageCode };
      } finally {
        reader.dispose();
      }
    },
    // declaredRule (verify-spec verifyManagedRule): the business rule a committed managed rule group binds, read by its id on a throwaway
    // workspace, like declaredDashboard. With no isolated reader it throws, so the group is reported failed-to-read rather than passed.
    declaredRule: async (ruleId) => {
      if (!opts.isolatedReader) throw new Error('the declared business rule reader needs an isolated reader');
      const reader = await opts.isolatedReader();
      try {
        const artifact = await readLiveRule(reader.sdk, ruleId);
        if (!artifact) throw new Error(`business rule ${ruleId} was not found`);
        return { artifact };
      } finally {
        reader.dispose();
      }
    },
    // declaredBpf (verify-spec verifyManagedBpf): the business process flow a committed managed flow group binds, read by its id on a
    // throwaway workspace, like declaredRule. With no isolated reader it throws, so the group is reported failed-to-read rather than passed.
    declaredBpf: async (flowId) => {
      if (!opts.isolatedReader) throw new Error('the declared business process flow reader needs an isolated reader');
      const reader = await opts.isolatedReader();
      try {
        const artifact = await readLiveBpf(reader.sdk, flowId);
        if (!artifact) throw new Error(`business process flow ${flowId} was not found`);
        return { artifact };
      } finally {
        reader.dispose();
      }
    },
    // sitemapXml (string, fail-closed '') for entity/icon hasElement checks - from the discriminated sitemap
    // read. Returning '' on failure suppresses entity/icon checks without aborting the whole verify.
    sitemapXml: async () => { const r = await memoSitemap(); return r.ok ? r.xml : ''; },
    // The app's TABLE components, so verify can tell "the sitemap shows this table" from
    // "the app module actually contains it". Memoized per wanted-set - one live read per verify run.
    appEntityComponents: (wanted, readTable) => {
      const key = (wanted || []).join(',');
      if (!appComponentsP.has(key)) appComponentsP.set(key, appEntityComponentsFor(sdk, appUnique, wanted, scheduled, readTable));
      return appComponentsP.get(key);
    },
    appMainForms: (unique, tables, { strict = false } = {}) => {
      const key = JSON.stringify([unique, tables, strict]);
      if (!appMainFormsP.has(key)) appMainFormsP.set(key, appMainFormsFor(sdk, unique || appUnique, tables, { strict, query: scheduled }));
      return appMainFormsP.get(key);
    },
    appRoleIds: null, // made by roleMembership.stamp (below), beside the reader's read of one role's membership
  };

  // entityPrivileges(logical): the privilege set a table exposes, as [{ PrivilegeId, PrivilegeType, ... }].
  // Read through the SDK's `getEntityPrivileges`, which resolves the SAME source the SDK uses when it
  // WRITES a role, so the comparison cannot disagree with the write about which PrivilegeId means
  // "Read on account".
  //
  // This used to be a raw `httpClient` read of `EntityDefinitions(LogicalName='x')?$select=Privileges`,
  // because the SDK had no privilege READ at all - it could create and delete roles but never see what
  // a table exposes - and `fetchEntityMetadata` PROJECTS `Privileges` away permanently by design (its
  // `$select` never asks for them, and it is a disk-cached best-effort projection, the wrong contract
  // for a security read). That escape hatch is now retired: the vendored bundle carries the dedicated
  // method, which is the condition AGENTS.md set for making this switch.
  //
  // Two shape differences the mapping below absorbs:
  //  * The SDK returns camelCase `{ name, privilegeId, privilegeType, access?, scopes }`; the pure
  //    comparison in engine/features/security/role-privileges.js reads Dataverse's PascalCase `{ Name, PrivilegeId,
  //    PrivilegeType }`, which is also what the eventual `ReplacePrivilegesRole` payload speaks. The
  //    comparison keeps the wire vocabulary and the adaptation happens here, at the seam.
  //  * The SDK THROWS for a table that exposes no privileges (an unknown or non-securable table is an
  //    error, not an answer) where the raw read returned null. verify-spec wraps every call site in a
  //    try/catch and reports an unreadable entity as a FINDING, so both land in the same fail-closed
  //    place - an absent privilege set is never read as "nothing missing".
  //
  // Still conditional on a wired SDK for the same reason as before: when the reader cannot be built
  // it must be ABSENT rather than broken, so verify-spec skips the role-privileges check entirely
  // (it requires both `rolePrivileges` and `entityPrivileges`) instead of reporting a false failure.
  base.entityPrivileges = async (logical) => {
    const rows = await familiesOf(sdk).security.getEntityPrivileges(String(logical).toLowerCase());
    return (rows || []).map((p) => ({ Name: p.name, PrivilegeId: p.privilegeId, PrivilegeType: p.privilegeType }));
  };

  // Only expose page-authority readers when a page backend is wired - absent it, verifySpec fails closed
  // for a page-bearing spec (missing methods -> unableToRun).
  if (genpage) {
    let existenceP;
    let existenceRunning = false;
    let manifestP;
    const PAGE_READS_ENDED = 'the page reads were ended: the verification pass no longer needs them';

    // MEMBERSHIP: the app's live sitemap page ids. Fail-closed: throw when the sitemap is unreadable.
    // verifySpec catches reader-incapacity via the method-presence check, not a try/catch here; a throw
    // propagates to the build gate which converts it to a non-zero exit (design section 13.1).
    base.sitemapPageIds = async () => {
      const r = await memoSitemap();
      if (!r.ok) throw new Error(`could not read the app sitemap during verify (${r.reason})`);
      return _sitemapGenPageIds(r.xml);
    };

    // EXISTENCE: env-wide generative-page id set. Memoized (one enumerateEnv per verify run). Throw on
    // failure - fail-closed: an unknown environment means we cannot tell deployed from absent.
    base.existenceIds = () => existenceP || (pageReadsEnded ? Promise.reject(new Error(PAGE_READS_ENDED)) : (existenceP = (async () => {
      existenceRunning = true;
      try {
        const e = await genpage.enumerateEnv();
        if (!e.ok) throw new Error(e.error);
        return e.ids;
      } finally {
        existenceRunning = false;
      }
    })()));

    // IDENTITY: the durable page manifest web resource. Returns null when absent OR corrupt - verifySpec
    // treats null as unableToRun (page-identity) on a page-bearing spec. Memoized (one read).
    base.manifest = () => (manifestP || (manifestP = (async () => {
      const name = _manifestResourceName(appUnique);
      const rows = await recordQuery('webresource', { select: ['content'], filter: `name eq '${odataLit(name)}'`, top: 1 });
      const b64 = rows && rows[0] && rows[0].content;
      // parseManifestBase64 returns null on bad base64, bad JSON, wrong schemaVersion, corrupt entries, or
      // duplicate keys/pageIds. A null manifest on a page-bearing spec -> unableToRun in verifySpec.
      return b64 ? _parseManifestBase64(b64) : null;
    })()));

    // pageCode(id): the source of THAT page, read by id. Caches the result so repeated calls for the same id never
    // re-read. Fail-closed: a read that fails rejects (throws) so the caller receives a page-code miss rather than
    // silently receiving empty code - and so does a page the SDK holds as raw files, with no source to read, which
    // is a page this check cannot see into, not one with empty code.
    base.pageCode = async (pageId) => {
      const key = String(pageId).toLowerCase();
      if (codeById.has(key)) return codeById.get(key);
      // A pass that ended these reads must not have one begin behind it.
      if (pageReadsEnded) throw new Error(PAGE_READS_ENDED);
      const { source } = await genpage.read(pageId);
      codeById.set(key, source);
      return source;
    };

    // pageCodes(ids): the code of SEVERAL pages, a few reads at a time. Answers a Map of lower-cased id -> `{ code }` or
    // `{ error }`: what pageCode(id) would have returned or thrown, so a caller reports every page exactly as it always
    // has - one bad page costs its own miss, never its neighbours'.
    base.pageCodes = async (pageIds) => {
      const answers = new Map();
      const wanted = [];
      for (const id of pageIds || []) {
        const key = String(id).toLowerCase();
        if (answers.has(key) || wanted.some((w) => w.key === key)) continue;
        if (codeById.has(key)) answers.set(key, { code: codeById.get(key) });
        else wanted.push({ id, key });
      }
      await mapLimit(wanted, PAGE_READ_CONCURRENCY, async ({ id, key }) => {
        try { answers.set(key, { code: await base.pageCode(id) }); } catch (error) { answers.set(key, { error }); }
      });
      return answers;
    };

    // Ends the page reads for a verify pass that has stopped needing their answers (verifySpec calls this when it gave up on them): no new
    // read starts until the next pass begins, and the workspace the reads in flight were writing into is closed and removed (the backend's
    // discardWorkspaces) before this answers - so a verify CLI that exits right after has left no folder of page sources behind. A read already
    // in flight cannot be cancelled - it is a request - but it can no longer write: its next storage call is refused, and it fails by itself.
    // The wait is bounded, and this never throws: it may delay the end of a pass for a moment, not hold it.
    base.endPageReads = async () => {
      pageReadsEnded = true;
      // A listing that was cut short is not the answer to remember for a later pass.
      if (existenceRunning) existenceP = undefined;
      if (typeof genpage.discardWorkspaces !== 'function') return;
      let timer;
      const bound = new Promise((resolve) => { timer = taken.setTimer(resolve, () => (Number.isInteger(opts.endWaitMs) ? opts.endWaitMs : PAGE_READS_END_WAIT_MS)); });
      try {
        await Promise.race([Promise.resolve().then(() => genpage.discardWorkspaces()).catch(() => {}), bound]);
      } finally {
        taken.clearTimer(timer);
      }
    };
  }
  return roleMembership.stamp(base, sdk, appUnique, scheduled); // its read of one role's membership, which only the standalone verify admits (app-roles.js)
}

// Loads the family selector sitemapXmlFor takes lazily (and that of the files it reaches), ahead of its first call, so the read loads nothing
// while it runs. sitemapXmlFor is handed out through a getter that calls it when the read is acquired (engine/support/lazy-functions.js).
function prepareReads() { loadFamilies(); prepareComponentReads(); loadGuid(); }
// What a reader is built with beyond this file (the scheduler, the sitemap and manifest functions), taken ONCE when createVerifyReader is obtained
// (its getter, below) with every selector they and this file take lazily loaded then, so constructing a reader loads nothing. A failed load takes nothing.
const readerParts = (() => { let parts = null; return () => { // the same module functions for every caller, so no per-call state is kept here
  if (parts === null) {
    prepareReads(); const sitemap = require('../features/app/sitemap-pages.js'); const manifest = require('../features/pages/manifest.js'); sitemap.prepareReads();
    parts = { singleFlightFirstReads: singleFlight.singleFlightFirstReads, fetchSitemap: sitemap.fetchSitemap, sitemapGenPageIds: sitemap.sitemapGenPageIds, manifestResourceName: manifest.manifestResourceName, parseManifestBase64: manifest.parseManifestBase64 };
  }
  return parts;
}; })();

module.exports = { sitemapXmlFor: undefined, createVerifyReader: undefined, singleFlightFirstReads: undefined, PAGE_READ_CONCURRENCY, PAGE_READS_END_WAIT_MS, prepareReads };
lazyExport(module.exports, 'sitemapXmlFor', () => { prepareReads(); return sitemapXmlFor; }); lazyExport(module.exports, 'createVerifyReader', () => { readerParts(); return createVerifyReader; });
lazyExport(module.exports, 'singleFlightFirstReads', () => singleFlight.singleFlightFirstReads); // the scheduler's own getter prepares it
