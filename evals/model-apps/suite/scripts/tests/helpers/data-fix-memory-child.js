'use strict';
// The reference path of the data fix's memory check (data-fix-memory.test.js): one verb of `scripts/data-fix.js` as the command line ran
// it before the data fix was an engine operation — the runner (host/data-fix-runner.js) called directly inside the throwaway SDK
// workspace, with the request read and checked as the entry reads it. The engine is not loaded: this is the path the entry replaced.
// Run under `--require helpers/data-fix-org-preload.js`, so the az client it makes talks to the fake environment.
//
//   node --require data-fix-org-preload.js data-fix-memory-child.js <verb> <json>
//   <json>: { "env": "<origin>", "appDir": "…", "request": "<file>" (plan), "planId": "…", "approve": "…" (apply) }
// Prints the runner's answer as JSON on stdout.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');

const SCRIPTS = path.resolve(PLUGIN_ROOT, 'scripts');
const runner = require(path.join(SCRIPTS, 'host', 'data-fix-runner.js'));
const { withThrowawaySdk } = require(path.join(SCRIPTS, 'host', 'throwaway-sdk.js'));
const { createAzHttpClient } = require(path.join(SCRIPTS, 'host', 'sdk-http-client.js'));
const { nodeTransport } = require(path.join(SCRIPTS, 'host', 'node-transport.js'));

(async () => {
  const [verb, json] = process.argv.slice(2);
  const args = JSON.parse(json);
  const httpClient = createAzHttpClient(args.env, nodeTransport(args.env));
  const result = await withThrowawaySdk({ env: args.env, httpClient, prefix: 'data-fix-' }, async (make) => {
    const base = { origin: args.env, httpClient, makeSdk: (client) => make({ httpClient: client }), appDir: args.appDir };
    if (verb === 'plan') return runner.planDataFix({ ...base, request: runner.checkRequest(JSON.parse(fs.readFileSync(args.request, 'utf8'))) });
    return runner.applyApprovedPlan({ ...base, planId: args.planId, approve: args.approve, options: {} });
  });
  process.stdout.write(JSON.stringify(result));
})().catch((error) => {
  process.stderr.write(String((error && error.stack) || error));
  process.exit(3);
});
