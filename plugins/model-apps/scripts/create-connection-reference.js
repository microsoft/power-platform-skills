#!/usr/bin/env node
'use strict';
// Creates - or finds and keeps - a Dataverse connection reference: the environment-portable binding a generative page's
// config.json connectorBindings[].logicalName resolves at run time. The runtime looks the reference up by logical name
// to reach the environment's own connection, so the page travels between environments and the connection stays local.
// See: https://learn.microsoft.com/power-apps/maker/data-platform/create-connection-reference
//
// The run is the engine's connectionReference.create (engine/operations/connection-reference-create.js); this script parses
// the arguments, refuses a usage error, composes the run's Node port (host/connection-reference-create-node.js) and prints.
// The write goes through the vendored SDK and the plugin's configuration helper (host/configuration-artifacts.js), the
// same path the App Spec build takes for `connectionReferences`, never a raw POST:
//   - the logical name is the identity, so a reference that already exists is reused (its display name updated when
//     one is given), never duplicated;
//   - a reference that exists for a DIFFERENT connector is refused before anything is written: its connector cannot
//     change, and a page bound to it would fail only when it calls the connector;
//   - rebinding a reference that is already bound to another connection replaces a working binding, so it is done only
//     with `--authorize connectionReference:<logicalName>:connectionId` (the refusal names the exact token);
//   - with --solution the create is made in that solution (the SDK sends MSCRM.SolutionUniqueName), and a reference
//     that already exists is added to that solution when it is not in it, so it ships with the app's solution;
//   - every write is sent once (host/configuration-transport.js): the HTTP client never sends a create again after a
//     lost answer, which could make a second row, so a lost answer is reported as an unknown outcome to inspect.
//
// Usage:
//   node create-connection-reference.js <envUrl> <logicalName> <connectorId>
//     [--connection-id <connectionId>]   (bind to an existing connection now)
//     [--display-name <name>]
//     [--solution <solutionUniqueName>]
//     [--authorize <token>]              (repeatable; consent to one destructive change the refusal names)
//
// <envUrl> is the environment's https origin, e.g. https://contoso.crm.dynamics.com
// <connectorId> is the API id, e.g. /providers/Microsoft.PowerApps/apis/shared_sharepointonline
//
// Without --connection-id the binding is left as it is - never sent as null: an ALM import fills the target
// environment's connection through deployment settings (ConnectionReferences[].ConnectionId), and an explicit null
// would clear it.
//
// Output: { "ok": true, "connectionReferenceId": "...", "logicalName": "..." } on stdout, exit 0.
// Any failure: exit 1, nothing on stdout, one message on stderr. A refusal by the server keeps the established text
//   Create connection reference <logicalName> failed: HTTP <status> - <the server's error message>
// (only Dataverse's own error.message is quoted, never the SDK's wording around it, which can carry a request URL).
// A write whose answer was lost says so, names the row id the create was sent with, and asks for the environment to be
// checked before the command is run again.

const { parseArgs, validateFlags, emitResult, ensureOk, requireDataverseOrigin } = require('./host/dataverse-auth.js');
// What the run's Node side calls - the throwaway SDK workspace, the default client's factories and the configuration helper - is
// destructured here, when the entry is required, as the script always did: an export replaced afterwards is not the one a run uses, and
// each is called bare (scripts/tests/fixtures/write-scripts-captures.json). The engine loads at the point of use.
const { withThrowawaySdk } = require('./host/throwaway-sdk.js');
const { createAzHttpClient } = require('./host/sdk-http-client.js');
const { nodeTransport } = require('./host/node-transport.js');
const { standaloneClient } = require('./host/standalone-read.js');
const {
  validateConfiguration, readDeploymentBindings, planConfiguration, applyConfiguration, configurationAuthorizationKeys, configurationContext,
} = require('./host/configuration-artifacts.js');
const { configurationSendOnce } = require('./host/configuration-transport.js');
const { makeWritesBlocking } = require('./host/output-redaction.js');

const USAGE = 'Usage: node create-connection-reference.js <envUrl> <logicalName> <connectorId> [--connection-id <id>] [--display-name <name>] [--solution <uniqueName>] [--authorize <token>]';

/**
 * Creates or keeps the connection reference: the engine's connectionReference.create (engine/operations/connection-reference-create.js,
 * its rules in engine/features/configuration/connection-reference-create.js) over this machine's environment port
 * (host/connection-reference-create-node.js), under the command line's `local` profile (full diagnostics).
 *
 * Why what it answers cannot change: a settled failure's text is the operation's failure message, returned as the Error it always
 * was; under 'full' diagnostics a throw is kept as the envelope's `cause` (the thrown value itself), so it is thrown again as it
 * was; and this host gives the engine no token source, so no redaction scope rewrites a result (engine-node-core.js).
 * @param {object} request - { env, logicalName, connectorId, connectionId?, displayName?, solution?, authorized? (Set) }
 * @param {object} [httpClient] - the SDK's HttpClient; the az-token one for `env` when omitted (a test seam)
 * @param {object} [deps] - { creates, fence }: a create port of the caller's own; or injected stable-id functions the helper
 *   builds its own port from (configurationContext's fence). Omitted, the helper's default port: the plain pass-through
 *   (host/creates-passthrough.js)
 * @returns {Promise<object|Error>} the success payload, or the Error to report
 */
async function createConnectionReference({ env, logicalName, connectorId, connectionId, displayName, solution, authorized }, httpClient, deps = {}) {
  // A null optional field is absent: the script read each by its truthiness, and the engine's input refuses null. The consent keys
  // go over as a list: the configuration helper copies the Set it is given (configurationContext), and only a string can match a key.
  const absent = (value) => (value === null ? undefined : value);
  const keys = authorized instanceof Set ? [...authorized].filter((key) => typeof key === 'string') : undefined;
  // No environment and no client of the caller's: the script read the bindings, then made its default client, whose own refusal of
  // the origin ("Invalid Dataverse org URL") the call rejected with. It is made the same way here, before the engine would answer the
  // blank environment as an input error.
  if (!httpClient && (typeof env !== 'string' || env.trim() === '')) {
    const entry = { logicalName, connectorId, ...(displayName ? { name: displayName } : {}) };
    readDeploymentBindings(connectionId ? { ConnectionReferences: [{ LogicalName: logicalName, ConnectionId: connectionId }] } : undefined, { connectionReferences: [entry] });
    commandClient(env);
  }
  const { connectionReferencePorts } = require('./host/connection-reference-create-node.js');
  const { createNodeEngine } = require('./host/engine-node-core.js');
  const engine = createNodeEngine({ env: process.env, capabilities: ['environment'], environment: connectionReferencePorts(httpClient, deps, {
    makeClient: commandClient, ensureOk, withThrowawaySdk, readDeploymentBindings, configurationContext, planConfiguration, applyConfiguration,
  }) });
  const answer = await engine.run({
    op: 'connectionReference.create',
    input: { env, logicalName, connectorId, connectionId: absent(connectionId), displayName: absent(displayName), solution: absent(solution), authorized: keys },
  });
  if (answer.ok) return answer.result;
  if ('cause' in answer.error) throw answer.error.cause;
  return new Error(answer.error.message);
}

// The az-token client with every configuration write sent once (the client's retry loop would re-send a create whose answer was
// lost), made here through the read session (host/standalone-read.js) from the factories this entry captured when it was required.
function commandClient(env) {
  return standaloneClient({ createAzHttpClient, nodeTransport }, env, { sendOnce: configurationSendOnce });
}

function usageError(message) {
  makeWritesBlocking(process.stdout, process.stderr);
  process.stderr.write(`\u2717 ${message}\n${USAGE}\n`);
  process.exit(1);
}

// parseArgs keeps only the last value of a repeated flag, so the --authorize tokens are read from argv
// (`--authorize <token>` or `--authorize=<token>`), as build-model-app.js reads its own.
function authorizeTokens(argv) {
  const raw = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--authorize') { raw.push(argv[i + 1]); i += 1; } else if (typeof argv[i] === 'string' && argv[i].startsWith('--authorize=')) raw.push(argv[i].slice('--authorize='.length));
  }
  return raw;
}

async function main() {
  const argv = process.argv.slice(2);
  const { positional, flags } = parseArgs(argv);
  const flagError = validateFlags(argv, {
    known: ['connection-id', 'display-name', 'solution', 'authorize'],
    needValue: ['connection-id', 'display-name', 'solution', 'authorize'],
  });
  if (flagError) usageError(flagError);
  if (positional.length < 3) {
    process.stderr.write(USAGE + '\n');
    process.exit(1);
  }
  const [envArg, logicalName, connectorId] = positional;
  let env;
  try {
    env = requireDataverseOrigin(envArg);
  } catch (err) {
    usageError(err.message);
  }
  // The same rules the App Spec's `connectionReferences` are held to: a logical name Dataverse accepts and a connector
  // API id, checked before any workspace is made or request sent.
  const entry = { logicalName, connectorId, ...(flags['display-name'] ? { name: flags['display-name'] } : {}) };
  const { errors } = validateConfiguration({ connectionReferences: [entry] });
  if (errors.length) usageError(errors.map((e) => e.replace(/^connectionReferences\[0\][.:]\s*/, '')).join('; '));
  // A token must name this reference and a field a plan can ask for; anything else would consent to nothing.
  const { keys, problems, unclaimed } = configurationAuthorizationKeys(authorizeTokens(argv), { connectionReferences: [entry] });
  const wrong = [...problems.map((p) => p.token), ...unclaimed];
  if (wrong.length) usageError(`--authorize: ${wrong.map((t) => `'${t}'`).join(', ')} is not a token for connection reference ${logicalName} (connectionReference:${logicalName}:connectionId)`);

  // emitResult() ends the process, so the outcome is settled first and emitted outside the try: an exit inside it would
  // be caught as a failure of the write.
  let outcome;
  try {
    outcome = await createConnectionReference({
      env, logicalName, connectorId, connectionId: flags['connection-id'], displayName: flags['display-name'], solution: flags.solution, authorized: keys,
    });
  } catch (err) {
    // The helper reports what it knows by value; a throw here is unexpected, and its own text can quote a URL.
    outcome = new Error(`Create connection reference ${logicalName} failed (${err && typeof err.code === 'string' ? err.code : 'UNEXPECTED_ERROR'}). Check the environment for connection reference ${logicalName} before running this again.`);
  }
  if (outcome instanceof Error) emitResult(false, outcome);
  else emitResult(true, outcome);
}

module.exports = { main, createConnectionReference };

// Only run when invoked directly as a CLI; requiring the module (e.g. from tests) must not execute main() and its exits.
if (require.main === module) {
  main().catch((err) => {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`Error: ${err.message}\n`);
    process.exit(1);
  });
}
