'use strict';
// A caller of the Node engine host's app.build (host/engine-node-host.js createNodeEngine), run as the entry of a route-oracle run
// (helpers/route-oracle-recorder.js runEntry) in place of the build command: it reads the App Spec beside it, sends ONE request
// `{ op: 'app.build', input: { spec, env, workspaceDir, options } }` and prints the envelope, so a pin compares what a direct request
// sends and writes with what the command sends and writes for the same app.
//
// Its one argument is a JSON object:
//   env        the environment the request names
//   workspace  the request's workspaceDir as given (a relative one is the working folder's, as the command's --workspace is); absent,
//              the command's default (`.maker-workspace` beside the spec)
//   options    the request's options (default `{ apply: true }`)
//   supplied   a token for a token source of the caller's own (host option `tokens`), handed out by a fake Azure CLI that is never
//              the machine's: every request it signs carries this token. Absent, the host's default source (the Azure CLI) signs.
//   ports      names of host ports (`legacy`, `environment`, `files`, `journal`) the caller hands as empty objects: each adds nothing to the
//              host's defaults, so the build runs as it does without them, but the host is no longer composed of its own defaults alone.
const fs = require('node:fs');
const path = require('node:path');

const args = JSON.parse(process.argv[2] || '{}');

const { createNodeEngine } = require('../../../../../../plugins/model-apps/scripts/host/engine-node-host.js');

function suppliedSource(token) {
  const { createAzTokenSource } = require('../../../../../../plugins/model-apps/scripts/host/node/engine-node-tokens.js');
  return createAzTokenSource({
    env: { AZURE_CONFIG_DIR: path.join('caller', 'azure') },
    readFile: () => JSON.stringify({ subscriptions: [{ isDefault: true, tenantId: 'tenant-caller', user: { name: 'caller@contoso.com', type: 'user' } }] }),
    exec: () => `${token}\n`,
  });
}

(async () => {
  const spec = JSON.parse(fs.readFileSync(path.resolve('app-spec.json'), 'utf8'));
  const workspaceDir = args.workspace !== undefined ? path.resolve(args.workspace) : path.join(path.dirname(path.resolve('app-spec.json')), '.maker-workspace');
  const ports = Object.fromEntries((args.ports || []).map((name) => [name, {}]));
  const engine = createNodeEngine({ env: process.env, defaults: true, ...ports, ...(args.supplied ? { tokens: suppliedSource(args.supplied) } : {}) });
  const envelope = await engine.run({ op: 'app.build', input: { spec, env: args.env, workspaceDir, options: args.options || { apply: true } } });
  process.stdout.write(`${JSON.stringify(envelope)}\n`);
  process.exitCode = envelope.ok ? 0 : 1;
})();
