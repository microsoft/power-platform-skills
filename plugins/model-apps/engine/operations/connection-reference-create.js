'use strict';
// connectionReference.create - create, or find and keep, one Dataverse connection reference: the environment-portable binding a
// generative page's config.json connectorBindings[].logicalName resolves at run time. The command line's
// scripts/create-connection-reference.js, as an engine operation; it CREATES (or updates) a row in the environment.
//
// The order and the messages are the command line's, unchanged (engine/features/configuration/connection-reference-create.js): the
// deployment bindings read, the send-once client made (environment.client), a throwaway SDK workspace (environment.withThrowawaySdk),
// the configuration plan, then its apply; what the helper answered settled into one message. A reference that exists for another
// connector is refused before anything is written; rebinding one bound to another connection needs the consent key the refusal names.
//
// Its I/O is its environment port, each method pinned once by the engine before run() and read once by the run (takePorts):
// engine/contract/connection-reference-create-ports.js says what each is. A host that lacks one is refused CAPABILITY_UNAVAILABLE,
// naming it, before anything is read or sent. A request its command cannot run - no environment, logical name or connector, or a blank
// one - is refused INVALID_INPUT at admission (admit, below), before any port or hook is read. Under the hosted profile it is off (engine/profiles/hosting.json): the
// environment port is an az token and an SDK workspace on the local disk.
//
// A settled failure is OPERATION_FAILED with the text the command line prints; a throw is reported by the dispatcher as
// OPERATION_FAILED and kept as the cause under full diagnostics (the command line prints its own line for it, as it always did).
const { R } = require('../contract/result-schema.js');
const { CONNECTION_REFERENCE_PORTS } = require('../contract/connection-reference-create-ports.js');
const { lazyFunctions } = require('../support/lazy-functions.js');
const { createConnectionReferenceRun } = lazyFunctions(() => require('../features/configuration/connection-reference-create.js'));

const REQUIRED = Object.freeze(['env', 'logicalName', 'connectorId']);
const blank = (value) => typeof value !== 'string' || value.trim() === '';

module.exports = {
  id: 'connectionReference.create',
  summary: 'Create, or find and keep, a Dataverse connection reference (by logical name) for a connector, optionally bound to a connection and added to a solution.',
  mutates: true,
  capabilities: ['environment'],
  conditionalCapabilities: [],
  calls: CONNECTION_REFERENCE_PORTS,
  services: [],
  conditionalServices: [],
  uses: ['failure'],
  features: 'none',
  input: {
    type: 'object',
    required: ['env', 'logicalName', 'connectorId'],
    properties: {
      env: { type: 'string', description: 'the environment\'s origin (https://<org>.crm.dynamics.com)' },
      logicalName: { type: 'string', description: 'the connection reference\'s logical name \u2014 its identity' },
      connectorId: { type: 'string', description: 'the connector\'s API id, e.g. /providers/Microsoft.PowerApps/apis/shared_sharepointonline' },
      connectionId: { type: 'string', description: 'an existing connection to bind it to now; none leaves the binding as it is' },
      displayName: { type: 'string', description: 'the display name it is created with, or updated to' },
      solution: { type: 'string', description: 'the unique name of the solution it is created in, or added to' },
      authorized: { type: 'array', description: 'the consent keys for destructive changes (configurationAuthorizationKeys), e.g. rebinding it to another connection' },
    },
  },
  // What the command needs, checked before any port or hook is read: an environment, a logical name and a connector, none blank.
  admit(input) {
    const missing = REQUIRED.filter((key) => blank(input[key]));
    if (!missing.length) return [];
    return {
      message: `'${missing[0]}' is required and must not be blank. Nothing was read, written or sent.`,
      findings: missing.map((field) => ({ code: 'invalid', path: [field] })),
      details: { field: missing[0] },
    };
  },
  async run({ input, ports, failure, CODES }) {
    // The run is handed the pinned methods only, as arrows that look each up at call time (the forms engine-crossings allows).
    const environment = {
      client: (env) => ports.environment.client(env),
      withThrowawaySdk: (options, fn) => ports.environment.withThrowawaySdk(options, fn),
      refusalText: (answer, context) => ports.environment.refusalText(answer, context),
      readDeploymentBindings: (settings, spec) => ports.environment.readDeploymentBindings(settings, spec),
      configurationContext: (options) => ports.environment.configurationContext(options),
      planConfiguration: (spec, ctx) => ports.environment.planConfiguration(spec, ctx),
      applyConfiguration: (plan, ctx) => ports.environment.applyConfiguration(plan, ctx),
    };
    const { env, logicalName, connectorId, connectionId, displayName, solution, authorized } = input;
    const answer = await createConnectionReferenceRun({ environment }).create({
      env, logicalName, connectorId, connectionId, displayName, solution, authorized: Array.isArray(authorized) ? new Set(authorized) : undefined,
    });
    return answer.ok ? answer : failure(CODES.OPERATION_FAILED, answer.message, { outcome: answer.outcome, details: { reason: 'connection_reference_not_created' } });
  },
  // The answer (result-schema.js): the reference's id, which the environment answered, as present or not; its logical name, as asked.
  result: R.object({
    ok: R.boolean,
    connectionReferenceId: R.presence,
    logicalName: R.authored,
  }),
};
