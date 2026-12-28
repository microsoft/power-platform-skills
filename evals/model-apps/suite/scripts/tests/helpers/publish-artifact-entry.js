'use strict';
// A publish an SDK caller makes on its own, outside the build and the teardown: the plugin's SDK (scripts/host/maker-sdk.js) over the
// command line's own client (createAzHttpClient on the process transport), in the app folder a build left, publishing the app that
// build saved. Started by the publish route trace (helpers/publish-route-trace.js) as a command line is started:
//   node publish-artifact-entry.js --env <origin> [--plural]
// With --plural it publishes the same app through the plural member (publishArtifacts, one target), as a caller publishing a list does.
// It prints the publish's result as one JSON line and exits 0, or prints the error and exits 1.
const fs = require('node:fs');
const path = require('node:path');
const { layoutOf } = require('./plugin-layout.js');
const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', '..', '..', 'plugins', 'model-apps');
// Where the plugin beside this suite keeps each module (helpers/plugin-layout.js): a release kept them in scripts/lib/ and had no
// process transport, so there the client is made with its own defaults, as that release's command lines made it.
const layout = layoutOf(PLUGIN);
const { createMakerSdk, createNodeWorkspaceStorage } = require(layout.file('scripts/host/maker-sdk.js'));
const { createAzHttpClient } = require(layout.file('scripts/host/sdk-http-client.js'));
const nodeTransport = layout.has('scripts/host/node-transport.js') ? require(layout.file('scripts/host/node-transport.js')).nodeTransport : null;

async function main() {
  const env = process.argv[process.argv.indexOf('--env') + 1];
  const workspaceDir = path.join(process.cwd(), '.maker-workspace');
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(workspaceDir), instanceUrl: env, httpClient: nodeTransport ? createAzHttpClient(env, nodeTransport(env)) : createAzHttpClient(env) });
  await sdk.initWorkspace();
  const app = fs.readdirSync(path.join(workspaceDir, '.metadata', 'apps')).filter((name) => name.endsWith('.meta.json')).sort()[0].slice(0, -'.meta.json'.length);
  const result = process.argv.includes('--plural') ? await sdk.publishArtifacts([{ type: 'app', id: app }]) : await sdk.publishArtifact('app', app);
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

main().then(() => process.exit(0), (error) => {
  process.stdout.write(`${JSON.stringify({ ok: false, name: error && error.name, code: error && error.code, message: error && error.message })}\n`);
  process.exit(1);
});
