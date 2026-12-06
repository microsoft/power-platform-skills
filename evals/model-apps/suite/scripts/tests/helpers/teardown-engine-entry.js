'use strict';
// The teardown command line's --apply on the engine route, started as a maker starts the command line (the same arguments and
// working folder) by the route oracle's recorder: the teardown recordings' `source.entry`. It hands teardown-model-app.js
// runOnEngine a socket of its own — an https.Agent the route takes as the command line takes Node's global one — so the run is
// the shipped route's (runEntry with a host), and the recorder answers the engine's Node requests (route-oracle-recorder.js, a
// recording whose scenario module says `route: 'product'`). A throw is emitted as a failed result, as the entry's own guard does.
const https = require('node:https');
const { runOnEngine } = require('../../../../../../plugins/model-apps/scripts/teardown-model-app.js');
const { emitResult } = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');

function enterEngine() {
  return runOnEngine({ agents: { https: new https.Agent({ keepAlive: true }) } }).catch((err) => emitResult(false, err));
}

if (require.main === module) enterEngine();
module.exports = { enterEngine };
