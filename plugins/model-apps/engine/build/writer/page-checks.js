'use strict';
// The checks of the app's navigation and of its pages' bindings, made before anything is written and in a plan.
// Moved from host/sdk-build.js unchanged.

// From the engine contract directly: host/app-spec.js re-exports these unchanged and binds host facts only to validateAppSpec.
const { normalizePageSource, FORM_GUID_RE } = require('../../contract/app-spec.js');
const { PHASES } = require('../../support/stages.js');
const { pagesStatingBindings, pagesLeftOutAsDeployed, readBindingTargets, judgeBindingTargets, unconfirmedDeployedText } = require('../../features/pages/page-binding-targets.js');
const { pagesPhaseMissingForEmbeds } = require('../../contract/form-page-embeds.js');
const { savedPageRows } = require('../../managed/app-components.js');
const { navigationHolds, navigationVerdict } = require('../../contract/app-navigation.js');
const { RETRY } = require('../../transport/retry-policy.js');
// The configuration kinds (environment variables, connection references, Custom APIs, duplicate rules) and the solution's version:
// the helper plans, applies and reads them back; the runtime closes over what only the build has (its create port, BuildHalt and
// retry policy, the --authorize keys) so this file calls three methods and keeps no configuration state of its own.
const { hasConfigurationDefinitions } = require('../../contract/configuration-artifacts.js');
// The app module's uniquename (engine/contract/app-unique-name.js: the spec's own, else derived from the publisher prefix and display name). Shared
// with the teardown engine and the standalone managed fence so all three agree on the identity.
const { appUniqueName } = require('../../contract/app-unique-name.js');
const { BuildHalt } = require('./common.js');
const { readPageManifest } = require('./app-artifacts.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them

// True when any sitemap subarea targets a generative page - the app must then be created first
// (app_early) and its sitemap rewritten after the pages phase resolves the genPageIds.
function appHasPageSubareas(spec) {  for (const a of (spec.appShell && spec.appShell.areas) || []) {
    for (const g of a.groups || []) {
      for (const s of g.subAreas || []) if (s && s.page) return true;
    }
  }
  return false;
}

// True when any page declares cross-page navigation. Deterministic from the spec, so planFor can plan
// the single "resolve cross-page navigation" step without runtime state.
function appHasCrossPageNav(spec) {
  return ((spec && spec.pages) || []).some((p) => (p.navigatesTo || []).length > 0);
}

// Whether this run writes the spec's navigation to an app that ALREADY exists - the question the navigation check
// (app-navigation.js) needs answered, because a navigation that is not written leaves the app as it is: nothing for the
// build to say of an empty one. It mirrors the two writers in runSdkBuildPhases, and the test that drives each of them
// pins that it does:
//   * with the pages phase in the run, the pages finalizer writes the whole navigation, page entries included (appDef
//     without `omitUnbuiltPages`) - except in a changed-only re-upload, which skips it;
//   * without it, the app step writes the navigation from the spec, but only for a spec with no page entry: that step has
//     no pages to point such an entry at, and writing the navigation without them would detach every live page, so for a
//     spec with one it writes no navigation at all.
function existingAppSitemapIsWritten(spec, phases, changedOnly) {
  if (phases.includes('pages')) return !(changedOnly && changedOnly.skipSitemapFinalize);
  return !appHasPageSubareas(spec);
}

// Whether this run creates a NEW app's pages BEFORE the app, so that the app's first navigation already holds its page entries - the one
// way a new app whose navigation holds only pages can be built, since Dataverse refuses to CREATE a sitemap with no entry (app-navigation.js).
// It mirrors what runSdkBuildPhases does for such an app, and the tests that drive the engine pin that it does:
//   * the app step and the pages phase are both in the run: the app step leaves the create to the pages phase, which makes the app once
//     the pages exist (`createAppWithPages`);
//   * it is not a changed-only re-upload (`skipSitemapFinalize`), which uploads the changed pages of an app that exists and creates no app;
//   * every page entry names a page of `pages[]` the run builds - a tsx source with a codeFile, the pages phase's `implemented` - because the
//     app's first navigation is made from the pages the run created. Validation's deploy profile, which `--apply` uses, already demands that
//     (a page entry names a declared page, and every page is implemented), so this guards a caller that did not validate.
// Returns { newAppPagesFirst: true }, or { newAppPagesFirst: false, whyNotPagesFirst } - the rule navigationVerdict takes, with the words of
// its refusal.
function pagesFirstRule(spec, phases, changedOnly) {
  if (!phases.includes('app-shell')) return { newAppPagesFirst: false, whyNotPagesFirst: 'this run has no app step' };
  if (!phases.includes('pages')) return { newAppPagesFirst: false, whyNotPagesFirst: 'this run does not have the pages phase, which would create them first' };
  if (changedOnly && changedOnly.skipSitemapFinalize) return { newAppPagesFirst: false, whyNotPagesFirst: 'this run only re-uploads changed pages, and creates no app' };
  const built = new Set((spec.pages || []).filter((p) => {
    const src = normalizePageSource(p);
    return src && src.kind === 'tsx' && src.codeFile;
  }).map((p) => p.key || p.name));
  const unbuilt = navigationHolds(spec).pages.filter((key) => !built.has(key));
  if (unbuilt.length) return { newAppPagesFirst: false, whyNotPagesFirst: `this run builds no page for ${unbuilt.map((key) => `'${key}'`).join(', ')} (a page of pages[] with source.kind 'tsx' and a codeFile)` };
  return { newAppPagesFirst: true };
}

// The dry run's share of the navigation check: say, on the app step's own line, that an apply would stop there, and why.
// The line is marked as a view the build would refuse is (annotateLivePlan): `? unknown` with the reason, and `wouldHalt` so
// the summary counts it among the steps that would stop the build and not among those it could not read. Whether the app
// exists is what the live plan found out on that same line; without a live plan, or when its read failed, it is unknown.
// A navigation the build goes on with but its author should hear of - an app of unknown existence it would refuse if new,
// or an existing app it leaves with no entries - is a warning, not a mark: nothing would stop the build.
function checkNavigationInPlan(plan, spec, { phases, changedOnly, warn }) {
  const item = plan.find((p) => p.key && p.key.kind === 'app');
  if (!item) return;
  const verdict = navigationVerdict(spec, {
    appExists: item.state === 'create' ? false : item.state === 'reuse' ? true : undefined,
    existingAppIsWritten: existingAppSitemapIsWritten(spec, phases, changedOnly),
    ...pagesFirstRule(spec, phases, changedOnly),
    whyUnknown: item.state === 'unknown' ? (item.stateWhy || 'the app could not be read') : 'this dry run did not read the environment',
  });
  if (verdict.outcome === 'refuse') {
    item.state = 'unknown';
    item.stateWhy = `the build would stop before writing anything: ${verdict.message}`;
    item.wouldHalt = true;
  } else if ((verdict.outcome === 'unknown' || verdict.outcome === 'warn') && typeof warn === 'function') {
    warn(`app "${spec.app.name}": ${verdict.message}`);
  }
}

// The dry run's share of the pages-phase rule for form embeds (form-page-embeds.js pagesPhaseMissingForEmbeds): a line after the last forms line,
// `? unknown` with the reason and `wouldHalt`, for a phase set the apply refuses. Any other plan is left as it is.
function checkEmbedsPhaseInPlan(plan, spec, phases) {
  const missing = pagesPhaseMissingForEmbeds(spec, phases);
  if (!missing) return;
  const at = plan.map((p) => p.phase).lastIndexOf('forms') + 1;
  plan.splice(at, 0, { phase: 'forms', label: 'embed generative pages on forms', state: 'unknown', wouldHalt: true,
    stateWhy: `the build would stop before writing anything: ${missing.why}; run it with the pages phase (a full build)` });
}

// The apply's share: before the first write, refuse a navigation Dataverse will refuse. Left to the app step it stopped the
// build there, after the solution, tables, columns, views and forms were written. The verdict comes from the spec alone,
// except for a navigation that depends on whether the app exists - pages only, or no entry at all: fine for an app that
// exists, refused for a new one - which pays for one read of that, the very read the app step makes next. A read that fails
// leaves the answer unknown: the build goes on as it always did and says what it could not check. Halts as the view-filter
// pre-flight does (phase `preflight`, never retried).
// A navigation of pages only, in a run that creates a new app's pages first (pagesFirstRule), builds whichever the answer is, and
// the read is made all the same: so that a build of an app that exists makes exactly the requests it always made. What decides
// whether the pages come first is the app step's own read, right before the create, never this one.
async function checkNavigationBeforeWriting(spec, { provision, phases, changedOnly, warn }) {
  const written = { existingAppIsWritten: existingAppSitemapIsWritten(spec, phases, changedOnly) };
  const rule = { ...written, ...pagesFirstRule(spec, phases, changedOnly) };
  const readsExistence = navigationVerdict(spec, written).outcome === 'unknown';
  let appExists;
  let whyUnknown;
  if (readsExistence) {
    try {
      appExists = !!(await familiesOf(provision).discovery.findArtifact('app', { uniqueName: appUniqueName(spec) }));
    } catch (err) {
      whyUnknown = (err && err.message) || String(err);
    }
  }
  const verdict = navigationVerdict(spec, readsExistence ? { ...rule, appExists, whyUnknown } : rule);
  if (verdict.outcome === 'refuse') {
    // The message quotes the author's own page keys, so it must never be read as one of the texts the CLI retries on (isTransientHalt), and a re-run reads the same spec.
    throw new BuildHalt(`app "${spec.app.name}" cannot be built: ${verdict.message} The build stopped before writing anything.`, { phase: 'preflight', code: verdict.code, recoverable: false, retry: RETRY.NEVER });
  }
  if ((verdict.outcome === 'unknown' || verdict.outcome === 'warn') && typeof warn === 'function') warn(`app "${spec.app.name}": ${verdict.message}`);
}

// A page's bindings are written as the spec states them, and the spec cannot make what they name: a connection reference, which a page calls its connector through by its logical name, or a Custom API. So the
// build reads what the environment has for the names the pages it writes state (engine/features/pages/page-binding-targets.js) and judges it, before it writes anything:
//   - a reference that is there for ANOTHER connector stops the build (phase `preflight`, never retried: a run again reads the same reference). The page would call that connector under this name, with the
//     signed-in user's connection to it, and nothing in the name tells the two apart - so it is refused, and nothing is guessed or made: the author gives the binding the name of the right reference, or states
//     the connector this environment has. Left to the pages phase it would stop after the solution, the tables, the views, the forms and the app were written, as the navigation check used to;
//   - a reference or a Custom API that is not there, a reference that has no connection, an operation a binding calls that the custom connector there does not define, a Custom API of the other kind or bound
//     to another table, and a read that failed are SAID, by name, and the build goes on: the page is written with its binding (a reference made, or given its connection, later makes the page work without a
//     rebuild), and an ordinary read failure says only that the bindings were not checked. A refused throttle wait is still the attempt's budget stop, checked by its runner before any mutation.
// Only a run that has the pages phase writes a binding, and a changed-only run writes the pages it selected and the navigation targets it has to make (pagesStatingBindings). A spec that states none reads nothing.
// `seen` is what the attempt has read of what bindings name (bindingReads); the pages phase's check of a target it makes is given the same one.
async function readPageBindingVerdict(spec, { provision, phases, changedOnly, seen }) {
  if (!phases.includes('pages')) return null;
  return judgePageBindings(provision, pagesStatingBindings(spec, { changedOnly: bindingCheckScope(phases, changedOnly) }), seen);
}

// What a run is told of the pages that are deployed (`changedOnly.deployedKeys`, pagesStatingBindings) is heeded only by a run whose pages phase is its FIRST writer - the changed-only fast apply runs that
// phase alone (engine/build/changed-only/flow.js). A target the run was told of and that the pages phase finds absent is checked there, before it is made (pagesMadeUnchecked); in such a run that is still before
// anything is written, so the refusal says so truly. A run with an earlier phase (the solution, the tables, the app) would have written them by then, so it is not told: it checks every navigation target
// before it writes anything, as every run did before it could be told. A phase this build does not know is taken to come first.
function bindingCheckScope(phases, changedOnly) {
  if (!changedOnly || changedOnly.deployedKeys === undefined) return changedOnly;
  const pagesWriteFirst = phases.every((phase) => PHASES.indexOf(phase) >= PHASES.indexOf('pages'));
  return pagesWriteFirst ? changedOnly : { ...changedOnly, deployedKeys: undefined };
}

// What the environment has for the names `pages` state, judged (engine/features/pages/page-binding-targets.js): null when no page states one, which reads nothing. A name `seen` already holds is not read again.
async function judgePageBindings(provision, pages, seen) {
  if (!pages.length) return null;
  return judgeBindingTargets(pages, await readBindingTargets(provision, pages, seen));
}

// The page-binding findings a run's own configuration step answers for: a DECLARED connection reference or Custom API that is absent,
// or a declared reference with no connection, BEFORE the data-model phase writes it. Warning "create it" about an item the same run is
// about to create misleads, so such a finding is not said; the pages gate (configurationRun.beforePages) then decides on what the run
// observed after its step. Only when the run has the data-model phase and the spec declares items; a finding that also names an
// undeclared item is still said; a connector conflict (a refusal) is never deferred.
function scheduledByConfiguration(spec, phases) {
  if (!phases.includes('data-model') || !hasConfigurationDefinitions(spec)) return () => false;
  const declared = (list, field) => new Set((Array.isArray(list) ? list : []).filter((e) => e && typeof e[field] === 'string').map((e) => e[field].trim().toLowerCase()));
  const references = declared(spec.connectionReferences, 'logicalName');
  const apis = declared(spec.customApis, 'uniqueName');
  const allIn = (finding, names) => Array.isArray(finding.names) && finding.names.length > 0 && finding.names.every((name) => names.has(String(name).trim().toLowerCase()));
  return (finding) => ((finding.kind === 'reference-missing' || finding.kind === 'connection-missing') && allIn(finding, references))
    || (finding.kind === 'api-missing' && allIn(finding, apis));
}

// The apply's answer to a verdict: a conflict stops the build, and all else is said.
function haltOnPageBindingConflicts(verdict, warn, deferred = () => false) {
  if (!verdict) return;
  const refused = verdict.findings.filter((finding) => finding.severity === 'refuse');
  if (refused.length) {
    // The message quotes the author's own page and binding names, so it must never be read as one of the texts the CLI retries on (isTransientHalt); `retry: RETRY.NEVER` marks it outright.
    throw new BuildHalt(
      `${refused.length} connector binding(s) name a connection reference this environment already has for ANOTHER connector: ${refused.map((finding) => finding.text).join('; ')}. The build stopped before writing anything. `
      + 'A page calls a binding through its reference\'s logical name, so each of these pages would call the other connector. Either give the binding the logical name of a reference that is for the right connector '
      + '(create-connection-reference.js makes one), or, if the reference that is here is the one the page should call (a custom connector made separately in each environment has another id in each), set the binding\'s connectorId in the spec to the connector this environment has.',
      { phase: 'preflight', code: 'pages-binding-reference-conflict', recoverable: false, retry: RETRY.NEVER },
    );
  }
  if (typeof warn === 'function') for (const text of [...verdict.unchecked.map((u) => u.text), ...verdict.findings.filter((finding) => !deferred(finding)).map((finding) => finding.text)]) warn(text);
}

async function checkPageBindingsBeforeWriting(spec, { provision, phases, changedOnly, warn, seen }) {
  haltOnPageBindingConflicts(await readPageBindingVerdict(spec, { provision, phases, changedOnly, seen }), warn, scheduledByConfiguration(spec, phases));
}

// A dry run has no pages phase, which is what finds a navigation target absent (reconcilePageIds: the spec's page id, or the manifest's, that the environment still lists). So for each target a
// changed-only run was told is deployed (`changedOnly.deployedKeys`) and would leave unread (pagesLeftOutAsDeployed), the dry run asks the environment, read only, whether the page is still there -
// never taking the record of an earlier apply as proof. Two reads, made only when there is such a target:
//   GET <webresource set>?$select=webresourceid,content&$filter=name eq '<app>_pagemanifest'&$top=1                    the manifest (readPageManifest): each page's key and id
//   GET /uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=uxagentprojectid,name,componentstate&$filter=uxagentprojectid eq <id> or ...
//                                                                                                                    the pages in the SAVED layer, a never-published one included (savedPageRows)
// A target whose page answers to the id the spec or the manifest gives it is there: its binding is left unread, as the apply leaves it. One whose ids answer to no page is absent - the apply
// makes it - and one these reads cannot settle (no id, a read that fails) is not known to be there: both are checked, as if the build will make them, and a read that failed is said. Answers the
// run's `changedOnly` with `deployedKeys` keeping only the targets found.
async function confirmDeployedTargets(spec, { provision, phases, changedOnly, warn }) {
  const scoped = bindingCheckScope(phases, changedOnly);
  const leftOut = pagesLeftOutAsDeployed(spec, scoped);
  if (!leftOut.length) return scoped;
  const found = new Set();
  let unsettled;
  try {
    const { manifest } = await readPageManifest(provision, appUniqueName(spec));
    const manifestIds = new Map(((manifest && manifest.pages) || []).map((entry) => [entry.key, entry.pageId]));
    const specIds = new Map((spec.pages || []).map((page) => [page.key || page.name, page.pageId]));
    const idsOf = new Map(leftOut.map((page) => [page.key, [specIds.get(page.key), manifestIds.get(page.key)].filter((id) => typeof id === 'string' && FORM_GUID_RE.test(id)).map((id) => id.toLowerCase())]));
    const wanted = [...new Set([...idsOf.values()].flat())];
    if (wanted.length && !(requestClientOf(provision) && typeof requestClientOf(provision).get === 'function')) unsettled = 'the pages cannot be read here';
    else if (wanted.length) {
      const rows = await savedPageRows(requestClientOf(provision), wanted, { label: 'the pages recorded as deployed' });
      for (const page of leftOut) if (idsOf.get(page.key).some((id) => rows.has(id))) found.add(page.key);
    }
  } catch (error) {
    unsettled = (error && error.message) || String(error);
  }
  if (unsettled !== undefined && typeof warn === 'function') warn(unconfirmedDeployedText(leftOut, unsettled));
  const unfound = new Set(leftOut.filter((page) => !found.has(page.key)).map((page) => page.key));
  return unfound.size ? { ...scoped, deployedKeys: scoped.deployedKeys.filter((key) => !unfound.has(key)) } : scoped;
}

// The dry run's share: say on the page's own line that an apply would stop there, and why. The line is marked as a view the build would refuse is (annotateLivePlan): `? unknown` with the reason, and `wouldHalt` so
// the summary counts it among the steps that would stop the build. What an apply would only say is said the same way. The pages judged are those an apply judges before it writes anything
// (readPageBindingVerdict) - save a target the run was told is deployed that the dry run does not find in the environment (confirmDeployedTargets): the apply's pages phase makes that one, and
// stops on it (pagesMadeUnchecked), so the plan judges it too.
async function checkPageBindingsInPlan(plan, spec, { provision, phases, changedOnly, warn }) {
  const verdict = await readPageBindingVerdict(spec, { provision, phases, changedOnly: await confirmDeployedTargets(spec, { provision, phases, changedOnly, warn }) });
  if (!verdict) return;
  const refusedBy = new Map();
  for (const finding of verdict.findings.filter((f) => f.severity === 'refuse')) refusedBy.set(finding.page.name, [...(refusedBy.get(finding.page.name) || []), finding.text]);
  for (const [name, texts] of refusedBy) {
    const item = plan.find((p) => p.phase === 'pages' && p.label === `page "${name}"`);
    if (!item) continue;
    item.state = 'unknown';
    item.stateWhy = `the build would stop before writing anything: ${texts.join('; ')}`;
    item.wouldHalt = true;
  }
  if (typeof warn === 'function') for (const text of [...verdict.unchecked.map((u) => u.text), ...verdict.findings.filter((f) => f.severity !== 'refuse').map((f) => f.text)]) warn(text);
}

module.exports = { appHasCrossPageNav, appHasPageSubareas, bindingCheckScope, checkEmbedsPhaseInPlan, checkNavigationBeforeWriting, checkNavigationInPlan, checkPageBindingsBeforeWriting, checkPageBindingsInPlan, existingAppSitemapIsWritten, haltOnPageBindingConflicts, judgePageBindings, pagesFirstRule, scheduledByConfiguration };
