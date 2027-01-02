'use strict'; // @test area=cli layer=entry kind=golden
// Pins the output of the scripts that build, change, move or remove an app (provisioning, build, verify, teardown, download, promotion,
// the smoke evaluation, configuration recovery): their contract, their dry runs and their answer to a refused or missing environment.
// Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
const { cliGoldenSuite } = require('../helpers/cli-goldens-suite.js');
const w = require('../helpers/cli-cases-env-writes.js');

cliGoldenSuite('env-writes-apps', [
  w.provisionSolution, w.provisionEntities, w.addPageToSolution, w.teardownModelApp, w.downloadModelApp, w.planAppPromotion, w.smokeEval,
  w.buildModelApp, w.verifyModelApp, w.configurationRecovery,
].flatMap((f) => f()));
