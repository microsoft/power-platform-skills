'use strict';
// The data model and configuration phases. Moved from lib/sdk-build.js unchanged.

const { provisionDataModel } = require('../entity-provision.js');

// The data-model phase: the tables, columns and relationships.
async function dataModelPhase(callInputs, attemptState) {
  const { spec, opts, sdk, apply, provision } = callInputs;
  const { createdTables, owed, runner, checkLabelLanguagesEarly, result } = attemptState;
  {
    attemptState.dataModel = await provisionDataModel({ sdk, provision, runner, spec, apply, languageCode: opts.languageCode, warn: opts.warn, provisionedLanguages: opts.provisionedLanguages, preResolvedLanguageCode: opts.preResolvedLanguageCode, reconcileLookupLabels: true, owedLengths: owed.lengths, createdTables, dateBehaviorPreflight: true, authorizedDestructive: opts.authorizedDestructive, publicationBarrier: owed.barrier, localizedLabelsChecked: checkLabelLanguagesEarly });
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
