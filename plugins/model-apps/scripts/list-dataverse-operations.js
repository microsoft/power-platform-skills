#!/usr/bin/env node
'use strict';
// Lists the BUILT-IN Dataverse operations a generative page may bind - exactly WhoAmI and RetrieveVersion - from the reviewed catalogue in
// engine/contract/dataverse-operations.js (the engine's dataverseOperation.list). The genpage-customapi-builder agent offers them to the maker beside
// (not inside) the Custom APIs that list-custom-apis.js discovers, and writes a binding only for an operation the maker selects.
//
// It asks the environment NOTHING: no token, no request, no $metadata read, so it takes no environment URL. The catalogue is what is offered, not
// a check that an environment has an operation, that the page player can call it, or that the signed-in user may - every answer says so
// (`verification`), and a page's first call can still answer 404. See references/dataverse-operations.md.
//
// Usage:
//   node scripts/list-dataverse-operations.js            (no arguments and no options)
//
// Exit status, stdout and stderr - checked in this order:
//   3  feature flag "dataverse-operations" is OFF (also when an argument was given): stdout empty; stderr the one gate line
//      (host/feature-flags.js dataverseOperationsDisabledMessage).
//   1  an argument was given: stdout empty; stderr "Usage: node scripts/list-dataverse-operations.js".
//   1  the catalogue could not be read, or is not exactly the reviewed pair: stdout empty; stderr
//      "The built-in operation catalogue could not be read. No built-in operations were offered."
//   0  stdout one JSON line:
//      { "ok": true, "catalogueVersion": 1,
//        "verification": { "mode": "catalogue-only", "environment": "not-checked", "runtime": "not-checked", "privileges": "not-checked" },
//        "operations": [ { "name": "WhoAmI", "displayName": "Current Dataverse identity", "isFunction": true, "bindingType": "Global",
//                          "parameters": [], "parameterKinds": {},
//                          "response": { "typeName": "Microsoft.Dynamics.CRM.WhoAmIResponse",
//                                        "properties": { "BusinessUnitId": "Edm.Guid", "UserId": "Edm.Guid", "OrganizationId": "Edm.Guid" } },
//                          "outputPrivacy": "identity", "invocation": "user-triggered", "requiresExplicitSelection": true },
//                        { "name": "RetrieveVersion", ..., "response": { "typeName": "Microsoft.Dynamics.CRM.RetrieveVersionResponse",
//                          "properties": { "Version": "Edm.String" } }, "outputPrivacy": "service-version", ... } ] }
// Only `name`, `isFunction`, `displayName` and `parameterKinds` of an operation ever go into a page's actionBindings (engine/contract/dataverse-operations.js
// toActionBinding); the other members describe the operation to the author.
const { makeWritesBlocking } = require('./host/output-redaction.js');
const { exitIfDataverseOperationsDisabled } = require('./host/feature-flags.js');

const USAGE = 'Usage: node scripts/list-dataverse-operations.js';
const CATALOGUE_UNAVAILABLE = 'The built-in operation catalogue could not be read. No built-in operations were offered.';

// The pair this command may offer (engine/features/pages/dataverse-operation-offer.js, which checks the catalogue against it), re-exported.
const { REVIEWED_PAIR } = require('../engine/features/pages/dataverse-operation-offer.js');

// The listing is the engine's `dataverseOperation.list` (engine/operations/dataverse-operation-list.js), which runs the reviewed check
// and asks the environment nothing. The engine is loaded here, after the gate and the arguments, so a disabled run or a refused argument
// never loads it. A catalogue that cannot be loaded or is not the reviewed pair is the operation's failure; so is an engine that cannot
// be made, since either way no built-in operation is offered - and the run says only that.
async function listing() {
  try {
    const { createNodeEngine } = require('./host/engine-node-core.js');
    const answer = await createNodeEngine({ env: process.env, capabilities: [] }).run({ op: 'dataverseOperation.list', input: {} });
    return answer.ok ? answer.result : null;
  } catch {
    return null;
  }
}

async function main(argv) {
  // Every path below writes and then ends the process at once: on Linux and macOS a pipe's writes are queued, and the exit would cut them off.
  makeWritesBlocking(process.stdout, process.stderr);
  exitIfDataverseOperationsDisabled();
  if (argv.length) {
    process.stderr.write(`${USAGE}\n`);
    process.exit(1);
  }
  const body = await listing();
  if (!body) {
    process.stderr.write(`${CATALOGUE_UNAVAILABLE}\n`);
    process.exit(1);
  }
  process.stdout.write(`${JSON.stringify(body)}\n`);
  process.exit(0);
}

if (require.main === module) {
  main(process.argv.slice(2));
}

module.exports = { USAGE, CATALOGUE_UNAVAILABLE, REVIEWED_PAIR };
