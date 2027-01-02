'use strict';
// entities.provision - provision a set of Dataverse tables from a provisioning document: the solution (and its publisher), then the
// data model (global choices, tables, columns, status reasons, alternate keys, relationships), then sample rows when asked. The
// command line's scripts/provision-entities.js, as an engine operation; with `apply` it CREATES tables, columns and rows in the
// environment, and without it answers the plan only.
//
// The order and the messages are the command line's, unchanged (engine/features/tables/entities-provision.js): the document is
// checked first (engine/features/tables/provision-input.js), at admission (admit, below), and a document it refuses is refused
// INVALID_INPUT with every problem found (details.errors), before any port or hook is read. A dry run answers { ok, dryRun, plan } and
// calls no port either.
//
// Its I/O is its environment port, each method pinned once by the engine before run() and read once by the run when it first needs
// it (takePorts): engine/contract/entities-provision-ports.js says what each is. A host that lacks one is refused
// CAPABILITY_UNAVAILABLE, naming it, before anything is read or sent. Under the hosted profile it is off (engine/profiles/hosting.json):
// the environment port is an az token and two maker SDK workspaces on the local disk.
//
// A throw (a halt the provisioning core raised, a refused request) is reported by the dispatcher as OPERATION_FAILED and kept as the
// cause under full diagnostics: the command line prints it as it always did.
const { R } = require('../contract/result-schema.js');
const { ENTITIES_PROVISION_PORTS, ENTITIES_PROVISION_ROW_CHECK } = require('../contract/entities-provision-ports.js');
const { lazyFunctions } = require('../support/lazy-functions.js');
const { validateProvisionInput, buildPlan, checksSampleRows, entitiesProvisionRun } = lazyFunctions(() => require('../features/tables/entities-provision.js'));

module.exports = {
  id: 'entities.provision',
  summary: 'Provision Dataverse tables, columns, choices, keys, relationships and sample rows from a provisioning document, or plan them (a dry run).',
  mutates: true,
  capabilities: [],
  // A dry run answers the plan and calls no port, so the environment is needed only to apply.
  conditionalCapabilities: [{ capability: 'environment', when: 'apply is true', applies: (input) => input.apply === true }],
  calls: ENTITIES_PROVISION_PORTS,
  conditionalCalls: [{
    capability: 'environment', methods: ENTITIES_PROVISION_ROW_CHECK.environment, when: 'sample rows without a key are to be added',
    applies: (input) => input.apply === true && checksSampleRows(input.document, input.sampleData === true),
  }],
  services: [],
  conditionalServices: [],
  uses: [],
  features: 'none',
  input: {
    type: 'object',
    required: [],
    properties: {
      document: { type: 'any', description: 'the provisioning document: { solution, entities, relationships?, globalChoices?, sampleData?, languageCode? }' },
      apply: { type: 'boolean', description: 'write; without it the plan only (a dry run)' },
      sampleData: { type: 'boolean', description: 'also create the document\'s sample rows' },
      languageCode: { type: 'any', description: 'the label language (LCID) to write in, when given' },
    },
  },
  // 1. The document is checked first: a refused one is answered with every problem found, and nothing is read, written or sent.
  admit(input) {
    const checked = validateProvisionInput(input.document, { sampleData: input.sampleData === true });
    if (checked.ok) return [];
    return {
      message: `the provisioning document is not valid: ${checked.errors.join('; ')}. Nothing was read, written or sent.`,
      findings: [{ code: 'invalid', path: ['document'] }],
      details: { errors: checked.errors },
    };
  },
  async run({ input, copy, ports }) {
    const opts = { sampleData: input.sampleData === true };
    // 2. Without `apply`, the plan only, from the admitted document as it is (it is only read).
    if (input.apply !== true) return { ok: true, dryRun: true, plan: buildPlan(input.document, opts) };
    // 3. The run hands the document on to its ports, so it is given a copy of its own (the snapshot is frozen). It is handed the
    // pinned methods only, as arrows that look each up at call time (the forms engine-crossings allows).
    const environment = {
      emit: (event) => ports.environment.emit(event),
      checkLocalizedLabelLanguages: (spec) => ports.environment.checkLocalizedLabelLanguages(spec),
      checkCollectionNames: (spec, options) => ports.environment.checkCollectionNames(spec, options),
      checkSampleRows: (spec) => ports.environment.checkSampleRows(spec),
      provisionSolution: (args) => ports.environment.provisionSolution(args),
      provisionDataModel: (args) => ports.environment.provisionDataModel(args),
      provisionSampleData: (args) => ports.environment.provisionSampleData(args),
    };
    return entitiesProvisionRun({ environment }).provision({ document: copy(input.document), sampleData: opts.sampleData, languageCode: input.languageCode });
  },
  // The answer (result-schema.js): a dry run's plan, in the document's own words; or what was provisioned - names as asked, the ids
  // and logical names the environment answered as present or not, and the sample rows made (the ids by table) as present or not.
  result: R.object({
    ok: R.boolean,
    dryRun: R.boolean,
    plan: R.list(R.authored),
    solution: R.authored,
    entities: R.list(R.object({ schemaName: R.authored, logicalName: R.presence, entitySetName: R.presence, metadataId: R.presence })),
    columns: R.list(R.object({ table: R.authored, schemaName: R.authored, logicalName: R.presence, metadataId: R.presence })),
    relationships: R.list(R.object({ kind: R.engine(['1n', 'nn']), schemaName: R.authored, metadataId: R.presence, lookupLogicalName: R.presence })),
    records: R.presence,
  }),
};
