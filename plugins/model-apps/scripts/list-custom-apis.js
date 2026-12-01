#!/usr/bin/env node

// Lists the Dataverse Custom APIs a GenPage can bind to — Global ones plus those bound to the
// page's table(s) — with primitive declared kinds and separate lookup-authoring metadata. The genpage-customapi-builder
// agent turns this into actions.json entries ({ name, isFunction, boundEntityLogicalName?,
// displayName, parameterKinds }) that the SDK persists into config.json under `actionBindings`.
// `lookupParameters` is discovery-only: it keeps lookup input names available to the author without
// declaring a kind the runtime would reject or copying authoring hints into the wire binding.
//
// Unlike connectors (whose metadata lives outside Dataverse and needs pac verbs), Custom API metadata
// IS in ordinary Dataverse tables, so discovery is a plain Web API query — no new pac verb needed.
//   customapi                  — the API definitions (uniquename, isfunction, bindingtype, bound entity)
//   customapirequestparameter  — each API's request parameters and their declared `type` (pulled inline
//                                via $expand so discovery stays a single request — see engine/read/custom-apis.js)
//   customapiresponseproperty  — response types, used to exclude unsupported Entity/EntityCollection outputs
// See: https://learn.microsoft.com/power-apps/developer/data-platform/custom-api
//
// Usage:
//   node list-custom-apis.js <envUrl> [--entities <logicalName1,logicalName2>]
//     --entities  Restrict entity-bound results to these table logical names (the page's tables).
//                 When omitted, ONLY Global APIs are returned (a page that needs entity-bound
//                 operations knows its own table(s) and passes them here); this keeps the result set
//                 bounded without per-API follow-up queries.
//
// Output:
//   { "ok": true, "customApis": [ { name, displayName, isFunction, bindingType,
//                                   boundEntityLogicalName?, parameterKinds, lookupParameters? } ] }

const {
  dataverseRequest,
  ensureOk,
  parseArgs,
  validateFlags,
  emitResult,
} = require('./lib/dataverse-auth');
const { makeWritesBlocking } = require('./lib/output-redaction.js');
const { nodeTransport } = require('./host/node-transport.js');
const { createNodeEngine } = require('./host/engine-node-core.js');
// The listing is the engine's read operation customApi.list (engine/operations/custom-api-list.js; the rules are
// engine/read/custom-apis.js). Its pure helpers are re-exported here, where their tests have always found them.
const {
  BINDING_TYPE,
  PARAMETER_KIND_BY_TYPE,
  bindingTypeLabel,
  mapParameterKind,
  buildCustomApiFilter,
  parameterKindsFromRows,
  toCustomApiEntry,
} = require('../engine/read/custom-apis.js');

/**
 * Runs customApi.list through the engine's one pipeline — the command line's `local` profile, full diagnostics — with this
 * environment's Dataverse request as its port, and answers the listed APIs. Under 'full' a thrown error is the envelope's `cause`,
 * the very error the listing (or ensureOk) threw, and it is thrown again here so main prints it as it always has.
 * @param {string} envUrl
 * @param {string[]} entities
 */
async function listCustomApis(envUrl, entities) {
  const engine = createNodeEngine({
    env: process.env,
    capabilities: ['environment'],
    environment: {
      async customApiQuery(path) {
        const res = await dataverseRequest(envUrl, 'GET', path, null, nodeTransport(envUrl));
        ensureOk(res, 'List custom APIs');
        return res.data;
      },
      // Asked only when an API carries a relationship link; `new URL` throws for an unreadable environment URL, as it always has.
      origin: () => new URL(envUrl).origin,
      // The order the command line has always given the names: this host's locale.
      compareNames: (a, b) => a.localeCompare(b),
    },
  });
  const answer = await engine.run({ op: 'customApi.list', input: { entities } });
  if (answer.ok) return answer.result.customApis;
  if ('cause' in answer.error) throw answer.error.cause;
  throw Object.assign(new Error(answer.error.message), { code: answer.error.code });
}

async function main() {
  // No feature gate: Custom API discovery is always available. The `custom-api` flag that once
  // gated it here (exit 3 while OFF) was removed after releases shipped with it on, so
  // GENPAGE_ENABLE_CUSTOM_API is ignored.
  const argv = process.argv.slice(2);
  const { positional, flags } = parseArgs(argv);
  const USAGE = 'Usage: node list-custom-apis.js <envUrl> [--entities <logicalName1,logicalName2>]';
  const flagError = validateFlags(argv, { known: ['entities'], needValue: ['entities'] });
  if (flagError) {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`✗ ${flagError}\n${USAGE}\n`);
    process.exit(1);
  }
  if (positional.length < 1) {
    process.stderr.write(USAGE + '\n');
    process.exit(1);
  }
  const [envUrl] = positional;
  const entities = (flags.entities || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  try {
    const customApis = await listCustomApis(envUrl, entities);
    emitResult(true, { ok: true, customApis });
  } catch (e) {
    emitResult(false, e);
  }
}

// Only run when invoked directly as a CLI; when required by tests, export the pure helpers so their
// logic can be unit-tested without a live environment or side effects.
if (require.main === module) {
  main();
}

module.exports = {
  BINDING_TYPE,
  PARAMETER_KIND_BY_TYPE,
  bindingTypeLabel,
  mapParameterKind,
  buildCustomApiFilter,
  parameterKindsFromRows,
  toCustomApiEntry,
};
