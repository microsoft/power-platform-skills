'use strict';
// A `node --require` preload for write-scripts-pinned.test.js's recorder probe, loaded by the recorder as the case's own fake:
// `auth.makeRequest` answers without a socket, and `auth.dataverseRequest` delegates to `auth.makeRequest` (read from the module
// at call time, so the recorder's wrapper is the one called) after an await — the two ways a request reaches makeRequest one
// layer down.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const path = require('node:path');
const auth = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'dataverse-auth.js'));

auth.makeRequest = async () => ({ statusCode: 200, headers: {}, body: '{}' });
auth.dataverseRequest = async (envUrl, method, apiPath) => {
  await new Promise((resolve) => setTimeout(resolve, 5));
  return auth.makeRequest({ method, url: `${envUrl}/api/data/v9.2/${apiPath}`, headers: {} });
};
