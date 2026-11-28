#!/usr/bin/env node
'use strict';
// verify-model-app: reconcile an App Spec against the DEPLOYED app and report any missing artifacts
// (entities/columns/views/charts/forms/sitemap subareas + icons). Read-only: it only READS the org — no
// create/update/delete — and writes nothing into the app folder. Its SDK works in a throwaway temporary
// workspace, removed when the run ends, so it never opens the folder's persistent `.maker-workspace` (which belongs
// to the environment it was first opened for, and is the build's). `--workspace` (default
// <spec-dir>/.maker-workspace) names only where the build's baseline, `last-applied.json`, is READ from.
// Exit non-zero if anything declared is missing — catches silent partial builds.
//
// Usage: node verify-model-app.js --env <orgUrl> --spec @<app-folder>/app-spec.json [--language-code|--languageCode <lcid>] [--workspace <dir>]
//
// `--language-code <lcid>` (or `--languageCode`) is the flag the build takes (build-model-app.js), and is read the same way: pass it when the build was
// run with it. A form's tab and section labels are written in the build's authoring language — that flag, else the spec's `languageCode`, else the
// organization's base language — and verify holds the labels the spec writes as strings to the same one, so a build run with the flag in an organization
// whose base language is another one is verified only when verify is given the flag too (or the spec pins `languageCode`). Without either, verify
// uses the organization's base language. When it can establish no language at all — the organization cannot be read — those labels are neither passed
// nor failed: they are listed under `unverified`, in the output and in the result JSON, with the reason and the flag that settles it.
//
// A language is also one the form's READ may not carry. The platform decides which languages' labels go into the FormXML a caller reads, and it can
// return fewer than the form stores (live: a form built with Spanish captions in an English-language organization, the Spanish captions stored, reads
// back with every label in English). When no label of the form's FormXML is in the language a label is compared in, that label is not missing — the read
// cannot show it — so it is read from a TRANSLATION EXPORT of the app's solution instead: one `ExportTranslation` request (readerFor's translationLabels,
// lib/translation-labels.js), made only when such a caption is there to check and shared by the whole run, which carries every provisioned language — the
// published layer — keyed by the id of each tab and section. A caption it shows right passes and one it shows different, or not at all, is a mismatch.
// What it cannot settle (the export fails or cannot be read, or has no row for the element) is listed under `unverified` as before, with the reason, the
// languages the read does carry and what to do (check it in Power Apps with that language, or, for a label written as a string, verify in a language the
// read carries); a label map is compared at the languages the read carries, and for the others the same way. A language the read does carry is compared
// strictly, as ever, from the read. COST: the export is one request — 7.5–11.2 s for a solution of one table, more as the solution grows, because it
// exports every label of it — sent once and never again on a throttled or unavailable answer; a run with no such caption makes none.
//
// Result JSON: { ok, present, total, missing, errors } and, only when a check could not be decided, `unverified: [ "<kind>:<name> (<reason>)" ]`.
// `unverified` does not change `ok` or the exit status.
//
// Every `WARNING:` line this prints on stderr is also in the result, as the optional `warnings: [ "<message>" ]`: the same messages, without the prefix,
// in the order they were printed, and left out when there is none. They are the spec's own (validateAppSpec's — among them the findings that verification
// alone downgrades from errors to warnings: a relationship-name collision and the two column rules) and, last, a page workspace the run could not remove.
// A caller that reads only the JSON would otherwise lose what a person reads on stderr. `warnings` does not change `ok` or the exit status, and it is there
// on a failed verification and on a refused spec ({ ok: false, errors, warnings }) as on a passed one. A run that stops on an unexpected error prints that
// error on stderr and no JSON, as ever.
//
// The result is pure ASCII: every character above U+007E — the em dash of a warning, a Spanish label or a Japanese form name in a message, an accented folder name — is a `\uXXXX`
// escape, which any JSON parser reads back as the original text. A raw one is garbled by the code page of the console that captures it (Windows PowerShell 5.1 reads a child's
// stdout as OEM text), and an agent reads this off a console. stderr is for people and is not escaped.

const fs = require('node:fs');
const path = require('node:path');
const { parseArgs, validateFlags, readLanguageCodeFlag, readJsonArg, emitResult, dataverseOrigin } = require('./lib/dataverse-auth.js');
const { createAzHttpClient } = require('./lib/sdk-http-client.js');
const { nodeTransport } = require('./host/node-transport.js');
const { ambientPorts } = require('./host/ambient-ports.js');
const { readTranslationLabels, isTranslationExport } = require('./lib/translation-labels.js');
const { verifySpec } = require('./lib/verify-spec.js');
const { readBaseline } = require('./lib/deployed-baseline.js');
const { readVerifyManifest, readLiveForm } = require('./lib/declared-form-io.js');
const { readLiveDashboard } = require('./lib/declared-dashboard-io.js');
const { readLiveRule } = require('./lib/declared-rule-io.js');
const { readLiveBpf } = require('./lib/declared-bpf-io.js');
const { appUniqueName } = require('../engine/contract/app-unique-name.js');
const { validateAppSpec, migrateAppSpec } = require('./lib/app-spec.js');
const { readRelationshipsOf, findRelationshipHolder } = require('./lib/relationship-metadata.js');
const { odataLit } = require('./lib/odata.js');
const { createNodeEngine, rethrow } = require('./host/engine-node-core.js');
const { makeGenpageSdk } = require('./lib/genpage-sdk.js');
const { leftOnDiskWarning } = require('../engine/support/left-on-disk.js');
const { makeTempWorkspace, sdkWorkspace } = require('./lib/temp-workspace.js');
const { mapLimit } = require('../engine/support/map-limit.js');
const { assertSafeOutputDir } = require('./lib/safe-fs.js');
const { depthFromMask } = require('../engine/features/security/role-privileges.js');
const { appEntityComponentsFor, appMainFormsFor, appComponentRows } = require('../engine/features/app/app-components.js');
const { readChoiceAttributes } = require('../engine/features/views/filter-labels.js');
const { readStatusReasons, readAlternateKeys } = require('./lib/status-reasons-keys.js');
const { readTableFlags } = require('../engine/features/tables/schema-feature-contract.js');
const { readExistingDateBehaviors } = require('../engine/features/tables/date-behavior.js');
const { verifyFieldSecurity } = require('./lib/field-security.js');
const { sameDashboardLayers } = require('../engine/features/forms/formxml-layers.js');
const { orgLanguageOnce } = require('../engine/read/navigation-language.js');
// The app's id and the ids of the roles associated with it live in lib/app-roles.js: the design document reads the same relationship. Still exported from here.
const { appIdFor, appRoleIdsFor } = require('./lib/app-roles.js');
const { makeWritesBlocking } = require('./lib/output-redaction.js');
const { createCommandStateTransport } = require('./lib/command-state-transport.js');
const { verifyCommandStates } = require('./lib/command-state-read.js');
const { uniqueKeys } = require('../engine/support/unique-keys.js');

// An SDK on a THROWAWAY workspace — a temporary folder `dispose()` removes — and never on the app folder's own.
//
// For the run's own reads: every one of them goes to the server (queries, catalog and relationship reads,
// the privilege and setting reads), so nothing in the app folder's workspace could answer them, and opening it
// would only tie a read-only verify to the environment that workspace was first opened for (the SDK refuses a
// workspace for another one, WORKSPACE_ORG_MISMATCH) — a folder built in one environment and imported into another
// could not be verified there — and bind a folder that has no workspace yet to whichever environment verified first.
//
// For a dashboard read (readerFor's dashboardComponents) the tiles verify checks must be the server's: read
// through the build's own workspace, a copy holding unpushed edits — or one another writer changed mid-read — was
// what got verified, and a forced refresh there could discard a concurrent writer's edit. A fresh workspace has no
// local copy to read, discard or race with, and a fresh SDK no cached read to hand back. One per read, not per run:
// a second read of the same dashboard must not come from the first one's cache.
async function throwawaySdk(env, httpClient, prefix, sdkOptions) {
  const dir = makeTempWorkspace(prefix);
  const { holdSdk, cleanup } = sdkWorkspace(dir);
  try {
    return { sdk: await makeProvision(env, dir, httpClient, sdkOptions, holdSdk), dispose: () => cleanup({ quietly: true }) };
  } catch (e) {
    cleanup({ quietly: true });
    throw e;
  }
}

// The reader for ONE dashboard read: a throwaway SDK (throwawaySdk), deleted after it. The HTTP client — and with it
// the Azure CLI token — is shared: `opts.httpClient` (the run's own), else one made on the first read. A client per
// read ran `az account get-access-token` once per dashboard. `opts.makeClient` is a test seam.
function isolatedReaderFor(env, opts = {}) {
  let client = opts.httpClient || null;
  const makeClient = opts.makeClient || createAzHttpClient;
  // sdkOptions.themeReads: the theme's read (readerFor's appTheme), strict theme policy (lib/app-theme-reads.js), `verify-theme-` folder, read where it always was. Without it, `throwawayPrefix` names the folder ALONE (the engine's lease judges its own theme reads): one of the two names, else refused before a folder is made.
  const nameOnly = (options) => { const named = options ? options.throwawayPrefix : undefined; if (named === undefined) return 'verify-dashboard-'; if (['verify-theme-', 'verify-dashboard-'].includes(named)) return named; throw new TypeError('verify: a throwaway folder is named verify-theme- or verify-dashboard-'); };
  return async (sdkOptions) => throwawaySdk(env, client || (client = makeClient(env, nodeTransport(env))), sdkOptions && sdkOptions.themeReads ? 'verify-theme-' : nameOnly(sdkOptions), sdkOptions);
}

async function makeProvision(env, workspaceDir, httpClient = createAzHttpClient(env, nodeTransport(env)), sdkOptions = {}, holdSdk = (sdk) => sdk) {
  // A link at the workspace root would make the SDK storage follow it. Refuse before the
  // factory runs. An explicit real directory is created if missing, then re-checked.
  // The module's own fs, not a second copy: a caller that replaced fs must see the same create.
  assertSafeOutputDir(workspaceDir, { create: true, fs });
  const { createMakerSdk, createNodeWorkspaceStorage } = require('./lib/maker-sdk.js');
  const sdk = holdSdk(createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(workspaceDir), instanceUrl: env, httpClient, ...(sdkOptions && sdkOptions.themeReads ? { themeReads: true } : {}) }));
  await sdk.initWorkspace();
  // Only the SDK is returned. The raw `httpClient` used to come back with it because the role
  // privilege check had no SDK surface to read `EntityDefinitions(...)?$select=Privileges`; the
  // vendored bundle now exposes `getEntityPrivileges`, so that escape hatch is gone. Handing the
  // raw transport back with no caller is worse than useless — it advertises a bypass of the SDK
  // that this file deliberately no longer takes.
  return sdk;
}

// Resolve the app's sitemap XML: appmodule (by unique name) -> appmodulecomponents (type 62) ->
// sitemaps. Returns '' when the app / sitemap can't be found.
async function sitemapXmlFor(sdk, appUnique) {
  const apps = await sdk.queryRecords('appmodule', { select: ['appmoduleid', 'appmoduleidunique'], filter: `uniquename eq '${odataLit(appUnique)}'`, top: 1 });
  const app = apps && apps[0];
  if (!app) return '';
  const comps = await appComponentRows(sdk, app.appmoduleidunique, 62, { top: 1 });
  const smId = comps && comps[0] && comps[0].objectid;
  if (!smId) return '';
  const sms = await sdk.queryRecords('sitemap', { select: ['sitemapxml'], filter: `sitemapid eq ${smId}`, top: 1 });
  return (sms && sms[0] && sms[0].sitemapxml) || '';
}

// How many pages readerFor's pageCodes reads at once. A page read is its rows' bytes and its conversation, a handful of requests, so a few at a
// time keeps a verify of a large app quick without opening a wide fan of requests against one environment.
const PAGE_READ_CONCURRENCY = 4;

// The longest verify waits for the page backend to close and remove the workspace its reads were writing into — in readerFor's endPageReads, and again in the
// final dispose() before the process ends. That takes the storage calls already under way, a moment; this only bounds a backend that cannot answer.
const PAGE_READS_END_WAIT_MS = 10000;

// The SDK resolves a table's EntitySetName with one metadata GET before the table's first record read, and
// remembers only the ANSWER — so reads of one table that start together each ask for it. Verify's checks
// overlap, and many of them read the same table (every view reads `savedquery`, every persona `role`), so
// the first read of each table goes by itself and the others start when its answer is cached: the same
// requests as when the checks ran one after another, not one extra per overlapping read.
//
// A first read that FAILS cached nothing, so the next waiting read becomes the first and the failure is
// never shared — each check still reports the outcome of its own read. Everything but `queryRecords`
// is the SDK's own, bound to it.
function singleFlightFirstReads(sdk) {
  if (!sdk || typeof sdk.queryRecords !== 'function') return sdk;
  const cached = new Set();
  const firstReads = new Map();
  const queryRecords = async (set, query) => {
    const table = String(set);
    while (!cached.has(table)) {
      const inFlight = firstReads.get(table);
      if (!inFlight) {
        const read = sdk.queryRecords(set, query);
        firstReads.set(table, Promise.resolve(read).then(() => { cached.add(table); }, () => {}).then(() => { firstReads.delete(table); }));
        return read;
      }
      await inFlight;
    }
    return sdk.queryRecords(set, query);
  };
  return new Proxy(sdk, {
    get(target, prop) {
      if (prop === 'queryRecords') return queryRecords;
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

function readerFor(sdk, appUnique, opts) {
  opts = opts || {};
  // The command rows are read with the run's raw client (opts.commandStateClient) at the SDK's own api root, as list-command-states.js reads them.
  const commandStateRoot = sdk && sdk.dataverse && typeof sdk.dataverse.apiUrl === 'function' ? (path) => sdk.dataverse.apiUrl(path) : null;
  sdk = singleFlightFirstReads(sdk);
  const orgBase = orgLanguageOnce((path) => sdk.dataverse.get(path));
  // The page backend (lib/genpage-sdk.js): the environment's pages and one page's source. It reads by page id, so no app id is needed.
  const genpage = opts.genpage;
  const workspaceDir = opts.workspaceDir;
  const { fetchSitemap: _fetchSitemap, sitemapGenPageIds: _sitemapGenPageIds } = require('../engine/features/app/sitemap-pages.js');
  const { manifestResourceName: _manifestResourceName, parseManifestBase64: _parseManifestBase64 } = require('../engine/features/pages/manifest.js');

  // Memoize fetchSitemap: both sitemapXml and sitemapPageIds share one live query (one snapshot).
  let sitemapP;
  const memoSitemap = () => (sitemapP || (sitemapP = _fetchSitemap(sdk, appUnique)));
  // Memoized app TABLE components — one live read per verify run, keyed by the wanted-table set.
  const appComponentsP = new Map();
  const appMainFormsP = new Map();
  // The user running verify, read once: servedMainForms asks the platform what THIS user is served. The id
  // is interpolated into the function's `User` alias, so only a canonical GUID is accepted.
  let callerIdP;
  const callerId = () => (callerIdP || (callerIdP = (async () => {
    const who = await sdk.dataverse.get('/WhoAmI');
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
  // The scan is a failure when the answer is no list of tables (a sign-in or proxy page, `{}`, `null`: lib/maker-sdk.js
  // refuses it, TABLES_UNREADABLE). Read as "no tables", it reported every declared table as missing — a verdict about
  // the app from an answer that said nothing about it — and it is now the verify that fails, with the reason.
  let catalogP;
  // Set once verifySpec has ended this reader's page reads (endPageReads, below): no page read starts again until the next pass begins.
  let pageReadsEnded = false;
  const beginVerificationPass = () => { catalogP = null; pageReadsEnded = false; };
  const catalog = () => {
    if (!catalogP) {
      catalogP = Promise.resolve().then(() => sdk.findTables('')).catch((err) => {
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
    // The configuration kinds (lib/configuration-artifacts.js verifyConfiguration), read through this reader's SDK: each declared item's
    // definition, its binding when the build was given one (--deployment-settings), a required variable's value, a Custom API's
    // implementation, a rule's publication and the solution's version. Reads only.
    // Under `configurationIdentity: "stable-v1"` the workspace's binding store (`managedManifest`, readVerifyManifest) names the one
    // row each item is checked at (lib/configuration-protected.js protectedVerifyPort): never a name lookup, never a write.
    configuration: async (spec, bindings, managedManifest) => {
      const C = require('./lib/configuration-artifacts.js');
      const solutionUniqueName = spec && spec.solution && spec.solution.uniqueName;
      const creates = spec && spec.configurationIdentity === 'stable-v1'
        ? require('./lib/configuration-protected.js').protectedVerifyPort({ spec, manifest: managedManifest, dataverse: sdk.dataverse, solution: solutionUniqueName, bindings })
        : undefined;
      return C.verifyConfiguration(spec, C.configurationContext({ sdk, bindings, solutionUniqueName, creates }));
    },
    findTable: async (logical) => {
      const l = String(logical).toLowerCase();
      const tables = await catalog();
      return (tables || []).find((x) => String(x.logicalName).toLowerCase() === l) || null;
    },
    findColumns: async (logical) => sdk.findColumns(logical),
    // Grid data visualization (preview) for one column. Passed straight through — including the raw
    // 404 the SDK emits on an environment where the preview is not provisioned, which verify-spec
    // interprets (it must stay distinguishable from the legitimate 'None' answer).
    columnVisualization: async (logical, columnLogical) => sdk.getColumnVisualization(String(logical).toLowerCase(), String(columnLogical).toLowerCase()),
    // choiceAttributes(entity, { languageCode }): the table's choice columns with every option and every
    // language of its labels — what the build resolves a view filter's option LABEL against, so verify expects
    // the value the build wrote (engine/features/views/filter-labels.js). Raw client like the relationship reads below, for
    // the reason that module gives. It never throws: a read that fails answers { state: 'error' }, which verify
    // reports as a label it could not resolve.
    choiceAttributes: (logical, o) => readChoiceAttributes(sdk.dataverse, logical, o || {}),
    queryRecords: (set, o) => sdk.queryRecords(set, o),
    // entityRelationships(childLogical): detailed rows for the relationship check. ManyToOne is
    // the 1:N seen from the child; ManyToMany is read from entity1. A failed read throws so
    // verify-spec's catch turns it into an empty list — fail closed, same as before.
    entityRelationships: async (childLogical) => {
      const client = sdk.dataverse;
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
    relationshipHolder: async (schemaName, candidates) => findRelationshipHolder(sdk.dataverse, schemaName, { candidates }),
    // commandBar(entity): truthy when a command bar (appaction set) exists for the entity — the identity
    // the build/teardown use (resolveArtifact('command', { entity })). Best-effort — a resolve failure
    // reads as absent (fail-closed for a read-only check).
    commandBar: async (entity) => {
      const items = await sdk.resolveArtifact('command', { entity: String(entity).toLowerCase() });
      return !!(items && items[0] && items[0].id);
    },
    // webResource(name): the web resource of that name as a plain read answers it (its published layer), with its content — the same read
    // the build makes before it reuses one — or null when there is none:
    //   GET /webresourceset?$select=webresourceid,content&$filter=name eq 'contoso_/scripts/form.js'&$top=1
    //   { "value": [ { "webresourceid": "…", "content": "dmFyIEZvcm0gPSB7…" } ] }
    // commandStates(spec): each declared commandStates[] entry checked against its row's stored flags (lib/command-state-read.js). Only when
    // the run gave its raw client: without one the capability is absent and verify fails every declared entry rather than pass it.
    ...(opts.commandStateClient && commandStateRoot ? {
      commandStates: async (spec) => verifyCommandStates(createCommandStateTransport({ client: opts.commandStateClient, apiUrl: commandStateRoot }), spec),
    } : {}),
    webResource: async (name) => {
      const rows = await sdk.queryRecords('webresource', { select: ['webresourceid', 'content'], filter: `name eq '${odataLit(name)}'`, top: 1 });
      const row = rows && rows[0];
      return row && row.webresourceid ? { id: row.webresourceid, content: row.content } : null;
    },
    // statusReasons(entity) / alternateKeys(entity): the table's status reasons, with their states, and its alternate keys, with their
    // columns — one narrow read each, made only for a table that declares any (lib/status-reasons-keys.js). They never throw: a read that
    // fails answers { state: 'error', why }, which verify reports on the checks it was for.
    statusReasons: (logical) => readStatusReasons(sdk.dataverse, logical),
    alternateKeys: (logical) => readAlternateKeys(sdk.dataverse, logical),
    // Declared date behaviours, table flags and field security (lib/verify-spec.js asks only for what a spec declares). Each read
    // answers what it could not read as unknown rather than throwing.
    dateBehaviors: (logical) => readExistingDateBehaviors(sdk, logical),
    tableFlags: (logical) => readTableFlags(sdk, logical),
    fieldSecurity: (spec) => verifyFieldSecurity(spec, { sdk, provision: sdk }),
    // rolePrivileges(roleId): what the deployed role actually GRANTS, as [{ privilegeId, depth }].
    // The `roleprivileges` intersect row carries `privilegedepthmask` — a BITMASK (1 Basic /
    // 2 Local / 4 Deep / 8 Global), which is NOT the same encoding as the `Depth` name the SDK
    // writes via ReplacePrivilegesRole, so it is translated here into the depth NAME the pure
    // comparison speaks in. A role with no privileges legitimately returns [];  a READ FAILURE
    // must propagate (verify-spec turns a non-array into a fail-closed finding) rather than look
    // like an empty grant.
    // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/roleprivileges
    rolePrivileges: async (roleId) => {
      const rows = await sdk.queryRecords('roleprivileges', {
        select: ['privilegeid', 'privilegedepthmask'],
        filter: `roleid eq ${roleId}`,
        // Follow @odata.nextLink to completion rather than capping with `top`. Verified live: a
        // System Administrator role returned EXACTLY 5000 rows against the previous `top: 5000`,
        // i.e. it was silently truncated at the cap. A truncated page is the worst shape for this
        // check — a declared privilege that simply fell off the end reads as NOT HELD, so verify
        // reports a correctly configured role as missing privileges. Not combined with `top`:
        // Dataverse honors $top as a hard cap and omits @odata.nextLink, and the SDK rejects
        // paginate+top for exactly that reason.
        paginate: true,
      });
      return (rows || []).map((r) => ({
        privilegeId: String((r && r.privilegeid) || ''),
        // `privilegedepthmask` is a BITMASK and can carry several bits at once (7, 15, …), so the
        // depth is the HIGHEST bit set — see depthFromMask in engine/features/security/role-privileges.js for why an
        // exact-match lookup made correctly configured roles report as too shallow.
        depth: depthFromMask(r && r.privilegedepthmask),
      }));
    },
    // retrieveSetting(name, { appUniqueName }): the EFFECTIVE app-scoped value of a Dataverse setting,
    // for the AI app-feature reconcile. Wired here (not in the pure core) so the reader stays injectable
    // and existence-only callers skip the check entirely. Errors PROPAGATE: verifySpec catches them per
    // feature and reports the read failure as a not-present check, which is the fail-closed direction —
    // a verify that cannot prove a feature is in effect must not claim it is.
    retrieveSetting: async (name, opts) => sdk.retrieveSetting(name, opts || {}),
    // isdefault and formxml are two proofs of the same published systemform row. verifySpec asks
    // for both, so one select replaces the two GETs the verify trace counted. Not cached on the
    // reader: the same reader is reused across verifies, and the row can change between them.
    // verifySpec memoizes the promise for a single pass. The dashboard published/draft bracket
    // stays its own read.
    formRow: async (_entity, formId) => {
      const rows = await sdk.queryRecords('systemform', {
        select: ['formid', 'isdefault', 'formxml'],
        filter: `formid eq ${formId}`,
        top: 1,
      });
      const row = rows && rows[0];
      if (!row) return null;
      return { isDefault: row.isdefault === true, formxml: row.formxml || null };
    },
    // formDefaultState(entity, formId): a Main form's actual default flag. Kept for a reader that
    // is asked for the flag alone. Errors propagate as a fail-closed finding.
    // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/systemform
    formDefaultState: async (_entity, formId) => {
      const rows = await sdk.queryRecords('systemform', {
        select: ['formid', 'isdefault'],
        filter: `formid eq ${formId}`,
        top: 1,
      });
      const row = rows && rows[0];
      return row ? { isDefault: row.isdefault === true } : null;
    },
    // formTopology(entity, formId): the deployed FormXml, so verify can prove the LAYOUT and not just
    // that a form row exists. Errors propagate to verify-spec, which reports the read failure as a
    // not-present check — a layout nobody could read is unverified, not correct. A direct call
    // always re-reads: a later verify on this reader must see a row that changed after the last one.
    formTopology: async (_entity, formId) => {
      const rows = await sdk.queryRecords('systemform', {
        select: ['formid', 'formxml'],
        filter: `formid eq ${formId}`,
        top: 1,
      });
      const row = rows && rows[0];
      return (row && row.formxml) || null;
    },
    // translationLabels(solutionUniqueName): the captions of the solution's forms in EVERY provisioned language, from ONE translation export of the solution
    // (lib/translation-labels.js) — what a tab's or a section's caption is compared with in a language the form's own read does not carry. Answers
    // { ok: true, languages, lookup } or { ok: false, reason } and never throws. verifySpec asks for it at most once a pass, and only when a caption needs it; it is not cached
    // here, because the reader is reused across verifies and the export is the published layer, which a later verify must see change. A caller that hands its own export client (opts.translationExportClient: the build's engine route) is asked alone, even when it has none.
    translationLabels: (solutionUniqueName) => readTranslationLabels(Object.prototype.hasOwnProperty.call(opts, 'translationExportClient') ? opts.translationExportClient : sdk.dataverse, solutionUniqueName),
    // servedMainForms(entity): the Main forms the platform serves the user running verify for a table,
    // first to last — the order a user without a remembered form opens them in (AB#6736948). The public
    // RetrieveFilteredForms function is the platform's own answer to "which forms may this user open,
    // in which order": it applies each form's security roles and <DisplayConditions Order>. It returns
    // ids only, e.g.
    //   { "value": [ { "@odata.type": "#Microsoft.Dynamics.CRM.systemform", "formid": "<guid>" }, … ] }
    // so the names come from one systemform read. Each entry is { id, name }. Errors propagate: verify
    // reports an order it could not read as not verified.
    // See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrievefilteredforms
    servedMainForms: async (entity) => {
      const logical = String(entity).toLowerCase();
      const userId = await callerId();
      const res = await sdk.dataverse.get(`/systemforms/Microsoft.Dynamics.CRM.RetrieveFilteredForms(EntityLogicalName=@e,FormType=@t,User=@u)?@e='${odataLit(logical)}'&@t=2&@u={'@odata.id':'systemusers(${userId})'}`);
      // `dataverse.get` RESOLVES on a non-2xx, so the status is checked explicitly.
      if (!res || res.status < 200 || res.status >= 300) throw new Error(`RetrieveFilteredForms returned HTTP ${res && res.status}`);
      const bare = (id) => String(id || '').replace(/[{}]/g, '').toLowerCase();
      const ids = ((res.body && res.body.value) || []).map((r) => bare(r && r.formid)).filter(Boolean);
      const rows = await sdk.queryRecords('systemform', { select: ['formid', 'name'], filter: `objecttypecode eq '${odataLit(logical)}' and type eq 2`, top: 250 });
      const nameOf = new Map((rows || []).map((r) => [bare(r.formid), String(r.name || '')]));
      return ids.map((id) => ({ id, name: nameOf.get(id) || id }));
    },
    // dashboardComponents(dashboardId): the deployed dashboard's tiles, parsed by the SDK's own
    // dashboard deserializer — the path download already reads them through — so verify sees each
    // tile's TargetEntityType / ViewId / VisualizationId exactly as a rebuild would, instead of
    // regex-parsing FormXML a second way. Errors propagate: verify reports unreadable tiles as
    // unverified, never as correct.
    //
    // What is checked must be what users see: the PUBLISHED dashboard. The SDK's dashboard read is the
    // unpublished draft (RetrieveUnpublished), and verify runs in the build's workspace, where a plain fetch
    // keeps a copy holding unpushed edits while the server has not moved — so a fix saved in Maker but not
    // published, or never pushed at all, passed while users still saw the broken dashboard. The deserializer
    // is kept (download reads tiles through it, and a second FormXML parser would drift from it), and the
    // read is refused unless it IS the published dashboard: the server's draft FormXML is the published row's —
    // both before AND after the fetch the tiles come from (checked only after it, a draft the fetch had cached
    // and a maker then discarded passed, while the published dashboard was broken throughout). The fetch goes into
    // a throwaway workspace (opts.isolatedReader — isolatedReaderFor), never the build's, whose copy may hold
    // unpushed edits or be written by another process mid-read. Callers without one (tests) read through `sdk`.
    //
    // "IS the published dashboard" is decided in the languages the published read carries (engine/features/forms/formxml-layers.js,
    // sameFormXmlAcrossLayers), not by the two texts alone: the two reads do not carry the same languages. Live, in an
    // organization with Spanish provisioned beside its base language, the draft read held a 3082 label in every cell
    // that the published read did not, on a dashboard nothing had written since its publish, so every dashboard there
    // was "not published". A label in a language the published read carries none of is set aside; anything else that
    // differs — a tile, a cell, an attribute, a label in a language it carries — is a change, and a FormXML that is not
    // one well-formed XML document is one too. Two equal texts are the same dashboard, as before.
    //
    // For a user whose own language is the organization's second one, the published read carries both languages (the user's own first) and words a
    // caption another way than the draft, on a dashboard nothing has written since its publish. The two `@odata.etag`s are the same after a publish, and
    // after an app's publish, which does not copy the draft (live-verified). At the same token, for such a read, only captions outside the organization's
    // base language (orgBase: read once per reader, only then; unread, nothing is set aside) are excused — so an unpublished translation is not seen.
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
    // appTheme(spec): app.theme (Preview) as engine/features/app/app-theme.js verifyAppTheme reads it — [{ key, ok, state, code?, reasons? }].
    // Read on a throwaway SDK made with the strict theme read policy (opts.isolatedReader({ themeReads: true })): the
    // policy belongs to the SDK's client, and the run's own SDK was not made with it. Asked only for a spec that declares a
    // theme (lib/verify-spec.js), so a spec without one loads nothing and reads nothing more; each check is its own theme run, or only the caller's (opts.themeRunFor: the build's engine route), never then the ambient one.
    appTheme: async (spec) => {
      if (!opts.isolatedReader) throw new Error('the app theme reader needs an isolated reader');
      const appId = await appIdFor(sdk, appUnique);
      if (!appId) throw new Error(`app ${appUnique} was not found`);
      const reader = await opts.isolatedReader({ themeReads: true });
      try {
        const { verifyAppTheme } = require('../engine/features/app/app-theme.js');
        return await verifyAppTheme(spec, { sdk: reader.sdk, themeRun: opts.themeRunFor ? opts.themeRunFor(reader.sdk) : require('./lib/app-theme-reads.js').ambientThemeRunFor(reader.sdk), appId, solution: spec.solution && spec.solution.uniqueName });
      } finally {
        reader.dispose();
      }
    },
    dashboardComponents: async (dashboardId) => {
      const publishedDashboard = async () => {
        const [row] = (await sdk.queryRecords('systemform', { select: ['formid', 'formxml'], filter: `formid eq ${dashboardId}`, top: 1 })) || [];
        const draft = await sdk.dataverse.get(`/systemforms(${dashboardId})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formxml`);
        // `dataverse.get` RESOLVES on a non-2xx, so the status is checked explicitly.
        if (!draft || draft.status < 200 || draft.status >= 300) throw new Error(`the draft of dashboard ${dashboardId} could not be read (HTTP ${draft && draft.status})`);
        const draftXml = draft.body && draft.body.formxml;
        if (!row || typeof row.formxml !== 'string' || typeof draftXml !== 'string') throw new Error(`the FormXML of dashboard ${dashboardId} could not be read`);
        const version = draft.body['@odata.etag'];
        const same = sameDashboardLayers(row.formxml, draftXml, { published: row['@odata.etag'], saved: version }, orgBase);
        if (!(typeof same === 'boolean' ? same : await same)) throw new Error(`dashboard ${dashboardId} has changes that are not published — publish it, then verify`);
        if (typeof version !== 'string' || version === '') throw new Error(`the version of dashboard ${dashboardId} could not be read`);
        return { xml: row.formxml, version };
      };
      const before = await publishedDashboard();
      const reader = opts.isolatedReader ? await opts.isolatedReader() : { sdk, dispose: () => {} };
      let art;
      try {
        await reader.sdk.fetchArtifact('dashboard', dashboardId);
        art = await reader.sdk.getArtifact('dashboard', dashboardId);
      } finally {
        reader.dispose();
      }
      const after = await publishedDashboard();
      if (after.xml !== before.xml || after.version !== before.version) throw new Error(`dashboard ${dashboardId} changed while it was being read — verify again`);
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
    // sitemapXml (string, fail-closed '') for entity/icon hasElement checks — from the discriminated sitemap
    // read. Returning '' on failure suppresses entity/icon checks without aborting the whole verify.
    sitemapXml: async () => { const r = await memoSitemap(); return r.ok ? r.xml : ''; },
    // The app's TABLE components, so verify can tell "the sitemap shows this table" from
    // "the app module actually contains it". Memoized per wanted-set — one live read per verify run.
    appEntityComponents: (wanted) => {
      const key = (wanted || []).join(',');
      if (!appComponentsP.has(key)) appComponentsP.set(key, appEntityComponentsFor(sdk, appUnique, wanted));
      return appComponentsP.get(key);
    },
    appMainForms: (unique, tables, { strict = false } = {}) => {
      const key = JSON.stringify([unique, tables, strict]);
      if (!appMainFormsP.has(key)) appMainFormsP.set(key, appMainFormsFor(sdk, unique || appUnique, tables, { strict }));
      return appMainFormsP.get(key);
    },
    appRoleIds: () => appRoleIdsFor(sdk, appUnique),
  };

  // entityPrivileges(logical): the privilege set a table exposes, as [{ PrivilegeId, PrivilegeType, ... }].
  // Read through the SDK's `getEntityPrivileges`, which resolves the SAME source the SDK uses when it
  // WRITES a role, so the comparison cannot disagree with the write about which PrivilegeId means
  // "Read on account".
  //
  // This used to be a raw `httpClient` read of `EntityDefinitions(LogicalName='x')?$select=Privileges`,
  // because the SDK had no privilege READ at all — it could create and delete roles but never see what
  // a table exposes — and `fetchEntityMetadata` PROJECTS `Privileges` away permanently by design (its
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
  //    place — an absent privilege set is never read as "nothing missing".
  //
  // Still conditional on a wired SDK for the same reason as before: when the reader cannot be built
  // it must be ABSENT rather than broken, so verify-spec skips the role-privileges check entirely
  // (it requires both `rolePrivileges` and `entityPrivileges`) instead of reporting a false failure.
  base.entityPrivileges = async (logical) => {
    const rows = await sdk.getEntityPrivileges(String(logical).toLowerCase());
    return (rows || []).map((p) => ({ Name: p.name, PrivilegeId: p.privilegeId, PrivilegeType: p.privilegeType }));
  };

  // Only expose page-authority readers when a page backend is wired — absent it, verifySpec fails closed
  // for a page-bearing spec (missing methods → unableToRun).
  if (genpage) {
    let existenceP;
    let existenceRunning = false;
    let manifestP;
    const PAGE_READS_ENDED = 'the page reads were ended: the verification pass no longer needs them';

    // MEMBERSHIP: the app's live sitemap page ids. Fail-closed: throw when the sitemap is unreadable.
    // verifySpec catches reader-incapacity via the method-presence check, not a try/catch here; a throw
    // propagates to the build gate which converts it to a non-zero exit (design §13.1).
    base.sitemapPageIds = async () => {
      const r = await memoSitemap();
      if (!r.ok) throw new Error(`could not read the app sitemap during verify (${r.reason})`);
      return _sitemapGenPageIds(r.xml);
    };

    // EXISTENCE: env-wide generative-page id set. Memoized (one enumerateEnv per verify run). Throw on
    // failure — fail-closed: an unknown environment means we cannot tell deployed from absent.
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

    // IDENTITY: the durable page manifest web resource. Returns null when absent OR corrupt — verifySpec
    // treats null as unableToRun (page-identity) on a page-bearing spec. Memoized (one read).
    base.manifest = () => (manifestP || (manifestP = (async () => {
      const name = _manifestResourceName(appUnique);
      const rows = await sdk.queryRecords('webresource', { select: ['content'], filter: `name eq '${odataLit(name)}'`, top: 1 });
      const b64 = rows && rows[0] && rows[0].content;
      // parseManifestBase64 returns null on bad base64, bad JSON, wrong schemaVersion, corrupt entries, or
      // duplicate keys/pageIds. A null manifest on a page-bearing spec → unableToRun in verifySpec.
      return b64 ? _parseManifestBase64(b64) : null;
    })()));

    // pageCode(id): the source of THAT page, read by id. Caches the result so repeated calls for the same id never
    // re-read. Fail-closed: a read that fails rejects (throws) so the caller receives a page-code miss rather than
    // silently receiving empty code — and so does a page the SDK holds as raw files, with no source to read, which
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
    // has — one bad page costs its own miss, never its neighbours'.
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
    // discardWorkspaces) before this answers — so a verify CLI that exits right after has left no folder of page sources behind. A read already
    // in flight cannot be cancelled — it is a request — but it can no longer write: its next storage call is refused, and it fails by itself.
    // The wait is bounded, and this never throws: it may delay the end of a pass for a moment, not hold it.
    base.endPageReads = async () => {
      pageReadsEnded = true;
      // A listing that was cut short is not the answer to remember for a later pass.
      if (existenceRunning) existenceP = undefined;
      if (typeof genpage.discardWorkspaces !== 'function') return;
      let timer;
      const bound = new Promise((resolve) => { timer = setTimeout(resolve, Number.isInteger(opts.endWaitMs) ? opts.endWaitMs : PAGE_READS_END_WAIT_MS); });
      try {
        await Promise.race([Promise.resolve().then(() => genpage.discardWorkspaces()).catch(() => {}), bound]);
      } finally {
        clearTimeout(timer);
      }
    };
  }
  return base;
}

// `--inspect-components`: the spec's command controls as engine/verify/feature-verify.js targets, one per table. Each control is asked
// about on the surface its `location` deploys to — the SDK's own mapping (its command adapter: MainTab → Form, HomeTab →
// HomePageGrid, ContextualTab → SubGridStandard) — and a flyout's or split button's children under its caption (the
// inspection walks through the group the adapter puts between them).
//
// Identity. The build records no row id for a control, so every target here is DISCOVERY by caption: the inspection still
// tells a missing, misplaced, hidden, disabled or duplicated control apart, but one it finds is `unverified` (CAPTION_ONLY)
// and never a pass — a caption cannot tell the build's row from another solution's. That is deliberate, not a gap to
// paper over: a control becomes verifiable only once its row id is recorded, and until then the flag answers what it can
// and fails the run rather than pass on a caption. No `appModuleId` either: the build binds a command bar to its table,
// not to an app. A key is the table and caption, made unique over the whole spec (engine/support/unique-keys.js: `#2`, `#3`, … on a
// repeat, never a key another control already carries), so a line names the button the maker declared.
const INSPECT_SURFACE = { MainTab: 'form', HomeTab: 'homeGrid', ContextualTab: 'subGrid' };
const INSPECT_KIND = { Button: 'button', FlyoutAnchor: 'flyout', SplitButton: 'split' };

function componentTargetsFor(spec) {
  const all = [];
  for (const c of (spec && spec.commands) || []) {
    if (!c || !c.entity || !c.label) continue;
    const entity = String(c.entity).toLowerCase();
    const surface = INSPECT_SURFACE[c.location || 'MainTab'];
    const type = c.type || 'Button';
    all.push({ entity, control: { key: `${entity}:${c.label}`, surface, label: c.label, kind: INSPECT_KIND[type] || 'button' } });
    if ((type === 'FlyoutAnchor' || type === 'SplitButton') && Array.isArray(c.children)) {
      for (const ch of c.children) {
        if (ch && ch.label) all.push({ entity, control: { key: `${entity}:${c.label} > ${ch.label}`, surface, label: ch.label, menuPath: [c.label], kind: INSPECT_KIND[ch.type || 'Button'] || 'button' } });
      }
    }
  }
  // Keys are allocated once every control is known, so a repeat cannot take a key a later control declares itself.
  const keyed = uniqueKeys(all.map((a) => a.control));
  const byEntity = new Map();
  all.forEach((a, i) => {
    if (!byEntity.has(a.entity)) byEntity.set(a.entity, []);
    byEntity.get(a.entity).push(keyed[i]);
  });
  return [...byEntity].map(([entity, controls]) => ({ entity, controls }));
}

// Runs the inspection with the run's SDK (GETs of the tables' `appaction` rows only) and answers what verify prints: `ok`,
// the counts and one line per control that did not pass. It never throws: an inspection that cannot run is a failed
// requested check, reported by its code and HTTP status (findingOf — never the service's words). The helper is loaded only
// here, so a verify without the flag reads nothing it did not read before.
async function inspectComponents(sdk, spec) {
  const commands = componentTargetsFor(spec);
  if (!commands.length) return { ok: true, summary: { pass: 0, fail: 0, unverified: 0 }, problems: [], note: 'the spec declares no command controls, so there was nothing to inspect' };
  const { verifyFeatures, describeFeatureCheck } = require('../engine/verify/feature-verify.js');
  try {
    const fv = await verifyFeatures(sdk, { commands, dashboards: [] });
    return { ok: fv.ok, summary: fv.summary, problems: fv.checks.filter((c) => c.status !== 'pass').map(describeFeatureCheck) };
  } catch (err) {
    const { findingOf } = require('../engine/support/readonly-operations.js');
    const f = findingOf(err, 'INSPECTION_FAILED');
    return { ok: false, summary: null, problems: [`UNVERIFIED component inspection could not run: ${f.code}${f.statusCode !== undefined ? ` (HTTP ${f.statusCode})` : ''}: ${f.message}`] };
  }
}

// An agent reads the result off a console, and Windows PowerShell 5.1 decodes a child's stdout with the OEM code page: the UTF-8 bytes of an em dash in a warning reach it as three other
// characters, and a Spanish label or a Japanese form name in a message as others still. `ascii` writes every character above U+007E as a `\uXXXX` escape instead — the same JSON to any
// parser, and nothing a code page can garble (asciiJson in lib/dataverse-auth.js). It is for the result only: stderr is for people and is written as it is.
const RESULT_AS_ASCII = { ascii: true };

// Validate the spec up front (consistent with teardown) so malformed input yields a structured
// error instead of a later throw when dereferencing spec.entities / schemaName.
// 'warn' is verify-only. A spec built before the collision gate must still be verifiable; the
// endpoint check below names the holder. Every other entry point keeps the error.
// `columnValues: 'warn'` is the same arrangement for the two column rules (an AutoNumber column needs a format; `required` is true, false or
// "recommended"). They keep a BUILD from misreading a column's declaration, and verification creates and updates nothing — it only reads whether
// each column exists — so the spec of an app an earlier release built from a value they refuse (an AutoNumber column made as plain text, a
// `required: "true"` made not required) must still reach its deployment. The warning names the column and the fix for the next build. Not the
// structural profile: that would also skip the checks of pages and forms that verification relies on.
// `fieldOptionKeys: 'warn'` is the same arrangement for a key a form's `fieldOptions` entry does not take: the build refuses one, because it
// would drop it and never apply the option, but a release before that check accepted it and built the form without the option — and
// verification only reads that deployment. Every other finding about the entry stays an error.
// `primaryAttributeKeys: 'warn'` is the same again for a key a table's `primaryAttribute` does not take: an earlier release accepted and
// ignored it, and the table was built without it.
// `viewKeys: 'warn'` is the same for a key a `views[]` entry or one of its filters does not take: the build refuses one, because it would
// drop it and build the view without that part, but an earlier release accepted it — and verification only reads that deployment.
// `declaredKeyCollisions: 'warn'` is the same for two declared views (or two declared charts) on one table with one name: a build refuses them,
// because one --authorize adopt:/overwrite: approval would name both, but verification takes no approval and only reads what was deployed.
function validateForVerify(spec) {
  return validateAppSpec(spec, { profile: 'deploy', relationshipCollisions: 'warn', columnValues: 'warn', fieldOptionKeys: 'warn', primaryAttributeKeys: 'warn', viewKeys: 'warn', declaredKeyCollisions: 'warn' });
}

// The workspace refusals verifyDeployment throws, which main() reports itself (emitResult) and does not leave to main().catch — as when the check
// was inline in main(). Identity only: a WeakSet holds nothing alive and carries nothing from one run to the next.
const workspaceRefusals = new WeakSet();

// The verification itself, for a spec validateForVerify accepted: the workspace check, the reads and the comparison, and the disposal of what
// the run opened. It prints nothing but its warnings (through `warn`) and returns what main() prints: `report` is verifySpec's, `components`
// the --inspect-components answer (undefined without it). It is the environment port of the engine's `app.verify`
// (host/engine-node-host.js); a refused workspace link is thrown, which main() reports exactly as it did when it was inline. `getToken` is the one-process
// dispatcher's: the engine's token for this run, in place of this process's own memo; the CLI gives none.
async function verifyDeployment({ env, spec, specPath, workspaceDir, languageCode, inspectComponents: inspect }, { warn, getToken }) {
  // Only the build's baseline is READ from here, so nothing is created: a folder that does not exist (or cannot be
  // inspected) is simply one with no baseline. A LINK at the folder is still refused, as everywhere else the plugin
  // takes a workspace — the baseline would be read from wherever the link points.
  try {
    assertSafeOutputDir(workspaceDir, { fs });
  } catch (err) {
    if (!(err && err.reason === 'uninspectable')) {
      const refusal = err instanceof Error ? err : new Error(String(err));
      workspaceRefusals.add(refusal);
      throw refusal;
    }
  }
  // The one request this run sends once whatever answers it is the translation export (isTranslationExport): a long action, which a re-send would run a second time.
  const httpClient = ambientPorts.standaloneClient({ createAzHttpClient, nodeTransport }, env, { sendOnce: isTranslationExport, getToken });
  // The SDK works in a throwaway workspace (see throwawaySdk), never the app folder's `.maker-workspace`: verify
  // must run against any environment the app is deployed to, whichever one that folder was built against.
  const session = await throwawaySdk(env, httpClient, 'verify-');
  let r;
  let components;
  let genpage;
  try {
    // The page backend works in a throwaway workspace of its own, made when the first page is read (an app with no pages makes none) — not
    // in this run's. A page read the pass gave up on can still be running when the pass ends, and only a workspace the backend made itself is
    // one it can close: through lib/genpage-sdk.js dispose() that read can neither write into the folder once it is removed nor put it back.
    // The run's HTTP client is shared, so the Azure CLI token is too.
    genpage = makeGenpageSdk(env, { httpClient });
    // The spec's baseline for this environment and app, when the workspace has one: an icon the build
    // kept because it was changed in the designer since then is not a failure (AB#6726727). It is keyed by
    // environment, so a folder built against another one yields none.
    const baselineSpec = readBaseline(workspaceDir, { environment: dataverseOrigin(env), appUniqueName: appUniqueName(spec) }) || undefined;
    // The managed bindings recorded in the same workspace for this environment, app and solution (lib/managed-bindings.js), read only:
    // a bound view or chart is held to its bound id by a fresh read, a bound declared form to its declaration and last proof (with the
    // group's consumer state, readVerifyManifest), a bound declared dashboard, business rule or business process flow likewise, and a pending or unusable group is listed as unverified.
    const managedManifest = spec.solution && spec.solution.uniqueName
      ? readVerifyManifest({ workspaceDir, environment: dataverseOrigin(env), appUniqueName: appUniqueName(spec), solutionUniqueName: spec.solution.uniqueName })
      : undefined;
    // `appDir`: a web resource's `contentPath` is read relative to the spec's folder, as the build reads it, to compare its content.
    r = await verifySpec(spec, readerFor(session.sdk, appUniqueName(spec), { genpage, workspaceDir, commandStateClient: httpClient, isolatedReader: isolatedReaderFor(env, { httpClient }) }), { baselineSpec, languageCode, appDir: path.dirname(specPath), managedManifest });
    // Only when asked, and before the SDK's workspace is disposed below.
    if (inspect === true) components = await inspectComponents(session.sdk, spec);
  } finally {
    // Before the result is printed: emitResult ends the process, so a cleanup placed after it never ran.
    // The backend first, and awaited: a page read the pass gave up on can still be running, and its workspace is closed and removed once the storage
    // calls it had under way have settled — so nothing it does later can put the page's source back in the temp directory. dispose() joins the cleanup
    // endPageReads started and gave up waiting for, so this answers only once every workspace is gone — or, at the bound, says which is not (a backend that
    // cannot answer must not hold the process for ever, and must not be reported as done while a page's source is on disk).
    try {
      if (genpage && typeof genpage.dispose === 'function') {
        const leftOnDisk = leftOnDiskWarning(await genpage.dispose({ waitMs: PAGE_READS_END_WAIT_MS }));
        if (leftOnDisk) warn(leftOnDisk);
      }
    } catch { /* best-effort */ }
    session.dispose();
  }
  return { report: r, components };
}

async function main() {
  const argv = process.argv.slice(2);
  const { positional, flags } = parseArgs(argv);
  const USAGE = 'Usage: node verify-model-app.js --env <url> --spec @<app-folder>/app-spec.json [--language-code|--languageCode <lcid>] [--workspace <dir>] [--inspect-components]';
  // Reject an unknown or value-less flag before any network work: an unrecognised flag is dropped
  // by parseArgs AND swallows the token after it, so `--workspce x` would silently verify against
  // the default workspace and report drift the caller cannot explain.
  const flagError = validateFlags(argv, {
    known: ['env', 'spec', 'workspace', 'language-code', 'languageCode', 'inspect-components'],
    needValue: ['env', 'spec', 'workspace', 'language-code', 'languageCode'],
  });
  if (flagError) {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`✗ ${flagError}\n${USAGE}\n`);
    process.exit(1);
  }
  // Each is now either absent or a non-empty string, so a boolean can no longer reach
  // createAzHttpClient / path.resolve / fs.mkdirSync.
  const env = flags.env;
  const specArg = flags.spec || positional[0];
  const workspaceArg = flags.workspace;
  if (!env || !specArg) {
    process.stderr.write(USAGE + '\n');
    process.exit(1);
  }
  // The language the build was run with, read exactly as the build reads it. A value that is no LCID, or a pair that disagrees, is refused here,
  // before anything is opened: verifying in a language the caller did not mean would report a correct form as wrong.
  let languageCode;
  try {
    languageCode = readLanguageCodeFlag(flags);
  } catch (err) {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`✗ ${err.message}\n${USAGE}\n`);
    process.exit(1);
  }
  const specPath = path.resolve(specArg.startsWith('@') ? specArg.slice(1) : specArg);
  const rawSpec = readJsonArg('@' + specPath);
  const workspaceDir = workspaceArg || path.join(path.dirname(specPath), '.maker-workspace');
  // A verification is the engine's `app.verify`: it migrates the spec, validates it the way verification does (validateForVerify) and then
  // reads the environment (verifyDeployment). A warning is printed for a person as it is found and kept for the result JSON in one step, so the
  // two cannot differ: a caller that reads only the JSON must not lose what stderr says. The spec's are found before it is judged, so a spec
  // that is refused reports the warnings it also has.
  const validateThenBlock = (spec) => {
    const v = validateForVerify(spec);
    // A refused spec ends the run right after its warnings, so they are made blocking first (lib/output-redaction.js).
    if (!v.ok) makeWritesBlocking(process.stdout, process.stderr);
    return v;
  };
  const input = {
    spec: rawSpec, env, specPath, workspaceDir,
    ...(languageCode !== undefined ? { languageCode } : {}),
    ...(flags['inspect-components'] === true ? { inspectComponents: true } : {}),
  };
  const envelope = await createNodeEngine({ env: process.env, legacy: { migrateAppSpec, validateForVerify: validateThenBlock }, environment: { verifyDeployment } })
    .run({ op: 'app.verify', input }, { onWarning: (message) => process.stderr.write(`WARNING: ${message}\n`) });
  const warnings = envelope.warnings;
  if (!envelope.ok && envelope.error.code === 'SPEC_INVALID') {
    emitResult(false, { ok: false, errors: envelope.error.details.errors, ...(warnings.length ? { warnings } : {}) }, RESULT_AS_ASCII);
    return;
  }
  if (!envelope.ok) {
    if (workspaceRefusals.has(envelope.error.cause)) { emitResult(false, envelope.error.cause); return; }
    // An implementation's own error is thrown again, to reach main().catch as it did before; a refusal by the engine as an Error naming its code.
    rethrow(envelope);
  }
  const { report: r, components } = envelope.result;
  // Show `detail` on a failing check. Without it a READ that failed (throttling, auth expiry, a 5xx)
  // is indistinguishable from an artifact that is genuinely absent — verifySpec records the cause
  // but the operator saw only "✗ view: Active Orders" and would chase a phantom deployment drift.
  // The run's last writes: these lines, then the result and the exit, with no turn of the event loop between them — made blocking (lib/output-redaction.js).
  makeWritesBlocking(process.stdout, process.stderr);
  // A passing check's `note` qualifies what it proves (a same-named declared view present only as a distinct row: #845); every
  // other passing line prints as it always did.
  for (const c of r.checks) process.stderr.write(`  ${c.present ? '✓' : '✗'} ${c.kind}: ${c.name}${!c.present && c.detail ? ` — ${c.detail}` : ''}${c.present && c.note ? ` — ${c.note}` : ''}\n`);
  // `--inspect-components` adds its own requested checks: one that did not pass fails the run like a missing artifact. Without the flag
  // `components` is undefined and every line and field below is what it was.
  const ok = r.ok && (!components || components.ok);
  if (components) {
    process.stderr.write(`\n${components.ok ? '✓' : '✗'} component inspection (--inspect-components)${components.summary ? `: ${components.summary.pass} passed, ${components.summary.fail} failed, ${components.summary.unverified} unverified` : ''}${components.note ? ` — ${components.note}` : ''}\n`);
    for (const p of components.problems) process.stderr.write(`  ✗ ${p}\n`);
  }
  const componentFailure = components && !components.ok ? `, ${components.problems.length} component check${components.problems.length === 1 ? '' : 's'} not passed` : '';
  process.stderr.write(`\n${ok ? '✓ verify PASS' : `✗ verify FAIL — ${r.missing.length} missing${componentFailure}`} (${r.checks.length - r.missing.length}/${r.checks.length} present)\n`);
  // What verify could not DECIDE is neither a pass nor a failure: listed beside the verdict, with its reason, so a green run never reads as
  // "everything the spec declares is deployed" while a label was not compared. It changes neither `ok` nor the exit status.
  const unverified = r.unverified || [];
  if (unverified.length) {
    process.stderr.write(`⊘ ${unverified.length} check${unverified.length === 1 ? '' : 's'} could not be verified — ${unverified.length === 1 ? 'it is' : 'they are'} neither passed nor failed:\n`);
    for (const u of unverified) process.stderr.write(`  ⊘ ${u}\n`);
  }
  // Include `errors` (alias of missing) so emitResult's failure note reports an accurate count.
  const missing = r.missing.map((m) => `${m.kind}:${m.name}${m.detail ? ` (${m.detail})` : ''}`);
  // `warnings` repeats the `WARNING:` lines printed above for a caller that reads only this JSON. Like `unverified` it is left out when there is none, and it changes
  // neither `ok` nor the exit status.
  // `components` (only with --inspect-components) carries the inspection's counts and lines, and its lines join `errors` so the failure note counts them.
  const componentProblems = components ? components.problems : [];
  emitResult(ok, { ok, present: r.checks.length - r.missing.length, total: r.checks.length, missing, errors: components ? [...missing, ...componentProblems] : missing, ...(unverified.length ? { unverified } : {}), ...(components ? { components: { ok: components.ok, summary: components.summary, problems: componentProblems, ...(components.note ? { note: components.note } : {}) } } : {}), ...(warnings.length ? { warnings } : {}) }, RESULT_AS_ASCII);
}

if (require.main === module) {
  main().catch((err) => emitResult(false, err));
}

module.exports = { sitemapXmlFor, readerFor, validateForVerify, verifyDeployment, appIdFor, appRoleIdsFor, isolatedReaderFor, componentTargetsFor, inspectComponents };
