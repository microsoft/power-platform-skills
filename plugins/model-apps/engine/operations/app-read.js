'use strict';
const odataGuid = (value) => require('../contract/odata-guid.js').odataGuid(value);
// app.read - read a deployed model-driven app back into an App Spec, and publish the spec and its page tree into the output
// folder the host grants. Read-only towards the environment; what it writes is the maker's folder, and only through the staging
// port's one commit.
//
// A NATIVE operation (`native: true`): the work runs here, in the engine, over the host's invocation ports (native-views.js), not
// through a legacy port. The order is the command-line download's (scripts/download-model-app.js), step for step:
//   1. the earlier app-spec.json, captured ONCE through the sources port (read/prior-snapshot.js, `ports.prior`): its page keys, the language it
//      pins and, late, the options it preserves are all read from that capture, never from the folder again;
//   2. a `languageCode` that names another language than the pinned one is refused, nothing read;
//   3. the read session (gates/session-root.js): its preparation reads the navigation language (the flag, else the pin, else the
//      environment's base language - never a guess: unknown is refused), then the app is resolved and read through the read-only
//      facade (read/model-app.js), its pages staged in the staging session as they are read;
//   4. the session closed: only a session that closed clean (nothing leaked, retained or quarantined) has its read published;
//   5. the lossy check, the late preservation of the authored languageCode and floors, validation as a reconstructed spec, the
//      directEntry note - the command line's wording, through `warn`. The explicit managed download (`includeManaged`, a local host
//      that offers the managed restore) makes the lossy check and the preservation inside the session instead, then the restore
//      (`ports.managed.restore`, the host's: what its binding store proves, read through this session), then the report the read
//      deferred, less what was restored - the command line's managed order;
//   6. the spec staged and the publication committed once (read/staging-publish.js). A failure after the commit was dispatched
//      says what may have changed (failureOutcome): never "nothing" for a publication that may be visible.
// Progress lines the command line printed beside its warnings (a display name resolved) go through `warn` too.

const { R } = require('../contract/result-schema.js');
const { PRIOR_SPEC_PATH } = require('../contract/prior-spec-path.js');
const { lazyFunctions } = require('../support/lazy-functions.js'); const { normalizeLanguageCode, validateAppSpec } = lazyFunctions(() => require('../contract/app-spec.js'));
const { priorSnapshotReaders, priorPinnedLanguageCode, reportWithheld } = lazyFunctions(() => require('../read/prior-snapshot.js'));
const { preserveAuthoredLanguageCodeFrom } = lazyFunctions(() => require('../read/prior-spec.js'));
const { readNavigationLanguage, navigationLanguageRefusal } = lazyFunctions(() => require('../read/navigation-language.js'));
const { resolveAppId, displayNameResolved } = lazyFunctions(() => require('../read/app-identity.js'));
const { genpageReadView } = lazyFunctions(() => require('../read/genpage-view.js'));
const { readModelApp } = lazyFunctions(() => require('../read/model-app.js'));
const { stagingPageSink } = lazyFunctions(() => require('../read/page-tree.js'));
const { failureOutcome } = lazyFunctions(() => require('../read/staging-publish.js'));
const { notRoundTrippedReport, notRoundTrippedWarning } = lazyFunctions(() => require('../read/omissions-report.js'));
const { subtractRestored } = lazyFunctions(() => require('../contract/managed-restore-report.js'));
const { encodeUtf8 } = lazyFunctions(() => require('../support/utf8.js'));
const { familiesOf } = lazyFunctions(() => require('../support/sdk-families.js')); // the SDK's members where the SDK places them

const PUBLICATION_STATES = Object.freeze(['none', 'partial', 'published', 'unknown']);
const BASELINE_STATES = Object.freeze(['written', 'not-written']);
const STAGING_STEPS = Object.freeze(['checks', 'fragments', 'tree', 'spec']);

module.exports = {
  id: 'app.read',
  summary: 'Read a deployed model-driven app back into an App Spec, and publish it with its page tree into the output folder.',
  mutates: false,
  publishes: true,
  native: true,
  // The views its run uses (contract/native-views.js), and all it is handed: its reads, the earlier spec, the publication, the compiler,
  // and the explicit managed download's restore (a local host's only).
  views: ['session.read', 'prior.capture', 'staging.open', 'compiler.offered', 'compiler.ensure', 'compiler.parser', 'managed.offered', 'managed.restore'],
  capabilities: [],
  conditionalCapabilities: [],
  // The App Spec contract's URL rules need the host's parser, and validation the running plugin's version (services.js).
  services: ['url', 'facts'],
  conditionalServices: [],
  uses: ['warn', 'failure'],
  features: 'spec',
  input: {
    type: 'object',
    required: ['app'],
    properties: {
      app: { type: 'string', description: 'the app to read: its id (GUID), its unique name, or an unambiguous display name' },
      languageCode: { type: 'any', description: 'the language (LCID) to read the navigation titles in; else the one the earlier spec pins, else the environment\'s base language' },
      allowLossy: { type: 'boolean', description: 'publish a spec that drops sitemap subareas it could not round-trip' },
      resetPageKeys: { type: 'boolean', description: 'give a fresh key to each page the earlier spec keys ambiguously' },
      includeCapabilities: { type: 'boolean', description: 'also read the app\'s capabilities (its theme among them)' },
      includeManaged: { type: 'boolean', description: 'also restore what the host\'s managed binding store proves (the explicit managed download; a local host only)' },
    },
  },
  async run({ input, ports, facts, warn, failure, CODES }) {
    const parseUrl = facts.parseUrl;
    const nothing = (message, extra = {}) => failure(CODES.OPERATION_FAILED, message, { outcome: 'nothing', ...extra });
    let flag;
    if (input.languageCode !== undefined) {
      flag = normalizeLanguageCode(input.languageCode);
      if (flag === null) return failure(CODES.INVALID_INPUT, 'languageCode is not a language code (a whole LCID)', { details: { problems: ['languageCode is not a language code (a whole LCID)'] } });
    }
    // The managed restore is the host's (a local command line's binding store, read through this run's own session): a host that
    // offers none, or a run whose session was not made for it, restores nothing, so it reads nothing either.
    const managed = input.includeManaged === true;
    if (managed && ports.managed.offered() !== true) return nothing('the managed restore was asked for, and this host does not offer it, so nothing was read or written');
    const capture = await ports.prior.capture();
    // Decoded once, for the pin and the reads alike, by the host's own decoder when it gave one (support/local-inputs.js).
    const prior = priorSnapshotReaders(capture, { decode: facts.decodeReplace });
    const pinned = priorPinnedLanguageCode(capture, { readers: prior });
    if (flag && pinned && flag !== pinned) {
      return nothing(`--language-code ${flag} names another language than the one the app-spec.json in the output folder pins ("languageCode": ${pinned}): the titles would be read in one language and a rebuild `
        + 'would write them in the other. Pass the same language, or change the pin. Nothing was written.');
    }

    const staging = await ports.staging.open();
    let unresolved = null;
    let languageCode;
    const prepare = async (get) => {
      const language = await readNavigationLanguage(get, { flag, authored: pinned });
      if (typeof language.unresolved === 'string') {
        unresolved = language.unresolved;
        throw Object.assign(new Error('the navigation language is not known'), { code: 'NAVIGATION_LANGUAGE_UNKNOWN' });
      }
      languageCode = language.languageCode;
      return { languageCode };
    };
    // `bindApp` binds the app the request resolves to the one the host opened the read for (read/app-selection.js), as soon as each
    // part is known: the id once resolved, the unique name once a lookup has it - before anything of the app is read. A lookup with
    // no name (a draft's published projection) binds nothing; the read binds the name it then takes from the saved layer
    // (`bindIdentity`, read/model-app.js). Once a name is bound, an answer naming another for the same app is APP_IDENTITY_CHANGED.
    // The app the request named was found, and is another than the host's selection: the refusal says which it is (`details`, which
    // only a 'full' answer carries), so a command line that selected the app by the name it was given before it knew the app's unique
    // name can open the read again for the one it found (host/app-read-download.js).
    const NOT_SELECTED = `app '${input.app}' is not the app the host opened this read for, so nothing was read from it or written`;
    const notSelected = (found) => ({ refusal: nothing(NOT_SELECTED, { details: { selection: 'other-app', ...found } }) });
    const use = async (sessions, themes, bindApp) => {
      let boundName = null;
      const bindName = (found) => {
        if (!bindApp(found)) return false;
        const name = found.uniqueName;
        if (boundName === null && typeof name === 'string' && name.trim() !== '') boundName = name;
        return true;
      };
      const changedTo = (name) => `APP_IDENTITY_CHANGED: app '${input.app}' was read as '${boundName}' and then answered as '${name}', so nothing was published`;
      // The id the request resolved to, kept for the refusal below. A draft app's published projection has no unique name, so the
      // first name read for it is the saved layer's, here: when that is not the selection, the app was found and is another than the
      // host opened the read for - the same refusal, naming the app, as when the lookup had the name (`notSelected`), and not a throw.
      // `publishedName: false` says the app's row named it nowhere but in its saved layer (a draft). The read opened again for it
      // records its deployed baseline under that saved-layer name, as it records a published app's.
      let resolvedId = null;
      const bindIdentity = (uniqueName) => {
        if (bindName({ uniqueName })) return;
        const changed = boundName !== null;
        throw Object.assign(new Error(changed ? changedTo(uniqueName) : NOT_SELECTED), {
          code: changed ? 'APP_IDENTITY_CHANGED' : 'APP_NOT_SELECTED',
          ...(changed || typeof uniqueName !== 'string' ? {} : { found: Object.freeze({ appId: resolvedId, uniqueName, publishedName: false }) }),
        });
      };
      const facade = sessions.app;
      const resolved = await resolveAppId(facade, input.app);
      if (resolved.error) return { refusal: nothing(resolved.error) };
      const appId = resolved.appId;
      resolvedId = appId;
      const named = resolved.matchedBy === 'uniqueName' ? input.app : resolved.uniqueName;
      // Announced as soon as the lookup found the app, as the command line's older read announced it - before the selection is held to it,
      // so a host that opens the read again for the app found (host/app-read-download.js) tells the maker when it was found, not after.
      if (resolved.matchedBy === 'displayName') warn(displayNameResolved(input.app, resolved.uniqueName));
      if (!bindName({ appId, ...(named === undefined ? {} : { uniqueName: named }) })) return notSelected({ appId, ...(typeof named === 'string' ? { uniqueName: named } : {}) });
      const appRows = await familiesOf(facade).records.queryRecords('appmodule', { select: ['uniquename'], filter: `appmoduleid eq ${odataGuid(appId)}`, top: 1 });
      const appUnique = appRows && appRows[0] && appRows[0].uniquename;
      if (!bindName({ uniqueName: appUnique })) return boundName === null ? notSelected({ appId, ...(typeof appUnique === 'string' ? { uniqueName: appUnique } : {}) }) : { refusal: nothing(changedTo(appUnique)) };
      const includeCapabilities = input.includeCapabilities === true;
      let read;
      try {
        read = await readModelApp(facade, {
          genpage: genpageReadView(facade), outDir: '.', appId, appUnique, allowLossy: input.allowLossy === true, resetPageKeys: input.resetPageKeys === true,
          languageCode, includeCapabilities, captureTheme: includeCapabilities, ...(managed ? { deferReport: true } : {}),
        }, {
          prior, parser: () => ports.compiler.parser(), ensureParser: () => ports.compiler.ensure(), warn, progress: warn, services: { parseUrl },
          themeReads: themes.app, pageSink: stagingPageSink(staging, parseUrl), bindIdentity,
        });
      } catch (thrown) {
        // bindIdentity runs before anything of the app is read or staged (read/model-app.js), so nothing is left to undo here.
        if (thrown && thrown.code === 'APP_NOT_SELECTED' && thrown.found) return notSelected(thrown.found);
        throw thrown;
      }
      if (managed && read.ok) {
        // The command line's managed order: the lossy check and the preserved language first, then the restore, which proves each
        // declaration the store names through this session's reads and puts it back into the spec (in place: the host's restore
        // edits `read.spec`), then the report the read deferred, less what was restored. Step 5 then skips what is done here.
        const lossy = lossyThenPreserved(read, { input, prior, warn, nothing });
        if (lossy) return { refusal: lossy };
        const { restoredIds } = await ports.managed.restore({ spec: read.spec, reader: facade, languageCode, appUniqueName: appUnique, publisher: read.publisher });
        if (read.deferredReport) {
          read.notRoundTripped = notRoundTrippedReport(subtractRestored(read.deferredReport.inventory, restoredIds), read.spec, read.deferredReport.membershipNotes);
          if (read.notRoundTripped) warn(notRoundTrippedWarning(read.notRoundTripped));
        }
        return { read, prepared: true };
      }
      return { read };
    };

    let outcome;
    try {
      outcome = await ports.session.read(use, { prepare });
    } catch (thrown) {
      await staging.abort();
      throw thrown;
    }
    // A session that did not close clean publishes nothing: what it still holds is the host's to reclaim, and the read it made is
    // not handed on. A retained family's cleanup is started, never awaited: it waits for work that has not drained.
    for (const owner of outcome.retained) owner.release();
    if (outcome.status !== 'ok' || outcome.leaks.length || outcome.retained.length || outcome.quarantined.length) {
      await staging.abort();
      // `details` (a 'full' answer only): what a command line needs to word the refusal with its own name of the spec.
      if (unresolved !== null) return failure(CODES.OPERATION_FAILED, navigationLanguageRefusal(unresolved, PRIOR_SPEC_PATH), { outcome: 'nothing', details: { code: 'navigation-language-unknown', unresolved } });
      if (outcome.status === 'failed' && outcome.error) throw outcome.error;
      if (outcome.status !== 'ok') return nothing(`the read session ended ${outcome.status}${outcome.error && outcome.error.message ? `: ${outcome.error.message}` : ''}`);
      return nothing('the read session did not close clean, so nothing was published');
    }
    if (outcome.value.refusal) {
      await staging.abort();
      return outcome.value.refusal;
    }
    const result = outcome.value.read;
    if (!result.ok) {
      await staging.abort();
      if (result.code === 'PAGE_PARSER_REQUIRED' && !ports.compiler.offered()) {
        return failure(CODES.CAPABILITY_UNAVAILABLE, `operation 'app.read' needs the 'compiler' capability, which this host did not offer: ${result.error}`, { details: { operation: 'app.read', capability: 'compiler' } });
      }
      // The read's own answer rides along (`details.read`, a 'full' answer only): the command line printed it whole - its code, and
      // the pages and conflicts of an ambiguous page key - and still does. Its `warnings` are not: each was handed to `warn` as it arose.
      const { warnings: _said, ...read } = result;
      return nothing(result.error, { details: { read } });
    }
    try {
      return await finish(result, { input, prior, staging, facts, warn, failure, CODES, nothing, prepared: outcome.value.prepared === true });
    } catch (thrown) {
      await staging.abort();
      const publication = staging.publication();
      if (publication.state === 'none') throw thrown;
      return failure(CODES.OPERATION_FAILED, (thrown && thrown.message) || String(thrown), { outcome: failureOutcome(publication) });
    }
  },
  // The answer (result-schema.js): the counts the command line printed, the diagnostics it reported (counted or present, never their
  // text), and what the publication is known to have done.
  result: R.object({
    spec: R.engine([PRIOR_SPEC_PATH]),
    pages: R.count,
    entities: R.count,
    webResources: R.count,
    droppedSubareas: R.count,
    notRoundTripped: R.presence,
    directEntryDefaulted: R.counted,
    navIdsLeft: R.counted,
    pageBindings: R.presence,
    solutionCandidates: R.presence,
    fieldSecurityProfiles: R.presence,
    publication: R.object({
      state: R.engine(PUBLICATION_STATES),
      baseline: R.engine(BASELINE_STATES),
      confirmed: R.engine(STAGING_STEPS),
      unknown: R.engine(STAGING_STEPS),
    }),
  }),
};

// The first part of step 5: the lossy check (a refusal, unless allowed), then the authored languageCode and capability floors kept
// from the earlier spec's capture. A managed run makes it before its restore (`use`), as the command line did.
function lossyThenPreserved(result, { input, prior, warn, nothing }) {
  const { spec, droppedSubareas, droppedSubareaDetails, dashboardReconstructionError, dashboardWarnings } = result;
  if (droppedSubareas > 0 || dashboardReconstructionError) {
    const droppedList = (droppedSubareaDetails || []).map((d) => `${d.type}${d.id ? `:${d.id}` : ''}${d.title ? ` (${d.title})` : ''}`).join(', ');
    const dashboardMessage = dashboardReconstructionError ? ` Dashboard reconstruction failed: ${dashboardReconstructionError}.` : '';
    const causeMessage = (dashboardWarnings && dashboardWarnings.length) ? ` Cause: ${dashboardWarnings.join('; ')}.` : '';
    const message = `${droppedSubareas} sitemap subarea(s) could not be round-tripped${droppedList ? `: ${droppedList}` : ''}.${dashboardMessage}${causeMessage} A rebuild from this spec will DROP them from the app nav.`;
    if (input.allowLossy !== true) {
      // What the command line printed beside the message, in its order (`details`: a 'full' answer carries them).
      return nothing(message, { details: { droppedSubareas, droppedSubareaDetails, dashboardReconstructionError, ...(dashboardWarnings && dashboardWarnings.length ? { dashboardWarnings } : {}) } });
    }
    warn(`WARNING: ${message}\n`);
  }
  // As the command line does after the read: the authored languageCode and capability floors, from the same capture.
  reportWithheld(prior, warn);
  preserveAuthoredLanguageCodeFrom(spec, PRIOR_SPEC_PATH, {
    existsSync: () => prior.exists(),
    readFileSync: () => prior.text(),
    warn: (message) => warn(`WARNING: ${message}\n`),
  });
  return null;
}

// Steps 5 and 6 of the header, over a read that succeeded; `prepared` when a managed run already made the first part of step 5.
async function finish(result, { input, prior, staging, facts, warn, failure, CODES, nothing, prepared = false }) {
  const { spec, pages, entities, webResources, droppedSubareas, solutionCandidates, navIdsLeft, pageBindings, fieldSecurityProfiles, notRoundTripped } = result;
  const lossy = prepared ? null : lossyThenPreserved(result, { input, prior, warn, nothing });
  if (lossy) {
    await staging.abort();
    return lossy;
  }
  const validation = validateAppSpec(spec, { profile: 'plan', reconstructed: true }, facts);
  if (!validation.ok) {
    await staging.abort();
    return failure(CODES.SPEC_INVALID, 'downloaded App Spec failed validation', { details: { errors: validation.errors } });
  }
  for (const w of validation.warnings || []) warn(`WARNING: ${w}\n`);
  const defaulted = spec.directEntryDefaulted || [];
  if (defaulted.length) {
    warn(`WARNING: ${defaulted.length} page(s) declare pageInput but predate directEntry \u2014 defaulted to `
      + `{ "behavior": "emptyState" }: ${defaulted.join(', ')}.\n`
      + '  Review each: change to "selector" if opening the page from the navigation should show a record picker.\n');
  }
  await staging.write(PRIOR_SPEC_PATH, encodeUtf8(JSON.stringify(spec, null, 2)));
  const publication = await staging.publish();
  if (publication.state !== 'published') {
    return failure(CODES.OPERATION_FAILED, `the read was not published (${publication.state})`, { outcome: failureOutcome(publication) });
  }
  return {
    spec: PRIOR_SPEC_PATH, pages: pages.length, entities: entities.length, webResources: webResources.length, droppedSubareas,
    ...(notRoundTripped ? { notRoundTripped } : {}), ...(defaulted.length ? { directEntryDefaulted: defaulted } : {}),
    ...(navIdsLeft && navIdsLeft.length ? { navIdsLeft } : {}), ...(pageBindings ? { pageBindings } : {}),
    ...(solutionCandidates ? { solutionCandidates } : {}), ...(fieldSecurityProfiles ? { fieldSecurityProfiles } : {}),
    publication: { ...publication },
  };
}
