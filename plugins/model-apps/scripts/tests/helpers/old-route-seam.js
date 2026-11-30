'use strict';
// TEST CODE: how a test puts the build command on the old build host (helpers/old-route-host.js), the earlier construction the product no
// longer has. The product chooses its host from the invocation alone (host/build-host-select.js buildHostOf: the engine host for an
// apply, the plan host for a plan or a preview) and reads no setting, so the seam is installed where the build entry imports that choice:
// a loadCli of build-model-app.js is given `oldRouteSeam(reason)` as a `requires` entry, and a child that runs the command line is given
// SEAM_PRELOAD in its own argv. Either way the entry's buildHostOf answers the old host for every invocation, and the entry hands that
// host its own edges because the host says it is a seam (build-model-app.js seamEdges). Nothing else is replaced: auth, the transport,
// the answers and the options are the command's.
//
// Each use names WHY the test cannot run on the engine host yet (its first failure there): the list of files that use the seam is
// shrink-only (architecture-baselines/one-route.json, group seamUsers; scripts/tests/architecture-one-route.test.js), so a file moves
// off it when it passes on the engine host, and no file is added. A file that drives every build of its own over the seam calls
// `useOldRouteSeam(reason)` once at its top: the command harnesses (build-command-harness.js, build-command-capture.js,
// configuration-command.js, reach-cli.js) then default to the seam for that file, which runs in a process of its own under `node --test`.
const path = require('node:path');

const reasonOf = (reason) => {
  if (typeof reason !== 'string' || reason.trim().length < 12) throw new Error('the old route seam is used only with the reason the test cannot run on the engine host yet');
  return reason;
};

// The seam's host, loaded on first use so that a file that never builds on it never loads it.
const oldRouteHost = () => require('./old-route-host.js').ambientBuildHost;

// The seam's host choice over the module's own: an invocation that names no host gets the seam's host whatever it is (a plan, a preview
// and an apply alike, as this construction always took them); one that names a host (a test's engine fixture) is answered by the
// product's own rule, so a look-alike is still refused and the engine host still runs an apply only.
const seamBuildHostOf = (select) => (input, hosts) => (Object.prototype.hasOwnProperty.call(input, 'host') ? select.buildHostOf(input, hosts) : oldRouteHost());

// The host choice module as the build entry requires it (`./host/build-host-select.js`), every export its own and `buildHostOf` the seam's.
function seamSelector() {
  const select = require('../../host/build-host-select.js');
  return { ...select, buildHostOf: seamBuildHostOf(select) };
}

// The `requires` a loadCli of build-model-app.js is given to run one build on the seam.
const oldRouteSeam = (reason) => (reasonOf(reason), { './host/build-host-select.js': seamSelector() });

// A file-wide opt-in: every build the command harnesses run in this test file defaults to the seam.
let fileReason = null;
function useOldRouteSeam(reason) {
  fileReason = reasonOf(reason);
}
const seamInUse = () => fileReason !== null;
// The requires a harness adds for a build of this file: the seam's when the file opted in (or the caller asks for it), else none.
const seamRequires = (on = seamInUse()) => (on ? oldRouteSeam(fileReason || 'the caller put this build on the old route seam') : {});

// The `--require` preload a child that runs the build command line is given to run it on the seam (old-route-seam-preload.js).
const SEAM_PRELOAD = path.join(__dirname, 'old-route-seam-preload.js');

module.exports = { oldRouteHost, seamBuildHostOf, seamSelector, oldRouteSeam, useOldRouteSeam, seamInUse, seamRequires, SEAM_PRELOAD };