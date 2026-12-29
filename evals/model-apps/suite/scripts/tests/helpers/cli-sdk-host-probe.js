'use strict';
// A process of its own that runs the command line's routes into the engine — a build, then a download (app.read) and a teardown plan
// (app.teardown.plan) — over the fake environment, and records as JSON what each SDK connection the SDK core was asked
// to make was handed, and which of the engine's hosted-only modules the process loaded. cli-sdk-defaults.test.js reads it.
//
// It runs in a process of its own because "loaded" is the module cache of the whole process: a test process that has loaded the
// engine's public entry for another test would say nothing about the command line. The SDK core's exports are getters that cannot be
// redefined, so the core is put back into the module cache as a plain copy whose createDataverseConnection records its options and
// calls the core's own: every later require of the core — the command line's SDK port (scripts/host/node-command-run.js vendoredSdk)
// included — is handed that copy.
const path = require('node:path');
const fs = require('node:fs');

const PLUGIN = path.resolve(__dirname, '../../../../../../plugins/model-apps');
require(path.join(PLUGIN, 'scripts/vendor/cds-maker-sdk.node.cjs'));
const corePath = require.resolve(path.join(PLUGIN, 'scripts/vendor/cds-maker-sdk.core.cjs'));
const core = require(corePath);
let window = null;
const recorded = { download: [], plan: [] };
const copy = {};
for (const key of Object.keys(core)) copy[key] = core[key];
copy.createDataverseConnection = (options) => {
  if (window) recorded[window].push({ host: options !== null && typeof options === 'object' && Object.hasOwn(options, 'host') ? typeof options.host : 'absent' });
  return core.createDataverseConnection(options);
};
require.cache[corePath].exports = copy;

const { createLifecycleOrg } = require('./fake-lifecycle-org.js');
const { createLifecycleHarness, kitchenSinkSpec, appUniqueName } = require('./lifecycle-harness.js');
const { planForTeardown } = require(path.join(PLUGIN, 'scripts/host/app-teardown-plan.js'));
const { requestHttp, requestReading } = require(path.join(PLUGIN, 'scripts/host/request-http.js'));
const { LOCAL_ANSWER_LIMITS } = require(path.join(PLUGIN, 'scripts/host/node-transport.js'));

const HOSTED_ONLY = ['engine/transport/sdk-host.js', 'engine/support/url-parse.js'];
const loaded = () => Object.keys(require.cache)
  .map((file) => path.relative(PLUGIN, file).split(path.sep).join('/'))
  .filter((rel) => HOSTED_ONLY.includes(rel));

async function main() {
  const root = fs.mkdtempSync(path.join(process.argv[2], 'cli-sdk-host-'));
  try {
    const org = createLifecycleOrg({});
    const harness = createLifecycleHarness(org, path.join(root, 'env'));
    const spec = kitchenSinkSpec();
    const built = await harness.build(spec);
    if (!(built.result && built.result.ok)) throw new Error(`the app is not built: ${JSON.stringify(built.result)}`);
    window = 'download';
    const done = await harness.download(appUniqueName(spec), path.join(root, 'download'));
    window = 'plan';
    // The teardown command's plan mode (teardown-model-app.js without --apply) over the fake environment: its own socket stood in
    // for as ambient-reach.test.js does, so the plan is the command line's run of app.teardown.plan and nothing else.
    const transport = { request: org.request, getToken: () => 'probe-token', sleep: async () => {} };
    const socket = { http: requestHttp(transport), reading: requestReading(transport, { answerLimits: LOCAL_ANSWER_LIMITS }) };
    const [planOk] = await planForTeardown({ env: org.origin, spec, workspaceDir: harness.workspaceDir, log: () => {}, cliEmit: () => () => {}, socket });
    window = null;
    // Keep the measurement separate from any output by the command or its native helpers.
    fs.writeFileSync(process.argv[3], `${JSON.stringify({
      downloaded: Boolean(done.emitted && done.emitted.ok),
      planned: planOk,
      connections: recorded,
      loaded: loaded(),
    })}\n`, { flag: 'wx' });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(`${error && error.stack ? error.stack : error}\n`);
  process.exitCode = 1;
});
