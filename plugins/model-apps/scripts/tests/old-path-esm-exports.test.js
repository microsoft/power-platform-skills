'use strict'; // @test area=architecture layer=entry kind=pin
// A module that moved into engine/ keeps a Node binding at its old path, and an ES-module importer of that path
// (`import { planTeardown } from '…/scripts/lib/sdk-teardown.js'`) must find the same named exports it found before the move. Node
// learns the names of a CommonJS module by reading its source (it does not run it first), so a binding that builds `module.exports`
// by spreading or re-exporting another module hides the names; the binding writes them out. The lists below were read, the same way,
// from each released module before it moved; `default` and `module.exports` are what Node adds to every CommonJS module.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const RELEASED = {
  'scripts/lib/sdk-teardown.js': ['KIND_HANDLERS', 'deleteStep', 'odataStr', 'planTeardown', 'runTeardown', 'teardownHandlers'],
  'scripts/lib/data-fix-runner.js': ['DataFixRunnerError', 'MAX_ROWS', 'OPERATIONS_DIR', 'OPERATION_SUCCESS', 'applyApprovedPlan', 'approvePlan', 'canonical', 'checkRequest', 'planDataFix', 'readIdentity', 'resumeRemaining', 'revertApplied'],
  'scripts/lib/translation-labels.js': ['CAPTION_COLUMN', 'LABELS_SHEET', 'WORKBOOK_ENTRY', 'isTranslationExport', 'parseTranslationWorkbook', 'readTranslationLabels', 'settleCaption'],
  'scripts/lib/push-preview.js': ['DISCLAIMER', 'PREVIEW_TYPES', 'preparePushPreview', 'previewItemsFromPlan', 'previewPreparedArtifacts', 'runPushPreview', 'summarizePreview', 'validatePreviewItems'],
  'scripts/lib/managed-feature-contract.js': ['CREATION_RECORD_UNSETTLED', 'LAYER_READER_MISSING', 'PUBLICATION_REFUSED', 'PUBLICATION_SETTLE_DELAYS_MS', 'PUBLICATION_UNCONFIRMED', 'PUBLICATION_UNVERIFIED',
    'WORKFLOW_EDIT_REFUSED', 'WORKFLOW_EFFECT_FULFILLED', 'attemptProvenUnsent', 'confirmUncertainPublication', 'createAnswered', 'createAttemptSendObserver', 'dataverseErrorCode',
    'editSwitchRequired', 'existingRowDispatches', 'notStartedAnswer', 'publishAnswerProvesPublication', 'publishManagedScope', 'receiptOwns', 'receiptRefused', 'rowsCreatedByAttempt',
    'runManagedFeature', 'settleDelays', 'settleSleep', 'withWorkflowEffect'],
  'scripts/lib/dashboard-create-answers.js': ['canonicalOperationPath', 'createAnswered', 'dataverseErrorCode', 'headerOf', 'jsonObjectOf', 'notStartedAnswer', 'plainGuid', 'receiptOwns', 'receiptRefused'],
  // Released, Node saw only MISMATCH, WORKFLOW_STATES and requestBodySha256 here (the export list turns to member expressions after
  // them); the binding now writes all fifteen out, so an importer finds those three and the rest.
  'scripts/lib/workflow-effect-context.js': ['MISMATCH', 'WORKFLOW_STATES', 'apiPath', 'batchParts', 'classifyWorkflowRequest', 'createRunWorkflowEffectGate', 'createWorkflowEffectGate',
    'currentWorkflowContext', 'currentWorkflowEffect', 'headerValue', 'parseBatch', 'requestBodySha256', 'runWithWorkflowEffect', 'withWorkflowEffectView', 'workflowEffectFacets'],
  'scripts/lib/dashboard-create-reopen.js': ['provenRefusedCreate', 'rateLimitedWords', 'reopenedDraft'],
  'scripts/lib/dashboard-recovery-workspace.js': ['boundCoordinator', 'boundRunner', 'createWiring', 'declaredScope', 'permitFacet', 'publisherOf', 'readRetainedCopy', 'requestRetainedDigest',
    'requireRetainedPresent', 'retainedAdoption', 'runnerOf', 'unknownWrite', 'unknownWriteMessage', 'unknownWriteStop', 'unsentCopyMessage', 'withDashboardWorkspaceScope'],
  'scripts/lib/dashboard-reconcile.js': ['KIND', 'OWNED_PARAMS', 'PROOF_SCHEMA', 'TILE_KIND', 'canonicalDeclaration', 'committedDeclaration', 'committedProjectionInput', 'dashboardKey',
    'isDeclaredDashboard', 'layoutOf', 'liveTile', 'preservationMatches', 'projectDashboard', 'publishDeclaredDashboard', 'seedInPlace', 'settleDeclaredDashboard', 'validateDeclaredDashboard'],
  'scripts/lib/dashboard-plain-publication.js': ['classifyCreateAnswer', 'consumeOrdinaryClaim', 'openPlainDashboardPublication', 'readSavedSystemForm', 'recoverRecordedDashboard'],
};

for (const [file, names] of Object.entries(RELEASED)) {
  test(`an ES-module importer of ${file} finds the named exports it found before the move`, async () => {
    const namespace = await import(pathToFileURL(path.join(__dirname, '..', '..', file)).href);
    assert.deepEqual(Object.keys(namespace).filter((k) => k !== 'default' && k !== 'module.exports').sort(), names);
    assert.deepEqual(Object.keys(require(path.join(__dirname, '..', '..', file))).sort(), names);
  });
}
