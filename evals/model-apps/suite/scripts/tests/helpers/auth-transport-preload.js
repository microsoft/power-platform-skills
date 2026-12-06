'use strict';
// A `node --require` preload that gives the plugin's REAL az-token HttpClient a fake Dataverse (helpers/fake-apps-org.js) while keeping
// HOW the client gets its token: the caller's own `getToken` (the dispatcher's engine cache), or — when the caller gives none — the
// per-process host/dataverse-auth.js getAuthToken, which starts whatever `az` is on PATH (a test puts a fake one there, helpers/fake-pac.js).
// helpers/fake-apps-org-preload.js answers with a fixed token instead, so it cannot show which token a request carried; this one can.
//
// When AUTH_TRANSPORT_LOG names a file, every request is written there as the process exits: { url, bearer } in order, plus
// { exits, crashHandlers }: how many times process.exit was called and how many uncaughtException listeners the process ended with.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const client = require(path.resolve(PLUGIN_ROOT, 'scripts', 'host', 'sdk-http-client.js'));
const { createFakeAppsOrg } = require('./fake-apps-org.js');

const org = createFakeAppsOrg({});
const sent = [];
let exits = 0;

const real = client.createAzHttpClient;
// The scripts destructure `createAzHttpClient` when they load, which is after this preload, so replacing the export here is what they get.
client.createAzHttpClient = (origin, deps = {}) => real(origin, {
  ...deps,
  request: (req) => {
    sent.push({ url: req.url, bearer: String(req.headers.Authorization || '').replace(/^Bearer /, '') });
    return org.request(req);
  },
  sleep: async () => {},
});

const realExit = process.exit;
process.exit = (code) => {
  exits += 1;
  return realExit.call(process, code);
};

if (process.env.AUTH_TRANSPORT_LOG) {
  process.on('exit', () => {
    fs.writeFileSync(process.env.AUTH_TRANSPORT_LOG, JSON.stringify({ sent, exits, crashHandlers: process.listeners('uncaughtException').length }));
  });
}
