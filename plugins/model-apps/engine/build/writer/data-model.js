'use strict';
// The data model and configuration phases. Moved from host/sdk-build.js unchanged.

// The engine half of the table provisioning, not its library binding (host/entity-provision.js): the binding's one addition to this call
// is Node's Date.now, setTimeout and Math.random for the waits after a table is made, and this phase hands the writer's lag port
// instead, which on the local route is those same three, each looked up when called (sdk-build.js nodeWriterPorts).
const { provisionDataModel } = require('../../features/tables/entity-provision.js');
const { takePorts } = require('../../support/required-ports.js');
const { appUniqueName } = require('../../contract/app-unique-name.js');

// The data-model phase: the tables, columns and relationships.
async function dataModelPhase(callInputs, attemptState) {
  // The port first, read once: a caller that hands none is refused by name before the phase reads the spec or sends anything.
  const { now, sleep, random } = takePorts('dataModelPhase', callInputs.ports, { lag: ['now', 'sleep', 'random'] }).lag;
  const { spec, opts, sdk, apply, provision } = callInputs;
  const { createdTables, owed, runner, checkLabelLanguagesEarly, result } = attemptState;
  {
    const lengthReceipts = apply && spec.entities.length && callInputs.ports.primaryLengths?.open({ workspaceDir: callInputs.ports.leases.workspaceOf(opts), environment: opts.env, solution: spec.solution.uniqueName, app: appUniqueName(spec), hasExplicitLength: spec.entities.some((e) => e.primaryAttribute?.maxLength !== undefined), warn: opts.warn });
    // The workspace's record of the tables this app's first build makes, opened at the first create of a spec that grants.
    const firstBuildTables = apply && callInputs.ports.firstBuildTables && (() => callInputs.ports.firstBuildTables.open({ workspaceDir: callInputs.ports.leases.workspaceOf(opts), environment: opts.env, solution: spec.solution.uniqueName, app: appUniqueName(spec), solutionId: attemptState.solutionId, create: true }));
    // Told the columns a table that is there gets, before they are made: what its default views are to show of them is written down (features/views/default-view-holds.js).
    const columnsToCome = (logical, columns) => {
      const { PHASES } = require('../../support/stages.js');
      const { defaultViewColumns, enrichesDefaultViews } = require('../../features/views/default-view-enrichment.js');
      const entity = (spec.entities || []).find((one) => String(one.schemaName).toLowerCase() === logical);
      const holds = entity && apply && opts.env && (opts.phases || PHASES).includes('views') && callInputs.ports.stores.defaultViewHolds.defaultViewHolds({ workspaceDir: callInputs.ports.leases.workspaceOf(opts), environment: opts.env, apply });
      if (!holds || !holds.owe || !enrichesDefaultViews(spec, entity)) return;
      const shown = defaultViewColumns(spec, entity).map((c) => c.name).filter((name) => columns.includes(name));
      if (shown.length) holds.owe(logical, shown);
    };
    attemptState.dataModel = await provisionDataModel({ sdk, provision, runner, spec, apply, languageCode: opts.languageCode, warn: opts.warn, provisionedLanguages: opts.provisionedLanguages, preResolvedLanguageCode: opts.preResolvedLanguageCode, reconcileLookupLabels: true, owedLengths: owed.lengths, createdTables, dateBehaviorPreflight: true, now, sleep, random, authorizedDestructive: opts.authorizedDestructive, publicationBarrier: owed.barrier, localizedLabelsChecked: checkLabelLanguagesEarly, lengthReceipts, priorSchemaText: opts.baselineSpec?.schemaText, firstBuildTables, columnsToCome });
    Object.assign(result.created.entities, attemptState.dataModel.entities);
  }
}

// data-model: the configuration kinds.
async function configurationPhase(callInputs, attemptState) {
  const { spec } = callInputs;
  const { runner, bindingReadsOfAttempt, result, configurationRun } = attemptState;
  {
    await runner.run('data-model', 'configuration', async () => {
      const step = await configurationRun.apply('data-model');
      result.created.configuration = step.outcome;
      result.configurationBlocking = step.blocking;
      configurationRun.throwIfIncomplete(step);
    });
    // The binding check before writing (checkPageBindingsBeforeWriting) read the declared references and Custom APIs as they were BEFORE this
    // step made or changed them, and kept the answers for the attempt (bindingReadsOfAttempt, keyed by lower-cased name). Forget them, so a
    // navigation target the pages phase judges later reads them as they are now and a just-made reference is not "missing".
    const forgetDeclared = (answers, list, field) => {
      for (const entry of Array.isArray(list) ? list : []) {
        if (!entry || typeof entry[field] !== 'string') continue;
        answers.delete(entry[field].toLowerCase());
        answers.delete(entry[field].trim().toLowerCase());
      }
    };
    forgetDeclared(bindingReadsOfAttempt.references, spec.connectionReferences, 'logicalName');
    forgetDeclared(bindingReadsOfAttempt.apis, spec.customApis, 'uniqueName');
  }
}

module.exports = { configurationPhase, dataModelPhase };
