'use strict';
// readModelApp: the app download without its host. It makes every remote read through the SDK it is handed (the app, its sitemap,
// pages, tables, solution, icons, dashboards, relationships, membership and, when asked, its theme) and all the assembly, and
// answers the spec, the pages and the warnings in the order they arose. It writes no file, prints nothing and reads no process
// state: the host (scripts/download-model-app.js, the command line's download) hands it the earlier spec's readers, the page
// parser, the page sink and the URL services, and does the host's work itself (the output folder, the page staging, the files).
const { requestClientOf } = require('../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { hydrateSpec, readParseUrl } = require('../features/app/hydrate-spec.js');
const { createPageViews } = require('../features/pages/typescript-views.js');
const { fetchSitemap, sitemapGenPages, appNavigationMatchesSitemap, prepareReads: prepareSitemapReads } = require('../features/app/sitemap-pages.js');
const { sitemapEntityTables } = require('../contract/app-spec.js');
const { readAppComponentInventory, downloadAppMainForms, setAppMembershipFloor, setAppThemeFloor, prepareReads: prepareComponentReads } = require('../managed/app-components.js');
const { DEFAULT_MAX_SIZE_KB } = require('../contract/column-types.js');
const { setSchemaFeaturesFloor } = require('../features/tables/schema-feature-contract.js');
const { compareText } = require('../contract/compare-text.js');
const { classifyThemeLogo, downloadPublisherPrefix, droppedSubareaCount, iconWebResources, recoverAppSolution, prepareReads: prepareAssetReads } = require('./app-assets.js');
const { collectGlobalChoices, downloadCapabilities, finalizeGlobalChoices, partialReadWarnings, untypedColumnNames, untypedColumnWarnings } = require('./table-columns.js');
const { collectSitemap, fieldSecurityProfileOmissions, fieldSecurityProfilesNote, readAppShellSettings, readDescriptionInventory, prepareReads: prepareInventoryReads } = require('./app-inventory.js');
const { compareNotes, validatedDownloadConcurrency, prepareReads: prepareBasicReads } = require('./download-basics.js');
const { entityFromMetadata, readEntityWithDescriptions, prepareReads: prepareTableReads } = require('./tables.js');
const { memoryPageSink } = require('./page-tree.js');
const { notRoundTrippedReport, notRoundTrippedWarning } = require('./omissions-report.js');
const { preserveAuthoredLanguageCodeFrom, priorSpecName, priorSpecReaders } = require('./prior-spec.js');
const { reportWithheld } = require('./prior-snapshot.js');
const { isThenable } = require('../support/thenable.js');
const { readAppPages, prepareReads: preparePageReads } = require('./app-pages.js');
const { readDashboards, prepareReads: prepareDashboardReads } = require('./dashboards.js');
const { readRelationships, relationshipsSkippedWarning } = require('./relationships.js'); const { lazyFunctions, lazyExport, PREPARE } = require('../support/lazy-functions.js'); const { familiesOf, [PREPARE]: loadFamilies } = lazyFunctions(() => require('../support/sdk-families.js'));
// The download without its host: every remote read (the app, its sitemap, pages, tables, solution, icons, dashboards, relationships,
// membership) and all the assembly, answering the download's result plus `warnings`, each WARNING or NOTE line in the order it arose.
// It writes no file, prints nothing and reads no process state; what it needs of the host it is handed, and calls when it needs it:
//   prior     the readers of the earlier app-spec.json in <out> (specFileReaders over the file, priorSpecReaders over a text a caller holds):
//             `pageKeys` once, after the app, its sitemap, theme, page manifest and page list are read and checked and before any page is read;
//             `exists`, then `text`, only for a spec with app membership or a theme (its languageCode and minimumPluginVersion, read late); `path`, when given,
//             is how a warning or refusal names that spec (else <out>/app-spec.json). None: no earlier spec.
//             Each reader, and each of the sink's calls below, may answer at once or later (a promise): only a thenable answer is awaited (support/thenable.js).
//             `withheld`, when given (prior-snapshot.js, over a host's capture), answers the fact of a spec the host would not read through;
//             it is reported once, at the first of those points, as a warning that is a frozen object rather than a line.
//   parser    a function that answers the TypeScript compiler, called only for a page whose navigation the lexer had to guess at, as the page is
//             reverse-resolved (typescript-views.js, by readers made per read). The command-line host hands in loadPageParser, which honours its lexer-alone
//             switch, and nodeReadServices() as `services` (both host/download-read.js). None: such a page is a PAGE_PARSER_REQUIRED refusal that names it.
//   pageSink  where the page tree goes ({ prepare, receive, source, replaceSource, settle }): the host's, which writes it, or, the default,
//             memoryPageSink's, which holds it - and then the result carries the settled files as `pageFiles` ([{ pageId, files }]).
//             stagingPageSink (page-tree.js) stages it in a host's staging session instead, which the host commits.
//   warn      handed each warning as it arises; `progress` each diagnostic line that is not one.
//   services  required: { parseUrl }, the App Spec contract's URL parser, which judges a URL subarea's link and a binding's dataset.
// `outDir` only names <out> in warnings and refusals. `themeReads` ({ guarded, open }; the command line's is its read session's, engine/operations/app-read.js) is the port a captured theme is read through: none refuses it as unreadable.
//   ensureParser  optional: an async function a host whose parser loads lazily hands in beside `parser`. A page the parser was needed
//             for and not yet there (PAGE_PARSER_UNAVAILABLE) calls it once: answered true, the page is reverse-resolved again (the loader is
//             asked anew - an unavailable parser is never cached); answered false, it is the PAGE_PARSER_REQUIRED refusal.
async function readModelApp(sdk, options = {}, { prior, parser, ensureParser, warn = () => {}, progress = () => {}, pageSink, services, themeReads, bindIdentity } = {}) {
  const parseUrl = readParseUrl(services, 'readModelApp');
  const warnings = [];
  const say = (text) => { warnings.push(text); warn(text); };
  const sink = pageSink || memoryPageSink(parseUrl);
  const result = await assembleModelApp(sdk, options, { say, progress, pageSink: sink, prior: prior || priorSpecReaders(null), pageViews: createPageViews({ defaultLoader: parser || noPageParser }), ensureParser, parseUrl, themeReads, bindIdentity });
  return pageSink || !result.ok ? { ...result, warnings } : { ...result, pageFiles: sink.pages, warnings };
}

// readModelApp handed no parser: a page that needs one is refused (typescript-views.js throws this on, uncached).
const noPageParser = () => { throw Object.assign(new Error('no page parser was handed in'), { code: 'PAGE_PARSER_UNAVAILABLE' }); };

async function assembleModelApp(sdk, { genpage, outDir = '.', appId, appUnique, allowLossy = false, resetPageKeys = false, concurrency, languageCode, includeCapabilities = false, captureTheme = includeCapabilities, deferReport = false }, { say, progress, pageSink, prior, pageViews, ensureParser, parseUrl, themeReads, bindIdentity }) {
  concurrency = validatedDownloadConcurrency(concurrency);
  // The sitemap is the download's membership oracle. An unresolved or shared identity is a logical
  // refusal, not a partial app: return it before reading pages or writing output. Saved-only apps are
  // readable when the SDK can prove their current layer and sitemap; publishing is not a blanket fix.
  let app;
  try {
    app = await familiesOf(sdk).session.fetchArtifact('app', appId);
  } catch (e) {
    const code = e && e.code;
    if (code === 'APP_SITEMAP_UNRESOLVED' || code === 'APP_SITEMAP_SHARED' || code === 'APP_UPDATE_NO_ETAG') {
      return { ok: false, error: `cannot read app ${appId}: ${(e && e.message) || code}` };
    }
    throw e;
  }
  // SDK artifacts use uniqueName, older readers uniquename. A GUID lookup on the published projection can return no row for a draft, so
  // resolve the immutable identity here BEFORE manifest/publisher lookup; never the mutable display name. A host that bound the app hands
  // bindIdentity, which throws unless this is the name it bound (app-read.js), so manifest, spec and baseline name one app.
  const resolvedUnique = [app && app.uniqueName, app && app.uniquename, appUnique]
    .find((value) => typeof value === 'string' && value.trim());
  if (!resolvedUnique) {
    return { ok: false, error: `the app's immutable unique name could not be resolved (${appId}) \u2014 refusing to emit a rebuildable spec without its identity` };
  }
  appUnique = resolvedUnique.trim();
  if (bindIdentity) bindIdentity(appUnique);
  const componentInventory = await readAppComponentInventory(sdk, appId);

  // MEMBERSHIP: the authoritative set of pages owned by this app, from its SITEMAP XML (fail-closed,
  // discriminated). A page list scoped to the app is sitemap-scoped anyway but carries
  // SITEMAP TITLES (not page names), misses headless nav-target pages, and cannot be trusted as the
  // "real names" source. The raw sitemap XML is the single authoritative membership record.
  const smResult = await fetchSitemap(sdk, appUnique, { currentLayer: componentInventory.layer });
  if (!smResult.ok) {
    return { ok: false, error: `could not read the app sitemap during download (${smResult.reason}) \u2014 refusing to write a spec without the authoritative page set` };
  }
  // The SDK takes the first unpublished-aware row ($top=1), not the componentstate=1 row.
  // No tested XML -> appShell converter preserves its bags/icons/titles, so refuse a mixed
  // snapshot instead of turning a missed draft subarea into a hidden table or lost restriction.
  if (!appNavigationMatchesSitemap(app, smResult.xml)) {
    return { ok: false, error: "the app's sitemap has an unpublished change the SDK could not read consistently \u2014 publish the app, then download again" };
  }
  // app.theme (Preview), read with the other capabilities (--include-capabilities; `captureTheme` defaults to it). Read here,
  // before the pages or anything else is written, so a strict download that cannot state the theme exactly - the "no theme"
  // sentinel, attributes outside the schema, an unreadable row, a missing or non-image logo - refuses with nothing written
  // (engine/features/app/app-theme.js appThemeDownloadOutcome). --allow-lossy-download leaves the field out instead, and says so.
  let appTheme = null;
  if (captureTheme) {
    const { downloadAppTheme, appThemeDownloadOutcome, createAppThemeRun } = require('../features/app/app-theme.js');
    appTheme = appThemeDownloadOutcome(await downloadAppTheme({ sdk, appId, themeRun: themeReads && createAppThemeRun(themeReads) }), { allowLossy });
    if (appTheme.error) return { ok: false, code: appTheme.code, error: appTheme.error };
    if (appTheme.warning) say(`WARNING: ${appTheme.warning}\n`);
  }
  let themeLogo = appTheme && appTheme.write && appTheme.logo ? appTheme.logo.webResourceName : null;
  // The theme's header logo is preflighted here as well, before anything is written: whether it can be exported decides
  // whether a strict download refuses (APP_THEME_LOGO_UNEXPORTABLE), and that refusal must leave the output folder as it
  // was. It is exported as an icon referenced by path is - re-declared `external: true` (a build creates it when missing,
  // and teardown never deletes it) only when it is this publisher's own unmanaged image with content - so it needs the
  // publisher prefix: the app's solution is read here, once, and both answers are reused below (no second read). Only a
  // captured theme that names a logo does this; every other download keeps its order of reads.
  let themePreflight = null;
  if (themeLogo) {
    const recovered = await recoverAppSolution(sdk, appId);
    const { trustedPrefix } = downloadPublisherPrefix(recovered, appUnique);
    let logoRead;
    const logoExport = await iconWebResources(sdk, [], [themeLogo], trustedPrefix || 'new', !!trustedPrefix, [], [], (name, row, failed) => { logoRead = { row, failed }; });
    themePreflight = { recovered, logoExport };
    const logoClass = classifyThemeLogo(themeLogo, trustedPrefix, logoExport, logoRead);
    if (logoClass.kind === 'unexportable') {
      // A rebuild into a fresh environment would refuse the theme for its missing logo, so the theme is not portable as written.
      const why = `app.theme: its header logo '${themeLogo}' could not be exported (${logoClass.why})`;
      if (!allowLossy) return { ok: false, code: 'APP_THEME_LOGO_UNEXPORTABLE', error: `${why} \u2014 refusing to write a spec whose theme names an image it does not carry. Pass --allow-lossy-download to write the spec without app.theme.` };
      say(`WARNING: app.theme was LEFT OUT (APP_THEME_LOGO_UNEXPORTABLE): ${why.replace(/^app\.theme: /, '')}. A build from this spec leaves the app's theme as it is.\n`);
      appTheme = { write: false };
      themeLogo = null;
    } else if (logoClass.kind === 'reference') {
      // Another publisher's, or managed: left as a bare reference, as such a navigation icon is (re-declaring it would make a
      // build create a resource under a prefix it does not own). The image must exist where the spec is built.
      say(`NOTE: app.theme's header logo '${themeLogo}' is ${logoClass.what}, so it is referenced, not exported \u2014 it must exist in the environment you build into.\n`);
    }
  }
  const { entities: entityLogicals, icons, customRefs, navRefs } = collectSitemap(app);
  // [{ pageId, title? }] - deduped by id; membership-only (title is the XML-decoded subarea label,
  // NOT the page's real name - the real name comes from the env-wide list below).
  const smPages = sitemapGenPages(smResult.xml);
  let pages = [];
  // Ids a download left in navigation calls instead of turning them back into PAGEREF_ tokens: see the reverse resolution below.
  const navIdsLeft = [];
  let manifest = null;
  // What the pages' connector and Custom API bindings come to (pageBindingsReport): in the spec, and what a rebuild into another environment still cannot bring. Null when no page holds any.
  let pageBindings = null;

  if (smPages.length) {
    const read = await readAppPages(sdk, { genpage, outDir, appUnique, smPages, allowLossy, resetPageKeys, concurrency }, { say, pageSink, prior, pageViews, ensureParser });
    if (read.refusal) return read.refusal;
    ({ pages, manifest, pageBindings } = read);
    navIdsLeft.push(...read.navIdsLeft);
  }

  // A hidden STOCK type-1 member must not adopt another solution's schema, even when one of its
  // views/charts/forms is also referenced. Asset ownership is not table ownership (AB#6603388).
  // Custom hidden tables and tables discovered ONLY via asset components still hydrate their schema.
  const sitemapSet = new Set(entityLogicals);
  const appTables = [...componentInventory.tables.keys()].filter((logical) => !sitemapSet.has(logical)).sort();
  const assetTables = new Set(componentInventory.assetTables);
  const schemaComponents = componentInventory.logicalNames.filter((logical) => {
    const table = componentInventory.tables.get(logical);
    if (table && !sitemapSet.has(logical)) return table.isCustomEntity === true;
    return assetTables.has(logical) || (table && table.isCustomEntity === true);
  });
  // The navigation's tables keep the navigation's order, which is the app's own. The ones the app holds beyond it arrive in the
  // order of its component rows, which Dataverse does not fix, so they follow by name.
  const allLogicals = [...new Set([...entityLogicals, ...schemaComponents.sort(compareText)])];
  for (const logical of appTables) {
    if (typeof componentInventory.tables.get(logical).isCustomEntity !== 'boolean') {
      componentInventory.notes.push({ kind: 'tables', table: logical,
        reason: `the custom/stock status of '${logical}' could not be read; app.tables preserves its membership without adopting its schema` });
    }
  }
  const entities = [];
  const noPrimaryName = [];   // sitemap tables - a hard failure (the user asked for these)
  const droppedComponents = []; // component-only tables - dropped with a warning (best-effort input)
  const metadataErrors = new Map(); // logical -> error message (the read itself failed)
  // Tables whose LABEL reads failed. Distinct from `metadataErrors`: the table itself was recovered
  // and the spec is usable, but only the SDK's flattened single-language labels survived, so
  // a multi-language table silently downloads as English-only. Reported rather than swallowed -
  // by READ, because the table's own read and the columns' read carry different things, and each
  // warning must say only what the read that failed carries.
  const tableLabelReadFailures = new Map(); // logical -> reason
  const attributeReadFailures = new Map(); // logical -> reason
  // Tables whose OPTION-SET read failed (#564). Kept apart from the label reads for the same
  // reason that those are kept apart from `metadataErrors`: the table is recovered and the spec is
  // usable, but every Choice/MultiChoice column on it comes back untyped, so a cross-environment
  // rebuild would create them as Text. Naming the reason is what makes that actionable.
  const optionSetReadFailures = new Map(); // logical -> reason
  // Tables whose File or Image read failed, by type (type -> logical -> reason): kept and typed, but without what that read carries.
  const mediaReadFailures = { File: new Map(), Image: new Map() }, partialReads = new Map(); // and lists read in PART: listing -> logical -> reason
  // File and Image columns an answered read came back without detail for (entityFromMetadata's `incomplete`), of the tables kept.
  const incompleteMediaColumns = [];
  // Columns left out because the App Spec has no type for them (entityFromMetadata's `unexpressible`), of the tables the spec keeps.
  const unexpressibleColumns = [];
  // Choice option labels written without the one language they hold (entityFromMetadata's `languageLost`), of the tables the spec keeps.
  const optionLanguageLosses = [];
  // Choice columns left untyped because one text names two of their options (entityFromMetadata's `labelClashes`), of the tables the
  // spec keeps: `<table>.<column>` -> the clash, which untypedColumnWarnings names in place of an unreadable option set.
  const labelClashColumns = new Map();
  // Shared option sets bound by a downloaded column, keyed by lower-cased name so a set used by
  // several tables is declared once.
  const globalChoiceDecls = new Map();
  const tableVectorIcons = new Map();
  const schemaReadFailures = new Map();
  // --include-capabilities: the tables whose date behaviours or flags could not be read, with the reason.
  const capabilityReadFailures = new Map();
  for (const logical of allLogicals) {
    let e;
    const leftOut = [];
    const shortOf = [];
    const schemaOmissions = [];
    const lostLabels = [];
    const clashedColumns = [];
    // A metadata READ failure is not the same as metadata that reports no primary name, and it must
    // not be swallowed: a 429/503 on a sitemap table used to drop it silently, leaving its subarea
    // behind so validation later complained about a "sitemap subArea references unknown entity" -
    // the confusing downstream error the explicit branch below exists to avoid. Bucket it by origin
    // exactly like the no-primary-name case, so the user is told the table AND the reason.
    try {
      const meta = await readEntityWithDescriptions(sdk, logical, { concurrency });
      if (meta && meta.tableLabelReadFailed) tableLabelReadFailures.set(logical, meta.tableLabelReadFailed);
      if (meta && meta.attributeReadFailed) attributeReadFailures.set(logical, meta.attributeReadFailed);
      if (meta && meta.optionSetReadFailed) optionSetReadFailures.set(logical, meta.optionSetReadFailed);
      for (const [type, reason] of Object.entries((meta && meta.mediaReadFailures) || {})) if (mediaReadFailures[type]) mediaReadFailures[type].set(logical, reason);
      for (const [listing, reason] of Object.entries((meta && meta.partialReads) || {})) partialReads.set(listing, (partialReads.get(listing) || new Map()).set(logical, reason));
      collectGlobalChoices(meta, globalChoiceDecls);
      e = entityFromMetadata(meta, logical, { unexpressible: leftOut, incomplete: shortOf, schemaOmissions, languageCode, languageLost: lostLabels, labelClashes: clashedColumns });
      if (meta && typeof meta.IconVectorName === 'string' && meta.IconVectorName.trim()) tableVectorIcons.set(logical, meta.IconVectorName);
      const missingSchema = [...((meta && meta.schemaReadFailures) || []), ...schemaOmissions];
      if (missingSchema.length) schemaReadFailures.set(logical, missingSchema.join('; '));
    } catch (err) {
      metadataErrors.set(logical, (err && err.message) || String(err));
      (sitemapSet.has(logical) ? noPrimaryName : droppedComponents).push(logical);
      continue;
    }
    // `primaryAttribute` is REQUIRED by App Spec validation, so an entity without one cannot be
    // emitted - the spec would fail to validate and the user could not rebuild at all. Guessing the
    // name is what caused ADO 6603392, so the only honest options are fail or drop.
    //
    // Which one depends on WHERE the table came from. A sitemap table is one the user explicitly
    // navigated to: failing loudly names it and is actionable. A component-only table is a hidden
    // dependency this download newly discovered on a best-effort basis - aborting the whole download
    // over one (which previously downloaded fine, because it was never included) would be a
    // regression with no override flag, so drop it and say so. NOTE the SDK returns '' (not
    // undefined) for a missing PrimaryNameAttribute, which `entityFromMetadata` maps to null.
    if (!e.primaryAttribute) {
      (sitemapSet.has(logical) ? noPrimaryName : droppedComponents).push(logical);
      continue;
    }
    entities.push(e);
    if (includeCapabilities) {
      const failed = await downloadCapabilities(sdk, logical, e);
      if (failed.length) capabilityReadFailures.set(logical, failed.join('; '));
    }
    for (const c of leftOut) unexpressibleColumns.push(`${e.schemaName}.${c.column} (${c.typeName})`);
    for (const c of shortOf) incompleteMediaColumns.push({ name: `${e.schemaName}.${c.column}`, missing: c.missing });
    for (const l of lostLabels) optionLanguageLosses.push(`${e.schemaName}.${l.column} options[${l.option}] '${l.label}' (${l.languageCode})`);
    for (const c of clashedColumns) {
      labelClashColumns.set(`${e.schemaName}.${c.column}`, c.clashes.map((x) => `'${x.alias}' names options[${x.first}] and options[${x.second}]`).join(', '));
    }
  }
  const withReason = (list) => list.map((l) => (metadataErrors.has(l) ? `${l} (metadata read failed: ${metadataErrors.get(l)})` : l)).join(', ');
  if (noPrimaryName.length) {
    // Overridable, like the dropped-subarea path: without an escape hatch a download that used to
    // succeed produces nothing at all, which is an availability regression on a READ-ONLY command.
    if (!allowLossy) {
      return { ok: false, error: `could not read the primary-name column for table(s): ${withReason(noPrimaryName)} \u2014 refusing to write a spec with a guessed or missing primary attribute (re-run with --allow-lossy-download to drop them instead)` };
    }
    say(`WARNING: ${noPrimaryName.length} sitemap table(s) were DROPPED because their primary-name column could not be read (${withReason(noPrimaryName)}) \u2014 --allow-lossy-download was set. Their navigation entries are dropped too; the spec will not rebuild them.\n`);
    for (const l of noPrimaryName) sitemapSet.delete(l);
  }
  if (droppedComponents.length) {
    say(`WARNING: ${droppedComponents.length} app component table(s) were omitted from the spec because Dataverse reported no primary-name column (${withReason(droppedComponents)}) \u2014 they are NOT in the app's navigation, and the deployed app still references them; declare them by hand if a rebuild needs them.\n`);
  }
  // AB#6686428: the two label reads are the ONLY source of multi-language labels - the table's own (its display name, plural and
  // description) and the columns' (which also carries the flags and type names the column filters read). When one fails the table
  // is still recovered, so the download succeeds and the spec looks complete - but it carries the SDK's flattened single-language
  // labels and every other language is gone. Silently degrading there is the same shape as the bug this feature fixes, so say so -
  // once per READ, naming only what that read carries: the table's read failing says nothing about the columns, and the columns'
  // read failing says nothing about the table. Not a gate: an English-only spec is still a usable spec, and failing a read-only
  // command over it would be worse.
  const failureDetail = (failures) => [...failures.entries()].sort(([a], [b]) => compareText(a, b)).map(([l, r]) => `${l} (${r})`).join(', ');
  if (schemaReadFailures.size) {
    say(`WARNING: some portable schema detail could not be captured (${failureDetail(schemaReadFailures)}). The table and its typed columns are kept, but rebuilding into a FRESH environment uses the build defaults for missing column options and cannot recreate missing status reasons, alternate keys or table icons. Re-run the download to recover unreadable detail, and resolve the stated build limits before a cross-environment rebuild.\n`);
  }
  if (capabilityReadFailures.size) {
    say(`WARNING: --include-capabilities could not read every Date and Time behaviour or table flag (${failureDetail(capabilityReadFailures)}). Those are left out of the spec, so a rebuild into a FRESH environment uses the defaults for them (User local dates; search, change tracking and duplicate detection off). Re-run the download to recover them.\n`);
  }
  if (tableLabelReadFailures.size) {
    // The table's plural is carried by this read alone (download keeps one a rebuild would not derive), so it goes with it.
    say(`WARNING: the table label read failed for ${tableLabelReadFailures.size} table(s) (${failureDetail(tableLabelReadFailures)}). Their display names and descriptions fall back to ONE language and their plurals are not written, so rebuilding into a FRESH environment would recreate each of those tables labelled in one language, with the plural '<display name>s'. Re-run the download to recover them before a cross-environment rebuild.\n`);
  }
  if (attributeReadFailures.size) {
    // Without this read no Virtual column has the type name entityFromMetadata names an unexpressible one by, so none is named: the
    // platform's own virtual columns could not be told from it. That is what the last clause says, and it is said only here.
    say(`WARNING: the column read failed for ${attributeReadFailures.size} table(s) (${failureDetail(attributeReadFailures)}). Their COLUMN labels and descriptions fall back to ONE language, so a column labelled in several languages downloads as single-language and rebuilding into a FRESH environment would recreate it that way. That read also carries the flags that identify a lookup's synthetic '<lookup>name' column, so those tables may additionally have captured one as a real Text column \u2014 delete any you see before a cross-environment rebuild \u2014 and the type names that tell a column of a type the App Spec cannot express from the platform's own, so any such column on those tables was left out without being named. Re-run the download to recover them.\n`);
  }
  // #564: the option-set read is the ONLY source of a Choice/MultiChoice column's type. When it
  // fails the table is still recovered and the spec still looks complete, but every choice column on
  // it comes back untyped - so a rebuild into a FRESH environment creates them as Text. Reported
  // with the reason, and separately from the untyped list below, because "we could not look" is a
  // different fact from "this column has no substantiated type", and only the first is re-runnable.
  if (optionSetReadFailures.size) {
    say(`WARNING: the Choice/MultiChoice option-set read failed for ${optionSetReadFailures.size} table(s) (${failureDetail(optionSetReadFailures)}). Any choice column on those tables is captured WITHOUT its type or options, so rebuilding into a FRESH environment would create it as single-line Text. Re-run the download to recover them before a cross-environment rebuild.\n`);
  }
  // A column whose App Spec type could not be substantiated: a Choice/MultiChoice whose option set
  // the read did not return (see the failure warning above), or an attribute type the spec cannot
  // declare. Rebuilding into an org that ALREADY has the table reuses the column and this is inert;
  // rebuilding into a FRESH org creates it as Text, because the data-model phase falls back to
  // `c.type || 'Text'`. That silent downgrade is why this is announced by name - and with its cause
  // where the download knows it: one text naming two of its options (untypedColumnWarnings). A list read in part says so first.
  const untyped = untypedColumnNames(entities);
  for (const line of [...partialReadWarnings(partialReads), ...untypedColumnWarnings(untyped, labelClashColumns)]) say(line);
  // A File or Image column whose read failed is still in the spec, typed, but without what that read carries - so a rebuild into a
  // FRESH environment makes it at the build's default size (and an image not asked to be the table's primary one) instead of as it is
  // here. Said per READ, with the reason, as the option-set failure is: the read is what is re-runnable, and the File read failing
  // says nothing about the Image columns, nor the other way round.
  if (mediaReadFailures.File.size) {
    say(`WARNING: the File column read failed for ${mediaReadFailures.File.size} table(s) (${failureDetail(mediaReadFailures.File)}). Their File columns are captured WITHOUT the maximum size each was made with, so rebuilding into a FRESH environment would create them at the default size of ${DEFAULT_MAX_SIZE_KB} KB. Re-run the download to recover them before a cross-environment rebuild.\n`);
  }
  if (mediaReadFailures.Image.size) {
    say(`WARNING: the Image column read failed for ${mediaReadFailures.Image.size} table(s) (${failureDetail(mediaReadFailures.Image)}). Their Image columns are captured WITHOUT the maximum size each was made with or whether one is the table's primary image, so rebuilding into a FRESH environment would create them at the default size of ${DEFAULT_MAX_SIZE_KB} KB, none of them asked to be the table's primary image. Re-run the download to recover them before a cross-environment rebuild.\n`);
  }
  // A read that answered, but without a column's row or with a value that cannot be used (missingMediaDetail) - what an answer read
  // while the table changes can carry. The column is kept with whatever valid detail came back; what did not is named per column,
  // and the consequence is said only for the kinds of detail that are missing.
  if (incompleteMediaColumns.length) {
    const WHAT = { size: 'its maximum size', primary: "whether it is the table's primary image" };
    const named = incompleteMediaColumns.slice().sort((a, b) => compareText(a.name, b.name)).map((c) => `${c.name} (${c.missing.map((m) => WHAT[m]).join(' and ')})`);
    const consequences = [
      ...(incompleteMediaColumns.some((c) => c.missing.includes('size')) ? [`create a column without its maximum size at the default size of ${DEFAULT_MAX_SIZE_KB} KB`] : []),
      ...(incompleteMediaColumns.some((c) => c.missing.includes('primary')) ? ["not ask an Image column without its primary-image flag to be the table's primary image"] : []),
    ];
    say(`WARNING: the File/Image column read came back incomplete for ${named.length} column(s): ${named.join(', ')}. Each is captured without what did not come back, so rebuilding into a FRESH environment would ${consequences.join(' and would ')}. Re-run the download to recover them before a cross-environment rebuild.\n`);
  }
  // A column whose type the App Spec cannot express is left out of columns[] (entityFromMetadata's `unexpressible`). A rebuild into
  // an environment that has the table leaves it as it is - a build never deletes a column a spec does not list - but one into a
  // FRESH environment would not make it at all, so each is named rather than dropped without a word.
  if (unexpressibleColumns.length) {
    say(`WARNING: ${unexpressibleColumns.length} column(s) have a type the App Spec cannot express and were left out of the spec (${unexpressibleColumns.join(', ')}). Rebuilding this spec into an environment that already has the table leaves them as they are, but rebuilding into a FRESH environment would not create them: add them there in Maker after the rebuild.\n`);
  }
  // A Choice option labelled in one language other than the authoring one, whose text another option of its column holds in another
  // language (entityFromMetadata's `languageLost`): the spec can hold the two only as plain strings, which a rebuild labels in the language
  // it resolves, so each label that loses its language is named rather than moved without a word. A rebuild into an environment that
  // already has the column leaves its options as they are.
  if (optionLanguageLosses.length) {
    say(`WARNING: the language of ${optionLanguageLosses.length} Choice option label(s) could not be kept (${optionLanguageLosses.join(', ')}): each shares its text with another option of its column in another language, which the App Spec can hold only as plain strings, so rebuilding into a FRESH environment labels them in the language the build resolves. Rename one of those options in Maker and download again, or relabel them in Maker after the rebuild.\n`);
  }

  // App identity comes from the app's REAL, immutable uniquename (`appUnique`, captured from Dataverse as
  // `appmodule.uniquename`; guaranteed present here because the read bails at the sitemap gate above).
  // It is exactly what the build (appUniqueName -> findArtifact) + teardown must match - NOT the mutable
  // display name (a rename would miss the existing app). Its leading segment is ALSO parsed as a
  // publisher-prefix FALLBACK, with a full `<prefix>_<name>` shape check (a bare token is not a valid app
  // uniquename - its leading segment must be followed by `_<name>`).
  //
  // This app-derived value is only a fallback: the app's name does not reliably encode the publisher of
  // the solution that owns it (ADO 6603390). The authoritative prefix is the recovered solution's owning
  // publisher, read below (downloadPublisherPrefix parses both).

  // Solution container (best-effort): the real unmanaged solution the appmodule belongs to, for a clean
  // teardown, plus its owning publisher's customization prefix. Falls back to the restricted 'Default'
  // when recovery finds nothing - that fallback cannot be torn down, but teardown skips it safely (see
  // system-solutions.js) rather than erroring.
  // The theme's logo preflight (above) already read it, before anything was written: that answer is reused.
  const recovered = themePreflight ? themePreflight.recovered : await recoverAppSolution(sdk, appId);
  const { solutionCandidates, solutionUnreadable, publisherUnreadable, prefixUnknown, trustedPrefix } = downloadPublisherPrefix(recovered, appUnique);
  // Several real solutions (#587 item 9), or a membership that could not be read: the spec keeps
  // 'Default' rather than a guess - the one solution a teardown never deletes - and says so. The
  // candidates are returned as well as printed, so the JSON result carries them.
  if (solutionCandidates) {
    say(`WARNING: this app belongs to ${solutionCandidates.length} unmanaged solutions (${solutionCandidates.join(', ')}) and a download cannot tell which one you manage it in, so the spec's solution is left as 'Default', which a teardown never deletes. Set solution.uniqueName in app-spec.json to that solution before a rebuild or teardown.\n`);
  }
  if (solutionUnreadable) {
    say(`WARNING: the solutions this app belongs to could not be read (${solutionUnreadable}), so the spec's solution is left as 'Default', which a teardown never deletes, and its business rules and solution-owned global choices are reported as unknown. Set solution.uniqueName in app-spec.json before a rebuild or teardown.\n`);
  }

  // Prefix precedence: the SOLUTION's publisher (authoritative) -> the app-uniquename guess (fallback).
  // `prefixResolved` means "this prefix is trustworthy", which gates the icon own-vs-foreign
  // classification below; it must be true for BOTH trusted sources, or a genuine own-publisher custom
  // nav icon stops round-tripping. It stays false only for the unverified 'new' default.
  // Several candidate solutions whose publishers do not share one prefix, none that could be read, or a
  // publisher whose read FAILED - the one solution's included: the prefix is UNKNOWN. The app-name guess is
  // exactly the heuristic that ambiguity refuses to use (see recoverAppSolution), and a wrong prefix renames
  // every relationship not carrying it, so a same-environment rebuild creates each a second time. So it is
  // not used: the prefix stays the unverified default, and relationships keep their deployed names. (A failed
  // read of the one solution's publisher used to read as "no prefix", which fell back to the guess.)
  if (prefixUnknown) {
    let why = solutionCandidates ? 'the publishers of those solutions do not share one customization prefix' : 'with the solutions unread, the publisher is unknown';
    if (publisherUnreadable) {
      why = solutionCandidates
        ? `the publishers of those solutions could not all be read (${publisherUnreadable})`
        : `the publisher of solution '${recovered.uniqueName}' could not be read (${publisherUnreadable})`;
    }
    say(`WARNING: ${why}, so solution.publisherPrefix is left as the unverified 'new' and every relationship keeps its deployed name. Set solution.publisherPrefix in app-spec.json to your solution publisher's prefix before a rebuild.\n`);
  }
  const solution = { uniqueName: 'Default', publisherPrefix: trustedPrefix || 'new', prefixResolved: !!trustedPrefix };
  if (recovered && recovered.uniqueName) solution.uniqueName = recovered.uniqueName;
  if (recovered && recovered.displayName) solution.displayName = recovered.displayName;
  // `recoverAppSolution` already unwraps the solution's description; carry it across. This object is
  // built fresh (rather than spread from `recovered`) so an unrecovered solution still gets its
  // required defaults, which is why each field has to be copied deliberately - a field added to
  // `recoverAppSolution` and not copied here is silently dropped, as this one was.
  if (recovered && recovered.description) solution.description = recovered.description;

  // Icon web resources - looked up by NAME (the sitemap stores the web-resource name, not its id).
  // Bare-name icons are re-declared as-is; a CUSTOM (unmanaged) web resource referenced by a PLATFORM
  // path (e.g. a modern nav vectorIcon `/WebResources/<pub>/icons/x.svg`) is ALSO re-declared so the icon
  // survives a rebuild into a fresh env that lacks it - but ONLY when it belongs to THIS app's own
  // publisher (`solution.publisherPrefix`). A FOREIGN-prefix / OOB reference is left as a bare reference:
  // re-declaring it would make the build try to createWebResource under an unregistered prefix on a fresh
  // env -> a hard BuildHalt, turning a cosmetic broken icon into a failed build.
  // A table icon is shared metadata, not proof this app created the resource. Reuse the
  // own-prefix/unmanaged gates of path-referenced navigation icons and their teardown protection.
  const tableIconNames = entities.map((e) => tableVectorIcons.get(e.schemaName.toLowerCase())).filter(Boolean);
  const { webResources, unresolved: unresolvedIcons } = await iconWebResources(sdk, icons, customRefs, solution.publisherPrefix, solution.prefixResolved, navRefs, tableIconNames);
  // The theme's header logo, as its preflight exported it (unless the navigation already carries the same resource).
  if (themeLogo && themePreflight) {
    for (const wr of themePreflight.logoExport.webResources) {
      if (!webResources.some((own) => own.name.toLowerCase() === wr.name.toLowerCase())) webResources.push(wr);
    }
  }
  const svgByName = new Map(webResources.filter((wr) => wr.type === 'svg').map((wr) => [wr.name.toLowerCase(), wr.name]));
  for (const entity of entities) {
    const name = tableVectorIcons.get(entity.schemaName.toLowerCase());
    if (name && svgByName.has(name.toLowerCase())) entity.vectorIcon = svgByName.get(name.toLowerCase());
  }
  const navigationRefs = new Set([...icons, ...customRefs, ...navRefs].map((name) => String(name).toLowerCase()));
  const unresolvedNavIcons = unresolvedIcons.filter((name) => navigationRefs.has(String(name).toLowerCase()));
  const unresolvedTableIcons = unresolvedIcons.filter((name) => !navigationRefs.has(String(name).toLowerCase()));
  if (unresolvedNavIcons.length) {
    // A custom nav icon we couldn't safely round-trip: either an own-prefix WR that's absent on the source
    // env / failed to read, OR (when the publisher prefix couldn't be verified) any custom image icon we
    // can't classify as own-vs-foreign. Its sitemap reference round-trips but the WR isn't re-declared, so
    // the icon will dangle on a rebuild into a fresh env. Surface it now (the build-time portability
    // warning is the backstop). Without this, an unverified-prefix download would silently drop the icon.
    say(`WARNING: ${unresolvedNavIcons.length} custom nav-icon web resource(s) could not be captured (${unresolvedNavIcons.join(', ')}) \u2014 their sitemap reference is kept, but declare the web resource(s) in webResources[] if you rebuild into a fresh environment, or the icon will be missing there.\n`);
  }
  if (unresolvedTableIcons.length) {
    say(`WARNING: ${unresolvedTableIcons.length} table-icon web resource(s) could not be captured (${unresolvedTableIcons.join(', ')}) \u2014 their vectorIcon references are omitted. Rebuilding here keeps the existing icons, but declare the SVG resources and table vectorIcon fields before rebuilding into a fresh environment.\n`);
  }

  // Dashboards (declared as DashBoard sitemap subareas) - reconstructed with id-passthrough tiles.
  let dashboards = [];
  let dashboardReconstructionError = null;
  // Per-dashboard failures are collected rather than swallowed. They are the usual cause of a
  // "subarea could not be round-tripped" error further down, and without them that error names the
  // subarea but not the reason, which makes it undiagnosable without a debugger.
  const dashboardWarnings = [];
  try {
    dashboards = await readDashboards(sdk, app, (m) => {
      dashboardWarnings.push(m);
      say(`WARNING: ${m}\n`);
    });
  } catch (e) {
    dashboardReconstructionError = e.message;
    progress(`(dashboards reconstruction skipped: ${e.message})\n`);
  }

  // Relationships (#567). Reconstructed from live metadata; anything that cannot be expressed in
  // relationships[] is collected in `relationshipsSkipped` and reported with the other
  // not-round-tripped classes, so an omission is stated rather than left to be discovered.
  let relationships = [];
  let relationshipsSkipped = [];
  try {
    const rel = await readRelationships(sdk, allLogicals, solution.publisherPrefix, (m) => {
      say(`WARNING: ${m}\n`);
    }, { prefixUnknown, entities, concurrency, languageCode });
    relationships = rel.relationships;
    relationshipsSkipped = rel.skipped;
  } catch (e) {
    // A total failure must not sink the download, but it must not masquerade as "this app has no
    // relationships" either - that is precisely the silent absence #567 was filed about.
    relationshipsSkipped = [{ name: '(all)', entity: 'unknown', reason: `relationship metadata could not be read (${e && e.message})` }];
    say(`WARNING: relationships could not be reconstructed: ${e && e.message}\n`);
  }

  // Captured by the descriptionInventory accessor below so the role-restriction warning can read it
  // without making a second query.
  let capturedInventory;
  const read = {
    // Both SDK identity spellings, normalized to hydrateSpec's uniquename (resolved and bound before any manifest or prefix lookup):
    // what lets a rebuild resolve the EXISTING app by identity after a display-name rename instead of creating a duplicate.
    app: async () => ({ ...app, uniquename: appUnique, ...(await readAppShellSettings(sdk, appId)) }),
    pages: async () => pages,
    entities: async () => entities,
    relationships: async () => relationships,
    webResources: async () => webResources,
    dashboards: async () => dashboards,
    solution: async () => solution,
    design: async () => (manifest ? manifest.design : undefined),
    // #564: the shared option sets the downloaded columns bind to. Reduced to the sets an EMITTED
    // column actually references (and canonicalized to one casing) - `globalChoiceDecls` is gathered
    // from RAW metadata, which includes attributes later filtered out and tables later dropped, and
    // every declaration here becomes a `createGlobalOptionSet` write in the target environment.
    // Declared so a rebuild into a FRESH environment can create them - `createGlobalOptionSet` probes
    // by Name and reuses, so declaring one the target org already has is a no-op, not a duplicate.
    globalChoices: async () => finalizeGlobalChoices(entities, globalChoiceDecls),
    // Captured on the way past so the role-restriction warning below can read it. The accessor stays
    // a function (hydrateSpec's contract) and is still called exactly once, so this adds no query.
    // The global-choice inventory is scoped to the sets the app's solution owns plus the ones an
    // emitted column binds (#586 item 5); the second half is read off `entities` here rather than off
    // the `globalChoices` accessor so it does not depend on the order hydrateSpec calls them in.
    descriptionInventory: async () => {
      const referenced = new Set();
      for (const e of entities || []) for (const c of (e && e.columns) || []) if (c && c.globalChoice) referenced.add(String(c.globalChoice).toLowerCase());
      // Scoped the way the solution was resolved: the one solution; EVERY candidate when there are
      // several - each contains the app, and scoping by none would report their business rules as
      // "none", the silent absence this report exists to prevent; unknown when unreadable.
      const scope = solutionUnreadable
        ? new Error(`the solutions this app belongs to could not be read (${solutionUnreadable})`)
        : (solutionCandidates || solution.uniqueName);
      // The columns this download secures, whose field security profiles the inventory names (readFieldSecurityProfiles).
      const securedColumns = [];
      for (const e of entities || []) for (const c of (e && e.columns) || []) if (c && c.isSecured === true && e.schemaName && c.schemaName) securedColumns.push({ table: String(e.schemaName).toLowerCase(), column: String(c.schemaName).toLowerCase() });
      capturedInventory = await readDescriptionInventory(sdk, appId, scope, referenced, componentInventory, { tables: [...allLogicals, ...appTables], securedColumns });
      return capturedInventory;
    },
  };
  const spec = await hydrateSpec(read, { parseUrl });
  if (appTables.length) spec.app.tables = appTables;
  const mainFormMembership = componentInventory.layer.ok
    ? await downloadAppMainForms(requestClientOf(sdk), componentInventory.layer.appModuleIdUnique, sitemapEntityTables(spec), {
      components: componentInventory.components.get(60),
      componentError: componentInventory.componentProblems.get(60),
    })
    : { mainForms: {}, notes: [] };
  if (Object.keys(mainFormMembership.mainForms).length) spec.app.mainForms = mainFormMembership.mainForms;
  setAppMembershipFloor(spec);
  if (appTheme && appTheme.write) {
    spec.app.theme = appTheme.theme;
    setAppThemeFloor(spec);
    if (appTheme.pendingPublish) say(`NOTE: app.theme was read from the app's SAVED theme, which is not published yet: ${appTheme.theme === null ? 'the removal of its own theme' : 'a theme'} the app does not show until it is published.\n`);
  }
  // A spec that carries a 2.21.0 schema field (a valued option, a secured column, a date behaviour, a table flag) asks for 2.21.0:
  // an older build would renumber the options or leave the column open.
  setSchemaFeaturesFloor(spec);
  if (spec.app.tables !== undefined || spec.app.mainForms !== undefined || spec.app.theme !== undefined) {
    // The earlier spec read now, as the download always read it here: whether it is there, then its text. Either read may answer
    // later (a host's snapshot of it), so both are read first and handed on as they came out - a failure of either is thrown where
    // that read is made, and so warned of as it always was.
    const earlier = {};
    try {
      const exists = prior.exists(); // a thenable is awaited, an answer at once is not: no promise turn is added (support/thenable.js)
      earlier.exists = isThenable(exists) ? await exists : exists;
      if (earlier.exists) { const text = prior.text(); earlier.text = isThenable(text) ? await text : text; }
    } catch (error) {
      earlier.error = error;
    }
    reportWithheld(prior, say);
    const replay = (key) => () => {
      if (!(key in earlier)) throw earlier.error;
      return earlier[key];
    };
    preserveAuthoredLanguageCodeFrom(spec, priorSpecName(prior, outDir), {
      existsSync: replay('exists'),
      readFileSync: replay('text'),
      warn: (message) => say(`WARNING: ${message}\n`),
    });
  }

  // A form restricted to particular security roles. `forms[]` is not reconstructed by this download,
  // so nothing carries the restriction forward: rebuilding into a FRESH environment regenerates the
  // form with no `<DisplayConditions>`, and a form with none is offered to EVERY role. Every other
  // download gap loses a customization; this one silently WIDENS access, so it is named explicitly.
  const restricted = (capturedInventory && capturedInventory.roleRestrictedForms) || [];
  if (restricted.length) {
    say(`WARNING: ${restricted.length} form(s) are restricted to specific security roles (${restricted.map((f) => `${f.entity}.${f.name}`).join(', ')}). This download does not reconstruct forms[], so that restriction is NOT carried into the spec \u2014 rebuilding into a fresh environment would recreate them visible to EVERY role. Re-declare it with forms[].securityRoles before a cross-environment rebuild.\n`);
  }
  // AB#6686423: name the artifact classes this download leaves out of the rebuildable spec. The
  // reported failure was not that they are omitted - that is a documented limitation - but that
  // NOTHING said so, so a second session reading the spec could not tell "this app has no views"
  // from "this download does not carry views".
  // The notes come in the order the component rows were read, which Dataverse does not fix (compareNotes).
  const membershipNotes = [...componentInventory.notes, ...mainFormMembership.notes].sort(compareNotes);
  const notRoundTripped = notRoundTrippedReport(capturedInventory, spec, membershipNotes);
  // `deferReport` (main's managed download, and only it): the report is not printed here but handed back as its parts
  // (`deferredReport`), because the managed restore may yet put some of what it names back into the spec. main prints it once,
  // after the restore, without what was restored. Every other caller gets the report printed here, as it always was.
  if (notRoundTripped && !deferReport) say(notRoundTrippedWarning(notRoundTripped));
  if (relationshipsSkipped.length) say(relationshipsSkippedWarning(relationshipsSkipped));
  // Printed by every download, plain and managed alike: no restore declares a profile (readFieldSecurityProfiles).
  const fieldSecurityOmitted = fieldSecurityProfileOmissions(capturedInventory);
  if (fieldSecurityOmitted.length) say(fieldSecurityProfilesNote(fieldSecurityOmitted));
  const droppedSubareas = typeof spec.droppedSubareas === 'number' ? spec.droppedSubareas : droppedSubareaCount(app, spec);
  const droppedSubareaDetails = Array.isArray(spec.droppedSubareaDetails) ? spec.droppedSubareaDetails : [];
  // `publisher` is internal (main hands it to the managed restore, which downloads a form's handler library only under this
  // publisher's verified prefix); it is not part of the printed result.
  return { ok: true, spec, pages, entities, webResources, droppedSubareas, droppedSubareaDetails, dashboardReconstructionError, dashboardWarnings, notRoundTripped, relationships, relationshipsSkipped, publisher: { prefix: solution.publisherPrefix, resolved: solution.prefixResolved }, ...(navIdsLeft.length ? { navIdsLeft } : {}), ...(pageBindings ? { pageBindings } : {}), ...(solutionCandidates ? { solutionCandidates } : {}), ...(fieldSecurityOmitted.length ? { fieldSecurityProfiles: { omitted: fieldSecurityOmitted } } : {}), ...(deferReport ? { deferredReport: { inventory: capturedInventory, membershipNotes } } : {}) };
}

/* readModelApp is handed out through a getter that, when the read is acquired, loads the family selector of this file and of every file it reads through, so its first call loads nothing (engine/support/lazy-functions.js PREPARE) */ function prepareReads() { loadFamilies(); prepareComponentReads(); prepareSitemapReads(); prepareAssetReads(); prepareInventoryReads(); prepareBasicReads(); prepareTableReads(); preparePageReads(); prepareDashboardReads(); } module.exports = { readModelApp: undefined }; lazyExport(module.exports, 'readModelApp', () => { prepareReads(); return readModelApp; });
