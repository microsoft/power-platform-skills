'use strict';
// hydrateSpec as the download calls it: handed the services the command line composes (download-model-app.js nodeReadServices,
// Node's URL parser behind the engine's url port). hydrateSpec takes its parser from its caller and has no default, so a test that
// reconstructs a spec hands it the one a download would.
const { hydrateSpec: hydrateWith } = require('../../../../../../plugins/model-apps/engine/features/app/hydrate-spec.js');
const { nodeReadServices } = require('../../../../../../plugins/model-apps/scripts/download-model-app.js');

const hydrateSpec = (read) => hydrateWith(read, nodeReadServices());

module.exports = { hydrateSpec };
