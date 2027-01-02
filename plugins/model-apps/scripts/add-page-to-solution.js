#!/usr/bin/env node

// Adds a connector-bound GenPage and its connection references to a solution so it
// travels cross-environment. Verified live 2026-07-10 on a Dataverse test environment:
//   - The appmodule (type 80, AddRequiredComponents=true) pulls the sitemap (62) and
//     appmodulecomponent (10097) but does NOT pull the GenPage - so the GenPage's
//     uxagentproject row MUST be added explicitly; adding it pulls its
//     uxagentprojectfile children (incl. config.json with connectorBindings).
//   - connectionreference is its own component and is added explicitly so
//     the bindings resolve in the target env (at import the deployer supplies each
//     ConnectionId through scripts/solution-settings.js: `template` writes the settings file and
//     `import --settings` applies it; `pac solution create-settings` and `pac solution import
//     --settings-file` are only its fallback).
//     Both are custom tables whose ObjectTypeCode varies by environment, so their
//     component types are discovered from EntityDefinitions before any mutation
//     (engine/features/pages/solution.js holds the read, and how a page is added, for every path that adds one).
//
// The app id is optional: with none, only the pages (and connection references) are added. That is how a page made into
// an app that is not the run's own - or one whose add failed after it was made - joins a solution: a page is a component of
// its own, and an app is not one of its required components (the app's navigation names the page, not the reverse), so adding
// the app too would put an app the maker did not ask for into the solution.
//
// Usage:
//   node add-page-to-solution.js <envUrl> <solutionUniqueName> [<appId>]
//     [--page-ids <uxagentprojectId1,uxagentprojectId2>]
//     [--connection-refs <logicalName1,logicalName2>]
//
// Output: { "ok": true, "added": [...] }. A run that stops after some parts were added exits 1 and prints
// { "ok": false, "error": "...", "added": [...] } with the parts the solution now holds; any other failure prints its message on stderr alone.
//
// The rules - which ids are refused, what is read before anything is written, the order of the writes - are the solution.addPage
// operation's (engine/operations/solution-add-page.js), run through the engine. This is its command line: the arguments, the
// environment port over this host's Dataverse transport, and the printing.

const {
  dataverseRequest,
  ensureOk,
  parseArgs,
  validateFlags,
  emitResult,
} = require('./host/dataverse-auth');
const { makeWritesBlocking } = require('./host/output-redaction.js');
const { nodeTransport } = require('./host/node-transport.js');
const { createNodeEngine } = require('./host/engine-node-core.js');
const { createNodeEnvironment } = require('./host/node/environment.js');
const addPage = require('../engine/operations/solution-add-page.js');
const { UXAGENTPROJECT_LOGICAL_NAME } = require('../engine/features/pages/solution.js');

const { APPMODULE_COMPONENT_TYPE, CONNECTION_REFERENCE_LOGICAL_NAME } = addPage;

// The operation's environment port on this host: a Web API request with the Azure CLI token, and the host's explanation of a reply
// that is not a success (a 401 names the Azure CLI identity it was refused for).
function nodeEnvironment(envUrl) {
  return createNodeEnvironment({
    origin: envUrl,
    send: (method, path, body, opts) => dataverseRequest(envUrl, method, path, body, { ...nodeTransport(envUrl), ...opts }),
    ensureOk,
  });
}

async function resolveEntityComponentType(envUrl, logicalName) {
  return addPage.readComponentType(nodeEnvironment(envUrl), logicalName);
}

async function resolveConnectionReferences(envUrl, refs) {
  return addPage.readConnectionReferences(nodeEnvironment(envUrl), refs);
}

// A comma-joined list, as the command line takes it: blanks around an entry and empty entries dropped.
function listOf(value) {
  return (value || '').split(',').map((s) => s.trim()).filter(Boolean);
}

async function main() {
  const argv = process.argv.slice(2);
  const { positional, flags } = parseArgs(argv);
  const USAGE = 'Usage: node add-page-to-solution.js <envUrl> <solutionUniqueName> [<appId>] [--page-ids <id1,id2>] [--connection-refs <logicalName1,logicalName2>]';
  // Both flags are comma-joined id lists. A bare one would become boolean `true`, and `true.split`
  // is a TypeError mid-way through packaging rather than a usage error before it.
  const flagError = validateFlags(argv, {
    known: ['page-ids', 'connection-refs'],
    needValue: ['page-ids', 'connection-refs'],
  });
  if (flagError) {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`\u2717 ${flagError}\n${USAGE}\n`);
    process.exit(1);
  }
  // The app is optional, but something has to be named to add: an app, pages, or connection references.
  if (positional.length < 2 || (positional.length < 3 && !flags['page-ids'] && !flags['connection-refs'])) {
    process.stderr.write(USAGE + '\n');
    process.exit(1);
  }
  const [envUrl, solutionUniqueName, appId] = positional;
  const engine = createNodeEngine({ env: process.env, capabilities: ['environment'], environment: nodeEnvironment(envUrl) });
  // An omitted app id is undefined, which the engine's request encoding leaves out.
  const answer = await engine.run({
    op: 'solution.addPage',
    input: { solutionUniqueName, appId, pageIds: listOf(flags['page-ids']), connectionRefs: addPage.connectionReferenceList(flags['connection-refs']) },
  });
  // What a failure prints is the operation's rule (failureShown): the local engine keeps an error the run threw whole as the envelope's
  // `cause`, and gives no token source, so no redaction scope rewrites it.
  emitResult(answer.ok, answer.ok ? { ok: true, added: answer.result.added } : addPage.failureShown(answer.error));
}

// Only run when invoked directly as a CLI; requiring the module (e.g. from tests)
// must not execute main().
if (require.main === module) {
  main();
}

// Exported for unit tests. AppModule is a stable system component type; the two custom-table
// component types are deliberately resolved per environment by resolveEntityComponentType.
module.exports = {
  APPMODULE_COMPONENT_TYPE,
  UXAGENTPROJECT_LOGICAL_NAME,
  CONNECTION_REFERENCE_LOGICAL_NAME,
  resolveEntityComponentType,
  resolveConnectionReferences,
};
