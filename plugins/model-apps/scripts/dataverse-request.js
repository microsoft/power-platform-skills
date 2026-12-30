#!/usr/bin/env node

// General-purpose Dataverse OData Web API wrapper with built-in auth + retry. Use this as an escape hatch when a
// higher-level operation script (provision-entities.js / provision-solution.js) does not cover what you need.
//
// Usage:
//   node dataverse-request.js <envUrl> <method> <apiPath> [--body <json|@path>] [--include-headers]
//
// Arguments:
//   envUrl   - Dataverse environment URL (https://org.crm.dynamics.com)
//   method   - GET | POST | PATCH | DELETE
//   apiPath  - Path after /api/data/v9.2/ (e.g. "EntityDefinitions(LogicalName='account')"). A path
//              that would leave that root is refused before a token is read; a '..' segment counts
//              whether written plainly, percent-encoded or joined by an encoded slash (%2F, %5C).
//
// Options:
//   --body <json|@path>   Inline JSON or @filepath to a JSON file
//   --include-headers     Include response headers (useful for OData-EntityId on POST)
//   --timeout <ms>        Override default 60s timeout
//
// Output (stdout, JSON):
//   { "status": 200, "data": { ... } }
//   With --include-headers: { "status": 200, "data": { ... }, "headers": { ... } }
//
// Exit codes:
//   0 - Request completed (check status field for HTTP result)
//   1 - Fatal error (no token, invalid args, network failure after retries), or a POST (but AddSolutionComponent) whose answer was lost, cut off
//       or a 5xx other than a proved deadlock's 500 (resent while attempts remain): not resent; stderr says "POST outcome unknown" + a read that settles it, or that no single read can

const { dataverseRequest, socketForBody, parseArgs, validateFlags, readJsonArg } = require('./host/dataverse-auth');
const { makeWritesBlocking, composedValue } = require('./host/output-redaction.js');
const { nodeTransport } = require('./host/node-transport.js');
const { createNodeEngine } = require('./host/engine-node-core.js');
const { createNodeEnvironment } = require('./host/node/environment.js');

// The dataverse.request operation (engine/operations/dataverse-request.js) holds every rule of the request - the bound environment,
// the method, the path under the Web API root, the body, the timeout, and the tokens taken out of what it answers. This is its
// environment port on this host: dataverseRequest with the Azure CLI token and its retries, on the socket socketForBody picks for the
// request (a GET or DELETE with a body goes unframed on the built-in socket, as it always did).
const environmentOf = (envUrl) => createNodeEnvironment({
  origin: envUrl,
  send: (method, path, body, opts) => dataverseRequest(envUrl, method, path, body, { ...socketForBody(method, body, nodeTransport(envUrl)), ...opts }),
});

async function main() {
  const argv = process.argv.slice(2);
  const { positional, flags } = parseArgs(argv);
  const USAGE = 'Usage: node dataverse-request.js <envUrl> <method> <apiPath> [--body <json|@path>] [--include-headers] [--timeout <ms>]';
  // `--include-headers` is a genuine boolean switch; --body and --timeout both carry values.
  const flagError = validateFlags(argv, { known: ['body', 'include-headers', 'timeout'], needValue: ['body', 'timeout'],
    hints: { timeout: 'a positive millisecond value (for example, --timeout 60000)' } });
  if (flagError) {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`\u2717 ${flagError}\n${USAGE}\n`);
    process.exit(1);
  }
  if (positional.length < 3) {
    process.stderr.write(USAGE + '\n');
    process.exit(1);
  }

  const [envUrl, methodRaw, apiPath] = positional;
  const method = methodRaw.toUpperCase();
  const body = flags.body !== undefined ? readJsonArg(flags.body) : null;
  const includeHeaders = flags['include-headers'] === true;
  let timeout = undefined;
  if (flags.timeout !== undefined) {
    const parsed = Number(flags.timeout);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      makeWritesBlocking(process.stdout, process.stderr);
      process.stderr.write(`--timeout must be a positive number (got "${flags.timeout}")\n`);
      process.exit(1);
    }
    timeout = parsed;
  }

  try {
    // Typing DELETE on the command line is its confirmation: the operation sends one only when it is confirmed.
    const input = { env: envUrl, method, path: apiPath, body, includeHeaders, timeout, confirm: method === 'DELETE' };
    const engine = createNodeEngine({ env: process.env, capabilities: ['environment'], environment: environmentOf(envUrl) });
    const answer = await engine.run({ op: 'dataverse.request', input });
    // A refusal is the operation's words; a failed request is the error the port threw, kept whole as the envelope's `cause` by the
    // local engine (host/engine-node-core.js), so it prints as it always did.
    if (!answer.ok) throw ('cause' in answer.error ? answer.error.cause : new Error(answer.error.message));
    const res = answer.result;
    // An answer can be megabytes, and the process exits right after printing it: blocking writes put the whole text in the pipe
    // first (on Linux and macOS a pipe's writes are queued, and process.exit does not wait for them - host/output-redaction.js).
    makeWritesBlocking(process.stdout, process.stderr);
    process.stdout.write(JSON.stringify(res, res.status >= 400 ? composedValue : undefined) + '\n'); // an answer is the caller's, byte for byte; a refusal is the service's words, which can quote what it was sent
    process.exit(0);
  } catch (e) {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(e.message + '\n');
    process.exit(1);
  }
}

main();
