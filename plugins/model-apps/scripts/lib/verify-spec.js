'use strict';
// The Node binding of the verify pass: the rules are engine/verify/verify-spec.js and its family modules (engine/verify/*-checks.js),
// made here once over the Node host's own modules. Reconcile an App Spec against a DEPLOYED app: `verifySpec(spec, read, opts)` returns
// { ok, checks:[{kind,name,present,detail}], missing:[…] } (and `unverified` / `environmentSkipped` / `phaseSkipped` when not empty).
// Read-only: `read` supplies every server lookup and the pass sends nothing else.
//
// What the host hands the rules, with the moment each is read, as the pass read them before the cut:
//   pageRefs.extractNavTargets, strayPageRefs  pageref-resolver.js's, taken when this module loads;
//   webResources.contentState                  web-resource-content.js's webResourceContentState, taken when this module loads;
//   aiSettings.proveAppOverride                ai-app-settings.js's, taken when this module loads;
//   loadStableViewIdentity()                   creates-stable-build.js's stableViewIdentityFor, required where a pass first needs it
//                                              (only a spec with stable create identities), as before.
// Each function is handed as an arrow over the one loaded here: the rules' port set calls a port with the host object as its
// receiver (engine/support/required-ports.js), and the pass called its own imports with none.

const { createVerifySpec } = require('../../engine/verify/verify-spec.js');
const { liveNavEntries } = require('../../engine/features/app/sitemap-pages.js');
const { hasElement, subareaHasDashboard, subareaDashboardHasLauncher, subareaHasGenPage, appShellReferencesPage } = require('../../engine/verify/app-shell.js');
const { layoutColumnNames, parseFetchXml } = require('../../engine/verify/view-xml.js');
const { notesHostInspector } = require('../../engine/verify/form-topology.js');
const { webResourceContentState } = require('../host/web-resource-content.js');
const { extractNavTargets, strayPageRefs } = require('../host/pageref-resolver.js');
const { proveAppOverride } = require('./ai-app-settings.js');

const { verifySpec } = createVerifySpec({
  pageRefs: {
    extractNavTargets: (...args) => extractNavTargets(...args),
    strayPageRefs: (...args) => strayPageRefs(...args),
  },
  webResources: { contentState: (...args) => webResourceContentState(...args) },
  aiSettings: { proveAppOverride: (...args) => proveAppOverride(...args) },
  loadStableViewIdentity: () => require('./creates-stable-build.js').stableViewIdentityFor,
});

module.exports = { verifySpec, hasElement, subareaHasDashboard, subareaDashboardHasLauncher, liveNavEntries, subareaHasGenPage, appShellReferencesPage, layoutColumnNames, parseFetchXml, notesHostInspector };
