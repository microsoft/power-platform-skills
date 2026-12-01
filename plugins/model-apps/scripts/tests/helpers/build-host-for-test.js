'use strict';
// TEST CODE: the build command's module as a test that drives `buildModelApp` directly takes it. The product's buildModelApp has no
// default runner — its host hands one in (build-model-app.js runBuildCommand, `built.runBuild`) — so a test that calls it with no
// `runBuild` of its own is given the build body's two-argument entry here (lib/sdk-build.js runSdkBuild), the runner these tests were
// written against. A test that names its own `runBuild` keeps it. Every other export is the module's own.
const product = require('../../build-model-app.js');
const { runSdkBuild } = require('../../lib/sdk-build.js');

const withRunner = (deps) => ({ ...(deps || {}), runBuild: (deps && deps.runBuild) || runSdkBuild });

// The same over a module the test required itself: a test that requires the command by name (`require('../build-model-app.js')`) is
// one the capability ledger sees driving that script (helpers/capability-ledger.js mentionsScript), which a require of this helper is not.
const withDefaultRunner = (command) => ({ ...command, buildModelApp: (spec, opts, deps) => command.buildModelApp(spec, opts, withRunner(deps)) });

module.exports = { ...withDefaultRunner(product), withDefaultRunner };
