'use strict';
// TEST CODE: the build command's module as a test that drives `buildModelApp` directly takes it. The product's buildModelApp has no
// default runner — its host hands one in (build-model-app.js runBuildCommand, `built.runBuild`) — so a test that calls it with no
// `runBuild` of its own is given the build body's two-argument entry here (host/sdk-build.js runSdkBuild), the runner these tests were
// written against. A test that names its own `runBuild` keeps it. Every other export is the module's own.
const product = require('../../../../../../plugins/model-apps/scripts/build-model-app.js');
const { runSdkBuild } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');

// The runner is found with `in`, never by reading the deps, and the deps stay the prototype of what is handed on: a test that hands
// deps which throw on any read (to prove a refusal comes before any dependency is touched) still sees every read the build makes.
const withRunner = (deps) => {
  const given = deps || {};
  const runBuild = ('runBuild' in given && given.runBuild) || runSdkBuild;
  return Object.setPrototypeOf({ ...given, runBuild }, given);
};

// The same over a module the test required itself: a test that requires the command by name (`require('../build-model-app.js')`) is
// one the capability ledger sees driving that script (helpers/capability-ledger.js mentionsScript), which a require of this helper is not.
const withDefaultRunner = (command) => ({ ...command, buildModelApp: (spec, opts, deps) => command.buildModelApp(spec, opts, withRunner(deps)) });

module.exports = { ...withDefaultRunner(product), withDefaultRunner };
