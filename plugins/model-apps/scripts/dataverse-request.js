#!/usr/bin/env node

// General-purpose Dataverse OData Web API wrapper with built-in auth + retry.
// Use this as an escape hatch when a higher-level operation script
// (provision-entities.js / provision-solution.js) does not cover what you need.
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
//   1 - Fatal error (no token, invalid args, network failure after retries)
//
// The request's guards — a Dataverse environment origin, a path that stays under the Web API root — are the dataverse.request
// operation's (engine/operations/dataverse-request.js), so every host that runs it keeps them. This is its command line: the
// arguments, the environment port over this host's transport (the Azure CLI token, the retries and scrubbing every token out of a
// failure: lib/dataverse-auth.js dataverseRequest, which checks the origin and the path again itself), and the printing.

const { dataverseRequest, socketForBody, parseArgs, validateFlags, readJsonArg } = require('./lib/dataverse-auth');
const { makeWritesBlocking } = require('./lib/output-redaction.js');
const { nodeTransport } = require('./host/node-transport.js');
const { createNodeEngine } = require('./host/engine-node-core.js');

// The operation's environment port on this host. `envUrl` is the caller's text, handed to the transport as it always was: the
// operation has refused anything that is not a Dataverse origin before this is called.
// The answer is handed on as the JSON this command line prints, parsed back: the engine hands back plain data only (redaction.js
// scrub), and printing is a JSON.stringify of it anyway, so stdout is the same text — a value JSON leaves out (a function, an
// undefined field) is left out here too, and one it cannot write (a cycle, a bigint) throws here, ending in the same stderr line and
// exit 1 the print's throw did.
function nodeEnvironment(envUrl) {
  return {
    request: async ({ method, path, body, includeHeaders, timeout }) => {
      const res = await dataverseRequest(envUrl, method, path, body, { ...socketForBody(method, body, nodeTransport(envUrl)), includeHeaders, timeout });
      return res === undefined ? res : JSON.parse(JSON.stringify(res));
    },
  };
}

// The operation's answer, or the error the script printed before it ran through the engine: a refusal's text, or what the transport
// threw (the local engine keeps a thrown error whole as the envelope's `cause`, and gives no token source, so no redaction scope
// rewrites either — host/engine-node-core.js).
async function send(input) {
  const engine = createNodeEngine({ env: process.env, capabilities: ['environment'], environment: nodeEnvironment(input.env) });
  const answer = await engine.run({ op: 'dataverse.request', input });
  if (answer.ok) return answer.result;
  throw ('cause' in answer.error ? answer.error.cause : new Error(answer.error.message));
}

async function main() {
  const argv = process.argv.slice(2);
  const { positional, flags } = parseArgs(argv);
  const USAGE = 'Usage: node dataverse-request.js <envUrl> <method> <apiPath> [--body <json|@path>] [--include-headers] [--timeout <ms>]';
  // `--include-headers` is a genuine boolean switch; --body and --timeout both carry values.
  const flagError = validateFlags(argv, {
    known: ['body', 'include-headers', 'timeout'],
    needValue: ['body', 'timeout'],
    hints: { timeout: 'a positive millisecond value (for example, --timeout 60000)' },
  });
  if (flagError) {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`✗ ${flagError}\n${USAGE}\n`);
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
    const res = await send({ env: envUrl, method, path: apiPath, body, includeHeaders, timeout });
    // An answer can be megabytes, and the process exits right after printing it: blocking writes put the whole text in the pipe
    // first (on Linux and macOS a pipe's writes are queued, and process.exit does not wait for them — lib/output-redaction.js).
    makeWritesBlocking(process.stdout, process.stderr);
    process.stdout.write(JSON.stringify(res) + '\n');
    process.exit(0);
  } catch (e) {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(e.message + '\n');
    process.exit(1);
  }
}

main();
