#!/usr/bin/env node
'use strict';
// A route oracle scenario BELOW the command line: the transport gate of the publication barrier, driven with the real
// barrier over the request port.
//
// Why it exists: through teardown's command line the gate never decides. runTeardown asks the barrier whether a table's reset
// may be published (host/sdk-teardown.js `ctx.barrier.allow`) before it builds the publish, and the barrier is filled once,
// from the workspace's managed debt, before the client exists (teardown-model-app.js main → openStandaloneManagedFence). So
// a publish that reaches the gate names only tables the barrier has already allowed, and the gate passes it as it came —
// removing the gate changes nothing a command-line scenario can show. This driver opens the barrier exactly as the entry does
// (the same arguments, the same fence), wraps the same port the entry wraps (host/node-transport.js), and offers it the
// publishes the gate exists to stop, so what it trims, withholds and passes is pinned too.
//
// Usage (as the entry's): node gate-below-entry.js --env <url> --spec @<app-folder>/app-spec.json [--workspace <dir>]
// Prints one JSON line per probe, then what the barrier says it withheld.
const path = require('node:path');

const { parseArgs, readJsonArg } = require('../../../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
const { migrateAppSpec } = require('../../../../../../../../plugins/model-apps/scripts/host/app-spec.js');
const { nodeTransport } = require('../../../../../../../../plugins/model-apps/scripts/host/node-transport.js');
const { openStandaloneManagedFence } = require('../../../../../../../../plugins/model-apps/scripts/host/managed-standalone-fence.js');

const entities = (...tables) => `<importexportxml><entities>${tables.map((t) => `<entity>${t}</entity>`).join('')}</entities></importexportxml>`;
const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8', Accept: 'application/json' };

function probes(env) {
  const api = `${env.replace(/\/+$/, '')}/api/data/v9.0`;
  const post = (url, body, headers = JSON_HEADERS) => ({ method: 'POST', url, headers: { ...headers }, body, includeHeaders: true, timeout: 300000 });
  const publish = (...tables) => post(`${api}/PublishXml`, JSON.stringify({ ParameterXml: entities(...tables) }));
  const boundary = 'batch_0a7c1e00';
  const batch = [
    `--${boundary}`, 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', '',
    `POST ${api}/PublishXml HTTP/1.1`, 'Content-Type: application/json', '', JSON.stringify({ ParameterXml: entities('contoso_task') }),
    `--${boundary}--`, '',
  ].join('\r\n');
  return [
    ['publish-held-and-free', publish('contoso_task', 'contoso_milestone')],
    ['publish-held-only', publish('contoso_task')],
    ['publish-all', post(`${api}/PublishAllXml`, '{}')],
    ['batch-holding-a-publish', post(`${api}/$batch`, batch, { 'Content-Type': `multipart/mixed; boundary=${boundary}`, Accept: 'application/json' })],
    ['publish-unreadable', post(`${api}/PublishXml`, 'not json')],
    ['publish-free-only', publish('contoso_milestone')],
    ['read', { method: 'GET', url: `${api}/solutions?$select=solutionid%2Cuniquename&$filter=uniquename%20eq%20'ContosoOracle'&$top=1`, headers: { Accept: 'application/json' }, includeHeaders: true, timeout: 60000 }],
  ];
}

async function main() {
  const { flags } = parseArgs(process.argv.slice(2));
  const env = flags.env;
  const specPath = path.resolve(String(flags.spec).replace(/^@/, ''));
  const spec = migrateAppSpec(readJsonArg(`@${specPath}`));
  const workspaceDir = flags.workspace || path.join(path.dirname(specPath), '.maker-workspace');
  const { barrier } = openStandaloneManagedFence({ environment: env, workspaceDir, spec });
  const gated = barrier.gateRequest(nodeTransport(env).request);
  for (const [probe, req] of probes(env)) {
    try {
      const answer = await gated(req);
      process.stdout.write(`${JSON.stringify({ probe, status: answer.statusCode, body: String(answer.body) })}\n`);
    } catch (error) {
      process.stdout.write(`${JSON.stringify({ probe, error: { name: error.name, code: error.code, message: String(error.message) } })}\n`);
    }
  }
  process.stdout.write(`${JSON.stringify({ withheld: barrier.withheld() })}\n`);
}

if (require.main === module) main().catch((error) => { process.stderr.write(`${error && error.stack ? error.stack : error}\n`); process.exitCode = 1; });
