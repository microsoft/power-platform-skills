'use strict';
// A `node --require` preload for the recovery command pins (helpers/configuration-recovery-pins.js): it puts the org a faulted build
// left (helpers/fake-config-org.js) back in this process and swaps the az-token HTTP client (host/sdk-http-client.js, read by the
// command at use) for one over it, so the command reads the rows the build wrote with no sign-in. At exit it writes every request the
// command sent to RECOVERY_PIN_REQUESTS as JSON lines [method, path, status, body sha-256 or null].
//   RECOVERY_PIN_ORG = the file of the org's snapshot: { solutionId, sets: [[set, [[id, row], ...]], ...] }
// It loads before helpers/fs-effects-preload.js, so the write of its own record is not a write of the command's.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-http-client.js'));
const { createConfigOrg } = require(path.join(__dirname, 'fake-config-org.js'));

const writeRecord = fs.writeFileSync;
const snapshot = JSON.parse(fs.readFileSync(process.env.RECOVERY_PIN_ORG, 'utf8'));
const org = createConfigOrg({
  tables: [{ logicalName: 'contact', attributes: ['emailaddress1', 'lastname'] }],
  solution: { uniqueName: 'ContosoSol', version: '1.0.0.0', prefix: 'contoso', id: snapshot.solutionId },
});
for (const [set, rows] of snapshot.sets) {
  const into = org.sets.get(set);
  into.clear();
  for (const [id, row] of rows) into.set(id, row);
}

const realCreate = http.createAzHttpClient;
http.createAzHttpClient = (env, deps = {}) => realCreate(env, {
  ...deps, getToken: () => 'test-token-0123456789abcdef', sleep: async () => {}, request: (req) => org.request(req),
});

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
process.on('exit', () => {
  if (!process.env.RECOVERY_PIN_REQUESTS) return;
  writeRecord(process.env.RECOVERY_PIN_REQUESTS, org.requests
    .map((r) => JSON.stringify([r.method, r.path, r.status, r.body === undefined || r.body === null ? null : sha(JSON.stringify(r.body))])).join('\n'));
});
