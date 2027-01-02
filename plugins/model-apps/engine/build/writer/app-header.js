'use strict';
// The app module's definition and its header: description, header text, icon, and the push of the app's copy.
// Moved from host/sdk-build.js unchanged.

// From the engine contract directly: host/app-spec.js re-exports these unchanged and binds host facts only to validateAppSpec.
const { isPlatformIconRef } = require('../../contract/app-spec.js');
const { pushFailed, RESET_WORKSPACE } = require('../../features/tables/entity-provision.js');
const { genPageSubArea } = require('../../features/app/genpage-subarea.js');
const { DASHBOARD_LAUNCHER_URL } = require('../../features/app/sitemap-merge.js');
const { odataLit } = require('../../contract/odata.js');
const {
  appComponentsFor,
  applyAppMainForms,
  explainAppPushWarnings,
  pinDeclaredArtifacts,
} = require('../../managed/app-components.js');
const { pinIntentOf, pinWarningOf, explainUnpinnedComponents } = require('../../features/app/app-pin-recovery.js');
const { ownValue } = require('../../support/own-keys.js');
const { navigationEntryKind } = require('../../contract/app-navigation.js');
const { isAppTextMap, appTextKind, localizedAppText } = require('../../transport/app-header-writes.js');
const { RETRY, refusal } = require('../../transport/retry-policy.js');
// The app module's uniquename (engine/contract/app-unique-name.js: the spec's own, else derived from the publisher prefix and display name). Shared
// with the teardown engine and the standalone managed fence so all three agree on the identity.
const { appUniqueName } = require('../../contract/app-unique-name.js');
const { BuildHalt } = require('./common.js');
const { textStands } = require('./view-defs.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them

// The pages lock (acquireAppPagesLease) lives in host/app-operation-lease.js, beside the build lease that every apply holds outside it; it is
// still exported from this module, where the build and its callers have always found it.

function appDef(spec, result, opts = {}) {
  const sol = spec.solution;
  const uniqueName = appUniqueName(spec);
  // A subarea is an Entity (table) by default, a DashBoard (a built dashboard, by name - the SDK
  // auto-pins its dashboardId as an app component so the nav actually includes it), or a URL.
  const subAreaJson = (s, id) => {
    // Preserve a platform icon path VERBATIM (case-sensitive - an OOB/WebResources path like
    // `/WebResources/.../SitemapIcon/CDSEntity` breaks if lower-cased); lower-case only a BARE local
    // web-resource NAME (Dataverse web-resource names are case-insensitive and the icon lookup
    // lower-cases). This is what lets a downloaded app's entity-subarea icon round-trip unchanged.
    const iconVal = s.icon ? (isPlatformIconRef(s.icon) ? s.icon : String(s.icon).toLowerCase()) : undefined;
    const base = { id, title: s.title, ...(iconVal ? { icon: iconVal } : {}) };
    // Carry a VALID `vectorIcon` on ANY subarea - INCLUDING Entity. Live-probed: the vendored SDK
    // serializes `<SubArea Entity="..." ... VectorIcon="/WebResources/<pub>/icons/x.svg">` correctly, and
    // the modern app accepts a path/$webresource VectorIcon on an entity nav entry (the reporter's live
    // app uses one). Previously ALL entity vectorIcons were dropped, silently losing a custom nav icon
    // on every build and breaking the download->build round-trip. We still DROP a BARE Fluent TOKEN on an
    // entity subarea (that specific shape breaks the modern app-designer property pane; validation
    // surfaces it as a warning). Non-entity subareas keep emitting any vectorIcon as before.
    const emitVector = s.vectorIcon && (isPlatformIconRef(s.vectorIcon) || !s.entity);
    const withVector = emitVector ? { ...base, vectorIcon: s.vectorIcon } : base;
    // The kind is decided by the function the navigation check (app-navigation.js) counts entries with, so the
    // page entries left out of a new app's first navigation below are the ones it does not count.
    const kind = navigationEntryKind(s);
    if (kind === 'dashboard') {
      // Read as an OWN entry (engine/support/own-keys.js): a dashboard may be called `constructor` or `__proto__`, and a map a caller hands in - or the
      // `{}` of a result with no dashboards - answers those names with an inherited member, which would pass for a built dashboard's id.
      const dashboardId = ownValue(result.dashboards, s.dashboard);
      if (!dashboardId) throw refusal(`sitemap subarea "${s.title}" references dashboard '${s.dashboard}' which wasn't built \u2014 declare it in dashboards[] and don't skip the dashboards phase`);
      // The designer gives every dashboard entry it creates this launcher Url, recognizes a dashboard
      // entry by it, and the runtime shows the dashboard glyph only for it - without it the entry
      // renders a placeholder icon (AB#6726727). The SDK's from-scratch node omits it.
      return { ...withVector, type: 'DashBoard', dashboardId, dashboardUrl: DASHBOARD_LAUNCHER_URL };
    }
    if (kind === 'page') {
      // An own entry too: a page key is a lowercase slug, so `constructor` is a key a page can have.
      const genPageId = ownValue(result.pages, s.page);
      if (!genPageId) {
        // During the initial app-create (app_early) pages aren't uploaded yet - omit the subarea;
        // the pages phase rewrites the sitemap once the genPageIds exist. A genuinely-missing page
        // (finalize/edit time) still throws.
        if (opts.omitUnbuiltPages) return null;
        throw refusal(`sitemap subarea "${s.title}" references page '${s.page}' which wasn't built \u2014 declare it in pages[] and don't skip the pages phase`);
      }
      return genPageSubArea(withVector, genPageId);
    }
    if (kind === 'url') return { ...withVector, type: 'URL', url: s.url };
    return { ...withVector, type: 'Entity', entity: s.entity && s.entity.toLowerCase() };
  };
  // `appShell` is OPTIONAL to validation (the deploy profile deliberately accepts a spec without
  // one - download and many callers rely on that), but it is NOT optional here: without it there is
  // no sitemap to build. Dereferencing it unguarded produced a bare
  // `Cannot read properties of undefined (reading 'areas')` at this phase, AFTER the solution,
  // tables, columns, views and the generated app icon were already created - a half-built app plus
  // an error naming nothing the author could act on. Fail with the same actionable shape the
  // subarea errors above use.
  if (!spec.appShell || !Array.isArray(spec.appShell.areas)) {
    throw refusal("the spec has no appShell.areas, so the app has no navigation to build \u2014 add appShell: { areas: [ { label, groups: [ { label, subAreas: [ { entity: '<table>', title: '<label>' } ] } ] } ] }");
  }
  const areas = (spec.appShell.areas || []).map((a, ai) => ({ id: `area_${ai}`, title: a.label,
    // Same rule as subAreaJson: preserve a platform icon path VERBATIM (case-sensitive OOB/WebResources
    // path); lower-case only a bare local web-resource NAME. Leaving the area icon unconditionally
    // lower-cased would corrupt a round-tripped OOB area icon (now that validation tolerates it).
    ...(a.icon ? { icon: isPlatformIconRef(a.icon) ? a.icon : String(a.icon).toLowerCase() } : {}),
    ...(a.vectorIcon ? { vectorIcon: a.vectorIcon } : {}),
    groups: (a.groups || []).map((g, gi) => ({ id: `group_${ai}_${gi}`, title: g.label,
      subAreas: (g.subAreas || []).map((s, si) => subAreaJson(s, `sub_${ai}_${gi}_${si}`)).filter(Boolean) })) }));
  return { name: spec.app.name, uniqueName, description: spec.app.description || '', siteMap: { areas },
    // #583: the routing description, only when the spec sets one (see applyAppAiDescription).
    ...(spec.app.aiDescription ? { aiDescription: spec.app.aiDescription } : {}),
    ...(opts.iconWebResourceId ? { iconWebResourceId: opts.iconWebResourceId } : {}),
    components: appComponentsFor(result, opts.mainFormsByTable, { declared: Boolean(spec.app && spec.app.pinDeclaredArtifacts === true) }) };
}

// #583: set the routing description (`app.aiDescription` -> `appmodule.aiappdescription`) on the FETCHED
// artifact of an app that already exists. Returns true when the artifact changed and needs a push.
//
//   * Only when the spec sets one. Absent means "leave the deployed value alone" - the platform can write
//     this text itself - so an omitted field is never written, and never blanked.
//   * Only when it differs from the FETCHED artifact, which is the draft layer
//     (RetrieveUnpublishedMultiple) the SDK's own push compares the header against. So `true` here means
//     exactly "the push will write the header", and a plain rebuild neither pushes nor publishes for
//     nothing. Same rule as the chart description reconcile: read the layer the write targets.
//   * A fetched app carries `aiDescription` only when the row has one, and `updateElement` refuses a
//     path that is not there (PATH_NOT_FOUND). So the key is ADDED at the artifact root when absent and
//     updated when present.
// LIVE-MEASURED: addElement at the root and a push write `aiappdescription` (read back before and after
// publish); a later updateElement and push change it; an unrelated edit and push leave it untouched.
async function applyAppAiDescription(provision, spec, appId) {
  const want = spec.app && spec.app.aiDescription;
  if (typeof want !== 'string' || !want.trim()) return false;
  const current = (await familiesOf(provision).session.getArtifact('app', appId)) || {};
  if (current.aiDescription === want) return false;
  if (current.aiDescription === undefined) await provision.addElement('app', appId, '', { aiDescription: want });
  else await provision.updateElement('app', appId, '/aiDescription', want);
  return true;
}

// The app's display NAME and its tile DESCRIPTION, set on the FETCHED artifact of an app that already exists. They were set when the
// app was created and never again: a rebuild with an edited description reported the app step as done and left the old text. Returns
// the text each edit REPLACED - `{ description: 'Tickets' }`, `{}` when nothing was edited - which is what a refused push puts back
// (pushAppHeader), and which says whether the artifact now needs a push.
//
// The SDK's header push writes only the texts that CHANGED: in ONE PATCH, conditioned on the row's own token, the artifact's `name`, `description` and routing
// description that differ from the header it has just read (no PATCH when none does), and it neither compares nor writes a text REMOVED from the copy
// (cds-maker-sdk 9a0c9f03; pinned against the real bundle in app-header-text-real-bundle.test.js). It used to write the whole copy, the texts an edit had not
// changed included. So these edits ride the push the app already gets (the sitemap rewrite): never a second push from the same fetch, which would race the
// first on its If-Match.
//
//   * Only a non-blank string is written, and only when it differs from the FETCHED artifact (the draft layer the push compares the
//     header against). The two guards a view's and a chart's description already have: a spec that leaves the text out - or carries
//     the "" a download writes, which validateDescription allows for `app.description` alone - says nothing, and writing it would
//     blank text a maker typed.
//   * The unique name is never written. It is the app's identity: appUniqueName takes it from `app.uniqueName` when the spec pins one
//     (a download does) and otherwise derives it from the name, so a spec that renames an app without pinning it names a different
//     app, which the app step creates, rather than renaming this one.
//   * A fetched app always carries both keys (the adapter reads `description` as '' when the row has none), so updateElement has a
//     path to write - unlike the routing description, which is added when the row has none.
//   * A TEXT THAT IS NOT PLAIN is never edited and never sent, and holds nothing else back. Both columns are localizable, and whether a plain write of the
//     base-language text keeps a translation beside it has not been measured against an environment; the adapter hands back one string, so a translation
//     held beside it is invisible here. What this can see is a value that is not a string at all - a text per language, as an LCID map, a list, a number - and
//     that is never sent: not as it is (these are String columns, and a map-shaped PATCH of one is no write the platform defines), and not replaced by a
//     scalar. Its OWN edit is held back and reported as not applied, with the reason (a warning, never a halt); a localized value the spec's text already
//     equals (the unchanged-name, changed-description case) needs no edit and no word. The other text, and the routing description (applyAppHeader), are
//     applied as usual and written alone: that is what the SDK's partial write is for. (While the SDK wrote the whole copy, one text that was not plain held
//     the whole header back, and this said so.)
//   * It is kept off the wire by being kept off the COPY. The SDK decides for itself whether the header is written: when its own comparison read of the
//     header cannot be made (503, 403, a thrown error, an empty 200) it writes EVERY text the copy holds. So the texts the copy holds that are not plain
//     (`held`, answered by applyAppHeader) are taken off it with `removeElement('app', id, '/name')` right before the push (pushAppHeader), and the SDK
//     then neither compares nor writes them - now its documented contract, where it was once an internal (the serializer dropping `undefined`) whose failure,
//     a re-vendor that writes `name: ''`, would blank an app's name; the bundle's behaviour is pinned, and so is that nothing else of the copy changes. Not
//     here, and not earlier: a copy holding an edit that no push follows is refused by the next run (refuseUnpushedAppCopy), and the routing description
//     of a page-backed app is pushed only when it changed.
//   * The client every SDK is made with still refuses a write of a text that is not plain (engine/transport/app-header-writes.js, APP_HEADER_NOT_PLAIN_TEXT, wired in
//     host/maker-sdk.js), whatever the copy holds: the last line of defence for a push of a copy the build did not clean (the page backend's, say).
// name holds at most 100 characters and description 2,000 (validateDescription).
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/appmodule
async function applyAppHeaderText(provision, spec, appId, warn) {
  return (await editAppHeaderText(provision, spec, appId, warn)).replaced;
}

// applyAppHeaderText's work, which also answers `held` - the header's texts that are not plain, `[{ key, have }]` - for applyAppHeader to hand on to the push,
// which takes them off the copy (see applyAppHeaderText), and `texts` in an organization of several languages (see applyAppHeader).
async function editAppHeaderText(provision, spec, appId, warn, languages) {
  const app = (spec && spec.app) || {};
  const current = (await familiesOf(provision).session.getArtifact('app', appId)) || {};
  // Read BEFORE any write: getArtifact can hand back the stored tree itself, which updateElement then changes under `current`.
  const have = { name: current.name, description: current.description };
  const held = ['name', 'description'].filter((key) => typeof have[key] !== 'string').map((key) => ({ key, have: have[key] }));
  const open = ['name', 'description'].some((key) => typeof app[key] === 'string' && app[key].trim() && !textStands(provision.languageCode, app[key], have[key]));
  if (open && typeof languages === 'function') {
    const stored = require('./run-stored-texts.js').storedTextsOf({ provision, opts: { warn, provisionedLanguages: languages } });
    const writer = await stored.textsFor(app.name);
    if (writer) return { replaced: {}, held, texts: () => stored.settleApp(writer, appId, app) };
  }
  const replaced = {};
  for (const key of ['name', 'description']) {
    const want = app[key];
    if (typeof want !== 'string' || !want.trim() || have[key] === want) continue;
    const kept = whyAppTextIsKept(key, have[key], want);
    if (kept !== undefined) {
      if (kept && typeof warn === 'function') warn(`app "${app.name}": its ${key} was not applied: ${kept}`);
      continue;
    }
    await provision.updateElement('app', appId, `/${key}`, want);
    replaced[key] = have[key];
  }
  return { replaced, held };
}

// How a header text that is not plain reads in a warning (isAppTextMap, localizedAppText, appTextKind) is engine/transport/app-header-writes.js's:
// the client refuses a write of such a text in the same words.

// Why an app's name or description (`have`, as fetched) is NOT written over with the spec's text (`want`) - or `undefined` when it is
// plain text, which nothing else holds back: not the other text of the header, plain or not. `''` means the spec asks for nothing the
// header does not already say, so there is nothing to report.
function whyAppTextIsKept(key, have, want) {
  if (typeof have === 'string') return undefined;
  if (isAppTextMap(have)) {
    if (Object.values(have).includes(want)) return '';
    return `it is ${localizedAppText(have)}, and a rebuild does not replace a localized text \u2014 it cannot tell which language the spec's text is for, nor that the other translations would be kept. Change it in Power Apps.`;
  }
  return `the app's ${key} could not be read as plain text (it came back as ${appTextKind(have)}), so a rebuild does not replace it. Change it in Power Apps.`;
}

// Everything of an existing app's header the spec can change: its text and its routing description, applied to one fetched copy so
// that one push writes them all. `text: false` leaves the name and description alone - for an app THIS run created, whose create
// already wrote the spec's (appDef), the compare would be a read the build never made for a new app. Answers
//   changed   whether the artifact now holds any header change, and so needs a push;
//   routing   whether one of them is the routing description - an explicit request that a never-published app's refusal must HALT on;
//   replaced  the text the name / description edits replaced (applyAppHeaderText), for pushAppHeader to put back;
//   held      the texts of the copy that are not plain, `[{ key, have }]`, which pushAppHeader takes off the copy before it pushes it;
//   texts     in an organization of several languages (`languages`: the build's read of them), what pushAppHeader runs after the push. The copy holds the name and
//             description in the language of the signed-in USER, and the push writes them into that one, so there they are no edit of the copy: each is compared
//             and written in the language of the build, beside the others (run-stored-texts.js settleApp). A never-published app takes them, too.
// A text that is not plain holds back its own edit only, with a warning, never a halt: the other text and the routing description are applied as usual
// (see applyAppHeaderText), and the navigation is the app step's own work and goes on.
async function applyAppHeader(provision, spec, appId, { text = true, warn, languages } = {}) {
  const { replaced, held, texts } = text ? await editAppHeaderText(provision, spec, appId, warn, languages) : { replaced: {}, held: [] };
  const routing = await applyAppAiDescription(provision, spec, appId);
  return { changed: routing || Object.keys(replaced).length > 0, routing, replaced, held, ...(texts ? { texts } : {}) };
}

// An app's tile icon is written when the app is created and a rebuild cannot replace it: the appmodule's `webresourceid` is effectively
// write-once, and the SDK's header push - the name, the description, the routing description - does not carry it (pinned in
// app-header-text-real-bundle.test.js). So when the spec NAMES an icon (`app.icon`) that is not the one the app has, the build says so
// instead of letting the app step read as done over an icon that stayed. A spec with no `app.icon` gets the generated default at create
// and is left alone afterwards (a maker may have chosen another), so there is nothing to compare. Read-only and best-effort: a read
// that fails proves nothing, so it says nothing.
async function warnAppIconNotApplied(provision, spec, wantIconId, warn) {
  const app = (spec && spec.app) || {};
  if (!app.icon || !wantIconId || typeof warn !== 'function') return;
  let have;
  try {
    const rows = await familiesOf(provision).records.queryRecords('appmodule', { select: ['webresourceid'], filter: `uniquename eq '${odataLit(appUniqueName(spec))}'`, top: 1 });
    have = rows && rows[0] && rows[0].webresourceid;
  } catch {
    return;
  }
  const same = (a, b) => String(a).replace(/[{}]/g, '').toLowerCase() === String(b).replace(/[{}]/g, '').toLowerCase();
  if (!have || same(have, wantIconId)) return;
  warn(`app "${app.name}": its icon was NOT changed \u2014 the spec's app.icon ('${app.icon}') is not the icon the app has. An app's icon is set when the app is created and a rebuild does not replace it: change it in the app designer, or point app.icon at the web resource the app already uses.`);
}

// #583: halt precisely when the push of an app whose routing description this run changed was refused
// because the app was never PUBLISHED: Dataverse takes no write to a draft appmodule's name, description
// or routing description until it is, and the SDK THROWS APP_DRAFT_HEADER_NOT_WRITABLE (see
// pushAppHeader), naming that state, so no read is needed. Called before requireSuccessfulPush, whose
// generic remedy (re-download and rebuild) reads the same draft and fails the same way.
//
// A 412 (VERSION_CONFLICT) is NOT re-explained, wherever it lands. Before cds-maker-sdk 8930278f the
// header PATCH carried the unpublished-aware read's CONTENT token, which runs one ahead of the row while
// a header change is unpublished, so a header write over such a change (saved in Maker, or by a build
// whose publish did not complete) answered 412 although nothing had changed since the fetch, and this
// halt told the operator to publish first. 8930278f sends the appmodule's ROW token. LIVE-MEASURED with
// the vendored bundle: over another writer's unpublished header change saved BEFORE the fetch, the push
// now saves and keeps that change; when another writer moves the row AFTER the fetch, it still answers
// 412 - where the previous bundle answered 412 to both. So a 412 on the appmodule row is a concurrent
// edit, as one on the sitemap always was, and takes the generic path: the copy holding this run's edits
// is kept (discardUnrecordedEdits), which is what stops a blind re-run from overwriting the other edit.
// Re-explaining it as "publish, then re-run" reset that copy. The row token is pinned against the real
// bundle in app-ai-description-real-bundle.test.js.
//
// Before halting it RESETS the workspace copy to the server's. The refused push left this run's edits in
// it; once the operator publishes, the server moves, and a plain fetch then refuses to discard unpushed
// edits (LOCAL_EDITS_WOULD_BE_LOST) - so "publish, then re-run" would halt again. Measured against the
// vendored bundle. The edits were projected from the spec and the re-run re-applies them, so nothing is
// lost; if the reset itself fails, the halt names the workspace to delete instead.
async function haltOnUnpublishedAppHeader(provision, appId, pushed, name) {
  // pushFailed reads `saved`, then the older SDK spelling `success`, then a bare error - the same reading
  // requireSuccessfulPush applies, so the precise halt fires for either result shape.
  const code = pushFailed(pushed) && pushed.error && pushed.error.code;
  if (code !== 'APP_DRAFT_HEADER_NOT_WRITABLE') return;
  let reset = true;
  try {
    await familiesOf(provision).session.fetchArtifact('app', appId, { overwrite: true });
  } catch {
    reset = false;
  }
  const workspace = reset ? ''
    : ` First reset the workspace, which still holds this run's unpushed copy of the app (a re-run would refuse to overwrite it): ${RESET_WORKSPACE}.`;
  // `retry: NEVER`: publishing the app is the maker's step, and the app's name is in the message.
  throw new BuildHalt(`push app ${name} failed: the app has never been published, and Dataverse refuses a write to its name, description or routing description until it is. Re-downloading reads the same draft and fails the same way: publish the app in Power Apps, then re-run the build.${workspace}`, { phase: 'push', code: 'app-header-unpublished', recoverable: true, cause: pushed.error, retry: RETRY.NEVER });
}

// #583: push an app artifact whose header this run may have changed (the routing description, the app's text). A refusal
// that means "publish first" - thrown or returned - goes through haltOnUnpublishedAppHeader; everything
// else is exactly the plain push (the result is still for requireSuccessfulPush to judge) - except that a
// FAILED push first resets the workspace copy (discardUnrecordedEdits).
//
// `header` is what applyAppHeader answered (or the bare boolean the routing-description callers pass: true says the push
// carries a header change a never-published app's refusal must halt on).
//
// ONE refusal is not a halt: the never-published app's refusal of an edit of its NAME or DESCRIPTION alone. Those edits are
// applied because a rebuild reaches them, and nothing is lost by leaving them unapplied; stopping every other phase for them
// - the navigation this push also writes, and everything after it - was a regression for an app that had always rebuilt. The
// SDK throws APP_DRAFT_HEADER_NOT_WRITABLE before it writes its sitemap, naming that nothing was modified by the call ("Nothing was
// modified by this call", pinned against the real bundle in app-header-text-real-bundle.test.js), and writes the header only when the
// artifact holds one that differs from the row's. So the fetched text is put back on the copy (`header.replaced`) and the push
// is made once more: it now writes the navigation and the rest alone, exactly as a rebuild with no text edit always has, and the build
// says the text was not applied. Not recovered from, because each is a different fact: a routing description in the push (an explicit request
// that cannot be honoured - it halts, as it always did), a 412 (a concurrent edit), any other failure, and a refusal that comes back
// with the header already put back (halted on, never looped on). A header that cannot be put back halts too: pushing a copy that
// still holds the edit would be refused again.
//
// A text of the copy that is not plain (`header.held`) is taken off it first (takeNonPlainTextOffCopy): the SDK writes every text the copy holds when its own comparison read of
// the header cannot be made, and it neither compares nor writes a text that is not on the copy, so it has no text that is not plain to write. That is done here and not when the
// header is edited because this is the one place the build pushes a copy: a copy that is taken from and then not pushed would be left holding an edit (refuseUnpushedAppCopy).
//
// The HTTP client still refuses a write of a text that is not plain, whatever pushes it, and that refusal is not recovered from: a name or description that is not plain text never
// leaves the process (APP_HEADER_NOT_PLAIN_TEXT, engine/transport/app-header-writes.js). This push does not meet it - the text is off the copy - but a push the build does not make through here can: the page
// backend's push of the app, say. It is thrown before the header or the navigation is written, so the generic path below is the right one: the copy, which that push never recorded, is
// reset to the server's, and the typed error is thrown as it is. Its message says a re-run normally succeeds, and `transient: false` keeps the build from running the phase again on its own:
// whether the read answers next time is for that re-run to find out, and a retry of the same push here would hide the one thing the message tells.
async function pushAppHeader(provision, appId, name, header, mainFormsByTable, warn, { mainFormsOnUpdate, declared, onIntent } = {}) {
  const { routing, replaced, held } = header !== null && typeof header === 'object' ? header : { routing: header === true, replaced: {}, held: [] };
  const textKeys = Object.keys(replaced || {});
  const carriesHeader = routing || textKeys.length > 0;
  const attempt = async (first) => {
    try {
      if (first) {
        await applyAppMainForms(provision, appId, mainFormsByTable, { mainFormsOnUpdate });
        if (declared) await pinDeclaredArtifacts(provision, appId, declared);
        await takeNonPlainTextOffCopy(provision, appId, held);
      }
      const client = requestClientOf(provision);
      const pushed = await explainAppPushWarnings(client, await provision.pushArtifact('app', appId), name);
      const readIntent = async () => pinIntentOf(await familiesOf(provision).session.getArtifact('app', appId));
      // What this push asked the server to hold, recorded apart from the header and navigation: the recovery's re-fetch
      // carries neither the Main-form directives nor any explicit pin (engine/features/app/app-pin-recovery.js). It is read only when the
      // pin's answer was lost (APP_PIN_OUTCOME_UNKNOWN) or the SDK warned that components weren't pinned. The
      // copy read here is still the one just pushed: the SDK re-sends nothing and leaves the workspace copy as it was
      // (pinned against the real bundle in tests/app-pin-recovery-build.test.js); a reset of the copy happens only after a
      // FAILED push (discardUnrecordedEdits, below), which this precedes. A read that fails records nothing, and the
      // recovery then stops the build incomplete rather than compare against a guess.
      if (typeof onIntent === 'function' && pinWarningOf(pushed, appId)) {
        try {
          onIntent(await readIntent());
        } catch {
          onIntent(undefined);
        }
      }
      return { pushed: await explainUnpinnedComponents(client, appId, pushed, readIntent) };
    } catch (thrown) {
      return { thrown };
    }
  };
  let outcome = await attempt(true);
  const refusal = outcome.thrown || (pushFailed(outcome.pushed) ? outcome.pushed.error : undefined);
  if (!routing && textKeys.length && refusal && refusal.code === 'APP_DRAFT_HEADER_NOT_WRITABLE' && await putBackAppText(provision, appId, replaced)) {
    outcome = await attempt(false);
    if (!outcome.thrown && !pushFailed(outcome.pushed) && typeof warn === 'function') {
      warn(`app "${name}": its ${textKeys.join(' and ')} ${textKeys.length === 1 ? 'was' : 'were'} not applied: the app was never published; publish it in Power Apps and re-run. Dataverse takes no write to a never-published app's name or description until it is published, so the navigation and the rest of this build went ahead without ${textKeys.length === 1 ? 'it' : 'them'}.`);
    }
  }
  if (outcome.thrown) {
    if (carriesHeader) await haltOnUnpublishedAppHeader(provision, appId, { saved: false, error: outcome.thrown }, name);
    await discardUnrecordedEdits(provision, appId, outcome.thrown, true);
    throw outcome.thrown;
  }
  const pushed = outcome.pushed;
  if (carriesHeader) await haltOnUnpublishedAppHeader(provision, appId, pushed, name);
  if (pushFailed(pushed)) await discardUnrecordedEdits(provision, appId, pushed.error, false);
  else if (header && header.texts) await header.texts();
  return pushed;
}

// Take the texts of the copy that are not plain (applyAppHeader's `held`) off it, right before the push that would offer them to the SDK. The SDK neither compares nor writes a text that is
// not on the copy - even when its own comparison read of the header fails, which makes it write every text the copy holds - so none of them can be in its request. A text with no value is not on
// the copy: there is nothing to take off. A path the copy no longer has is as gone as it needs to be.
async function takeNonPlainTextOffCopy(provision, appId, held) {
  for (const { key, have } of held || []) {
    if (have === undefined) continue;
    try {
      await provision.removeElement('app', appId, `/${key}`);
    } catch (err) {
      if (!err || err.code !== 'PATH_NOT_FOUND') throw err;
    }
  }
}

// Put the text a refused push's edits replaced (applyAppHeaderText's answer) back on the workspace copy, so the next push carries no
// header write. True when every one is back; false when a write failed, which leaves the copy holding an edit the caller must not push.
async function putBackAppText(provision, appId, replaced) {
  try {
    for (const [key, text] of Object.entries(replaced)) await provision.updateElement('app', appId, `/${key}`, text);
    return true;
  } catch {
    return false;
  }
}

// #583: after a push of the app FAILED, reset the workspace copy to the server's. Its edits were never
// recorded, and a copy still holding them hurts the re-run: its plain fetch refuses to discard them
// (LOCAL_EDITS_WOULD_BE_LOST) once the server has moved; the next run that pushes the app refuses such a
// copy outright (refuseUnpushedAppCopy); and applyAppAiDescription would compare against it, so a pending
// routing description read as "already set". The edits are projected from the spec, so the re-run
// re-applies them and nothing is lost. (Only a push that carried a header change used to reset; a failed
// sitemap-only push left the copy holding its edits.)
//
// A concurrent edit is the one failure that KEEPS the copy: a VERSION_CONFLICT, or a returned failure
// with no code at all (the bare 412 requireSuccessfulPush reads the same way). There the remedy is a
// fresh download, and the unrecorded copy is what makes a blind re-run stop instead of overwriting the
// other edit. Best-effort: a reset that fails leaves the copy exactly as it was before this existed.
async function discardUnrecordedEdits(provision, appId, error, thrown) {
  const code = error && error.code;
  if (code === 'VERSION_CONFLICT' || (!thrown && !code)) return;
  try {
    await familiesOf(provision).session.fetchArtifact('app', appId, { overwrite: true });
  } catch { /* see above */ }
}

// #583 review: an app copy an earlier run left holding unpushed edits - a build interrupted between its edit
// and its push, say - goes out with the next push of the app, whatever that run asked for. A plain fetch
// keeps such a copy while the server has not moved, and the SDK serializes every field that differs from
// its stored server copy: a routing description the spec leaves out ("leave the deployed one alone") was
// overwritten with the earlier run's, a wanted one read as already set (so its push skipped the
// unpublished-header halt), and a stale sitemap rewrite was replayed, detaching live pages with no gate. So
// a run that will push the app refuses such a copy before it applies anything.
async function refuseUnpushedAppCopy(provision, appId, name) {
  const listed = (await familiesOf(provision).session.listArtifacts('app')).find((a) => a && a.id === appId);
  if (listed && listed.isDirty) {
    // `retry: NEVER`: the copy stays dirty until the operator resets it, and the app's name is in the message.
    throw new BuildHalt(`app ${name}: the workspace copy holds edits an earlier run did not push (an interrupted build, say), and this run's push of the app would send them too. To reset it, ${RESET_WORKSPACE}, and re-run.`, { phase: 'app-shell', code: 'app-copy-unpushed-edits', recoverable: true, retry: RETRY.NEVER });
  }
}

module.exports = { appDef, applyAppAiDescription, applyAppHeader, applyAppHeaderText, haltOnUnpublishedAppHeader, pushAppHeader, refuseUnpushedAppCopy, warnAppIconNotApplied };
