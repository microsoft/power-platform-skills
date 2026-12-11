'use strict';
// Runs the dashboard scenarios (dashboard-vectors.js) on the engine's own dashboard modules inside the bare-V8 realm
// (helpers/hosted-realm.js), each factory handed what a host without Node hands it:
//   recovery workspace  `scratch` the scenarios' memory folder (make / remove, the world's own log of both) and `makerSdk` the
//                       world's maker SDK double, where Node hands in temp-workspace.js, fs.rmSync and host/maker-sdk.js; and the
//                       engine's own approval flag, create reopen words and receipt fact, where Node hands in its library's;
//   plain publication   the engine's own instance of the managed feature contract (managed-contract-hosted.js), its settle wait
//                       on the hosted clock, and a dashboard journal no scenario opens (one that does is a scenario's mistake);
//   declared reconcile  that same contract instance, the recovery workspace above, and a create body and maker SDK no scenario
//                       asks for here (the scenarios reach the reconcile's pure members and its publish only).
// The create reopen takes no ports: its module is handed on as it is.
const { createDashboardRecoveryWorkspace } = require('../../../../../../plugins/model-apps/engine/features/dashboards/dashboard-recovery-workspace.js');
const reopen = require('../../../../../../plugins/model-apps/engine/features/dashboards/dashboard-create-reopen.js');
const plainModule = require('../../../../../../plugins/model-apps/engine/features/dashboards/dashboard-plain-publication.js');
const reconcileModule = require('../../../../../../plugins/model-apps/engine/features/dashboards/dashboard-reconcile.js');
const { hostedContract } = require('./managed-contract-hosted.js');
const cliFailure = require('../../../../../../plugins/model-apps/engine/contract/cli-failure.js');
const bindingFacts = require('../../../../../../plugins/model-apps/engine/managed/binding-facts.js');
const V = require('./dashboard-vectors.js');

const unasked = (what) => () => { throw Object.assign(new Error(`a hosted dashboard scenario never asks for ${what}`), { code: 'PORT_MISSING' }); };

// `parse(text)` → the url-facts of an absolute URL, or null (helpers/node-url-facts.js, handed in by the test through realm-copy).
async function hostedDashboardAnswers(parse) {
  const world = V.dashboardWorld();
  const contract = hostedContract(parse);
  const makerSdk = { load: () => world.maker };
  const recovery = createDashboardRecoveryWorkspace({
    scratch: { make: (prefix) => world.make(prefix), remove: (dir) => world.remove(dir) }, makerSdk, flags: cliFailure, reopen, facts: bindingFacts,
  });
  const plain = { ...plainModule, ...plainModule.createDashboardPlainPublication({ contract, journal: { openDashboardJournal: unasked('a dashboard journal'), declarationOf: unasked('a journal declaration') } }) };
  const reconcile = { ...reconcileModule, ...reconcileModule.createDashboardReconcile({ contract, recovery, expectedCreateBody: unasked('a create body'), reopen, makerSdk }) };
  return V.dashboardAnswers({ recovery, reopen, plain, reconcile }, world);
}

module.exports = { hostedDashboardAnswers };
