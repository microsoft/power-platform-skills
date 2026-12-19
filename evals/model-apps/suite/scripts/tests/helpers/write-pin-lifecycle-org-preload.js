'use strict';
// A `node --require` preload for the write-script pins (write-scripts-pinned.test.js): it gives the plugin's az-token HTTP client
// (host/sdk-http-client.js) the fake lifecycle environment (fake-lifecycle-org.js), which models tables, columns, relationships and
// records being made — what provision-entities.js --apply sends past its solution, and what the strict configuration org answers
// 501. No token is read and no network is used.
//   WRITE_PIN_LIFECYCLE = JSON options for createLifecycleOrg (e.g. { "baseLanguage": 1033 }); empty for a fresh environment.
//   WRITE_PIN_NO_FRESH_TOKEN = 1: a fresh token cannot be had (the Azure CLI's refresh fails, as after a revoked sign-in), so a 401 is
//                              not sent again.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const path = require('node:path');
const http = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-http-client.js'));
const { createLifecycleOrg } = require(path.join(__dirname, 'fake-lifecycle-org.js'));

const org = createLifecycleOrg(JSON.parse(process.env.WRITE_PIN_LIFECYCLE || '{}'));

const realCreate = http.createAzHttpClient;
http.createAzHttpClient = (env, deps = {}) => realCreate(env, {
  ...deps,
  getToken: (_origin, options) => (process.env.WRITE_PIN_NO_FRESH_TOKEN === '1' && options && options.fresh ? null : 'test-token-0123456789abcdef'),
  sleep: async () => {},
  request: (req) => org.request(req),
});
