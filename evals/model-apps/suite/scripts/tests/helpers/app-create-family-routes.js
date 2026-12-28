'use strict';
// The app create reached by the ways in that are not the command line, as one process each, for helpers/app-create-family-comparison.js:
// the comparison copies this file into each plugin tree it extracts (<tree>/family-tools/), so it loads THAT tree's modules, and runs it
// under helpers/fake-apps-org-preload.js like `apps.js create`. Only the command line keeps a record of an unnamed create; on every route here
// a record (a load of its modules, a file under config/model-apps/app-create) is a difference like any other.
//
//   node app-create-family-routes.js <route>
//   exported-unnamed, exported-named  scripts/apps.js's exported createApp(args), the module loaded by another program (not as the main one)
//   engine-unnamed, engine-named      the app.create operation on a Node engine the caller builds, with the same environment port apps.js builds
//   hosted-unnamed                    the same operation asked of the hosting profile's engine (engine/index.js createEngine)
//   sdk-direct                        the vendored SDK's own create and push of the same app definition, with no operation around it
// It prints what the route answered (or what it threw) as one JSON line; the comparison holds both trees to it byte for byte.
const path = require('node:path');
const { randomBytes, randomUUID } = require('node:crypto');

const PLUGIN = path.resolve(__dirname, '..', 'plugins', 'model-apps');
const at = (...parts) => require(path.join(PLUGIN, ...parts));
const ENV = 'https://contoso.crm.dynamics.com';
const PAGE_A = '0f8fad5b-d9cb-469f-a165-70867728950e';
const PAGE_B = '1f8fad5b-d9cb-469f-a165-70867728950e';
const UNNAMED = { env: ENV, name: 'Account Metrics', solution: 'ContosoCore', pageIds: [PAGE_A, PAGE_B], publish: true };
const NAMED = { ...UNNAMED, uniqueName: 'account_metrics' };

function environmentPort() {
  const { withThrowawaySdk } = at('scripts', 'host', 'throwaway-sdk.js');
  const { nodeTransport } = at('scripts', 'host', 'node-transport.js');
  const { appCreatePorts } = at('scripts', 'host', 'app-create-node.js');
  const takePageBackend = () => at('scripts', 'host', 'genpage-sdk.js').makeGenpageSdk;
  return appCreatePorts(undefined, {}, { withThrowawaySdk, takePageBackend, nodeTransport, randomBytes, randomUUID, writeStderr: (text) => process.stderr.write(text) });
}

async function run(route) {
  if (route === 'exported-unnamed' || route === 'exported-named') {
    return at('scripts', 'apps.js').createApp(route === 'exported-named' ? NAMED : UNNAMED);
  }
  if (route === 'engine-unnamed' || route === 'engine-named') {
    const engine = at('scripts', 'host', 'engine-node-core.js').createNodeEngine({ env: process.env, capabilities: ['environment'], environment: environmentPort() });
    return engine.run({ op: 'app.create', input: route === 'engine-named' ? NAMED : UNNAMED });
  }
  if (route === 'hosted-unnamed') {
    const engine = at('engine', 'index.js').createEngine({ environment: environmentPort() }, { profile: 'hosting', capabilities: ['environment'] });
    return engine.run({ op: 'app.create', input: UNNAMED });
  }
  if (route === 'sdk-direct') {
    const { withThrowawaySdk } = at('scripts', 'host', 'throwaway-sdk.js');
    const { nodeTransport } = at('scripts', 'host', 'node-transport.js');
    const { genPageSubArea } = at('engine', 'features', 'app', 'genpage-subarea.js');
    // The definition engine/features/app/app-create.js appDefinition makes for these two pages, written out: the parent tree does not export it.
    const definition = {
      name: 'Account Metrics',
      uniqueName: 'account_metrics',
      description: '',
      iconWebResourceId: '953b9fac-1e5e-e611-80d6-00155ded156f',
      sitemapId: '2c9d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f',
      published: false,
      siteMap: { areas: [{ id: 'area_0', title: 'Main', groups: [{ id: 'group_0_0', title: 'Pages', subAreas: [
        genPageSubArea({ id: 'sub_0_0_0', title: 'Overview' }, PAGE_A), genPageSubArea({ id: 'sub_0_0_1', title: 'Details' }, PAGE_B),
      ] }] }] },
    };
    return withThrowawaySdk({ env: ENV, clientDeps: nodeTransport(ENV), prefix: 'apps-' }, async (make) => {
      const sdk = make();
      await sdk.initWorkspace();
      const art = await sdk.createArtifact('app', definition);
      return sdk.pushArtifact('app', art.id);
    });
  }
  throw new Error(`unknown route ${route}`);
}

// An Error answers JSON.stringify with {}: its message and code are what a caller reads, so they are kept.
const plain = (key, value) => (value instanceof Error ? { error: value.message, code: value.code } : value);

run(process.argv[2]).then(
  (answer) => { process.stdout.write(`${JSON.stringify(answer, plain)}\n`); },
  (error) => { process.stdout.write(`${JSON.stringify({ threw: String(error && error.message), code: error && error.code })}\n`); process.exitCode = 1; },
);
