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
  'scripts/lib/ordinary-view-continuation.js': ['PREFIX', 'amendRecord', 'assertClear', 'forBuild', 'holdsDraftFile', 'readRecord'],
  'scripts/lib/build-writer/binding-groups.js': ['openBuildBindingGroups', 'protectedConfigurationInPlay'],
  'scripts/lib/build-writer/entry.js': ['runSdkBuild'],
  'scripts/lib/build-writer/run.js': ['runSdkBuildPhases'],
  'scripts/lib/build-writer/steps.js': ['BUILD_STEPS', 'driveBuildSteps'],
  'scripts/lib/build-writer/run-feature-state.js': ['setupFeatureState'],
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
  'scripts/lib/form-layout-reconcile.js': ['FAMILY', 'PROOF_SCHEMA', 'declaredHostsOf', 'declaredLayoutOf', 'declaredOptions', 'declaredSlotRows', 'formCatalogIntent', 'formLayoutKey',
    'formProjection', 'hydrateDeclaredForm', 'isDeclaredForm', 'packDeclaredLayout', 'planDeclaredFormLayout', 'projectFormComposite', 'proveFormComposite', 'publishDeclaredFormTable',
    'reconcileDeclaredForm', 'verifyDeclaredForm'],
  'scripts/lib/workflow-drive.js': ['ACTIVE', 'COMPLETION_TOO_LARGE', 'DRAFT', 'HASH_BOUND', 'NAME_BOUND', 'STATE_BODY', 'activationDraftAt', 'answeredRefusal',
    'bindWorkflowPort', 'causeChain', 'coded', 'completionBytesFor', 'completionWithin', 'createCopyGuard', 'createWorkflowDriver', 'isTypedFinal', 'leavesOutcomeOpen',
    'workflowLifecycleRunner', 'workflowPortBound'],
  'scripts/lib/rule-settlement.js': ['EDIT_REFUSED_REMEDY', 'PROOF_SCHEMA', 'compileRuleIntent', 'editsOf', 'isAvailabilityRefusal', 'isDeclaredRule', 'projectRule',
    'ruleKey', 'ruleShapeErrors', 'settleDeclaredRule', 'validateDeclaredRule', 'wholeBodyErrors'],
  'scripts/lib/bpf-settlement.js': ['EDIT_REFUSED_REMEDY', 'PROOF_SCHEMA', 'bpfKey', 'editsOf', 'isDeclaredBpf', 'projectBpf', 'settleDeclaredBpf', 'structureErrors',
    'validateDeclaredBpf', 'wholeBodyErrors'],
  'scripts/lib/managed-scope-publisher.js': ['createManagedTablePublisher'],
  'scripts/lib/view-publication-recovery.js': ['visit'],
  'scripts/lib/creates-stable-build.js': ['PROOF_SCHEMA', 'SHIPPED_KINDS', 'createStableCreates', 'stableIntents', 'stableViewIdentityFor'],
  'engine/managed/managed-create-set-scope.js': ['CREATE_SET_FACET', 'MISMATCH', 'closeCreateSet', 'createSetFacets', 'createSetView', 'openCreateSet'],
  'scripts/lib/managed-create-batch.js': ['MAX_BATCH_PARTS', 'ROLES', 'batchConfig', 'constituentFault', 'parseCustomApiChangeset', 'readChangesetAnswer'],
  'scripts/lib/managed-create-transport.js': ['MISMATCH', 'answerOf', 'composeWriteGates', 'createDeferredManagedCreateGate', 'inManagedCreateSet', 'managedCreateSetFacets',
    'runWithManagedCreateSet', 'sentProjection', 'withManagedCreateSetView'],
  'scripts/lib/managed-create-context.js': ['CODES', 'acceptSaved', 'buildRowPlan', 'classifyRecovery', 'createManagedCreateContext', 'defaultApprovalToken', 'expectedOf',
    'protectedConfigurationFor'],
  'scripts/lib/creates-port.js': ['ALREADY_EXISTS', 'createCompositeCreatesPort', 'createCompositePortForSpec', 'createCreatesPort', 'createCreatesPortForSpec', 'createIntentCatalog',
    'interpretCompositePush', 'interpretPushResult', 'markPreSend', 'primaryDispatchEvidence'],
  'scripts/lib/stable-view-refusal.js': ['acceptRefusal', 'fileOf', 'heldPlan', 'heldRefusal', 'heldStop', 'keptDraft', 'keptRefusedDraft', 'pendingAdvice', 'placeOf', 'readAt',
    'refusedStop', 'resumeReader', 'retireRefusal', 'underLease', 'unproved'],
  'scripts/lib/managed-checked-run.js': ['answeredBy', 'checkedRunOf', 'sealCheckedRun'],
  'scripts/lib/connection-inventory-refusals.js': ['inventoryRefusal', 'isInventoryRefusal'],
  'scripts/lib/publication-pin-screen.js': ['answerTo', 'bodyText', 'headerValue', 'isBatchPath', 'isReadMethod', 'pathnameOf', 'pinPathOf', 'screenPinnedBatch', 'screenPinnedWrite'],
  'scripts/lib/withhold-all-batch.js': ['MAX_BATCH_PARTS', 'MAX_BATCH_TEXT', 'MAX_XML_ELEMENTS', 'screenWithheldAll'],
  'scripts/lib/genpage-sdk.js': ['GUID_RE', 'PRE_WRITE_REFUSALS', 'configJson', 'contentFingerprint', 'dataSourcesOf', 'describeDivergence', 'draftOf', 'entityTablesOfSiteMap',
    'genPagesOfSiteMap', 'genpageError', 'holdsWhatWasSent', 'makeGenpageSdk', 'makeTurnBindingStore', 'missingTableOf', 'normalizeTurnId', 'pageFolderFiles', 'promptTranscript',
    'readTurnRecord', 'sourceText', 'suppliedButBlank', 'unescapePacName', 'watchThrottles', 'writeOutcome'],
  'scripts/lib/app-component-scope.js': ['makeAppComponentScope'],
  'scripts/lib/page-turn-intent.js': ['MIGRATION_ADVICE', 'TURN_INTENT_DOMAIN', 'TURN_RECORD_FORMAT', 'TURN_REQUEST_DOMAIN', 'canonicalJson', 'environmentFingerprint', 'finalTurnIntent',
    'hashEffectiveInputs', 'hashTurnRequest', 'incompleteRecord', 'makeTurnRecord', 'normalizeTurnId', 'normalizeTurnRequest', 'strictJsonCopy', 'turnDifference', 'validateTurnRecord'],
  'scripts/lib/configuration-transport.js': ['configurationSendOnce', 'configurationWriteFacets', 'inConfigurationWrite', 'withConfigurationWrite', 'withConfigurationWriteView'],
  'scripts/lib/app-theme-reads.js': ['HEADER_SETTING', 'IDENTITY_UNPROVEN', 'KEY_ATTRIBUTES', 'MAX_PAGES', 'READ_INCOMPLETE', 'THEME_BASES', 'THEME_SETTING', 'ambientThemeReads',
    'ambientThemeRunFor', 'assertThemeIdentityConstraint', 'assertThemeReadGuard', 'guardAppThemeReads', 'isReadIncomplete', 'isThemeReadGuarded', 'markThemeReadGuarded',
    'readThemeSettingIdentity', 'themeReadFacets', 'themeReadView', 'themeRunsOver', 'withThemeReadScope'],
  'scripts/lib/managed-bindings.js': ['CODES', 'COMPLETION_BASE_BYTES', 'COMPLETION_MAX_BYTES', 'DECLARATION_MAX_BYTES', 'FAMILIES', 'INCARNATIONS_KEPT', 'MAX_BYTES', 'PREFIX',
    'PREPARE_RESERVE_BYTES', 'REQUEST_SHAPES', 'RETIRED_GROUPS_KEPT', 'ROOT_KIND', 'ROW_FAMILIES', 'ROW_PROOF_SCHEMA', 'ROW_TABLE', 'SCHEMA_VERSION_ROWS', 'attemptProvenUnsent',
    'blockedPublication', 'checkCompletionBytes', 'checkDeclaration', 'classifyPersisted', 'dashboardCreateAcknowledged', 'dashboardCreateResumable', 'discoverManagedStore',
    'isStoreEnvironment', 'managedManifestView', 'openManagedBindings', 'openManagedContext', 'parseEnvelope', 'publicationRemedy', 'publicationRiskApproval', 'readManagedManifest',
    'readOnlyCapture', 'resumableCreate', 'rootCreateAcknowledged', 'storeFileName'],
  'scripts/lib/record-lease.js': ['LEASE_ATTEMPTS', 'LEASE_WAIT_MS', 'withRecordLease'],
  'scripts/lib/publication-barrier.js': ['createPublicationBarrier', 'createWithholdAllBarrier', 'describeWithheld', 'describeWithheldApp'],
  'scripts/lib/publication-permits.js': ['permitFacets', 'permitFor', 'permitRecord'],
  'scripts/lib/persona-restore.js': ['JOB_NAME', 'createPersonaProver'],
  'scripts/lib/managed-fragments.js': ['FRAGMENTS_FORMAT', 'FRAGMENTS_KIND', 'fragmentsText', 'settleFragments', 'stubPersona', 'stubWebResource'],
  'scripts/lib/declared-form-io.js': ['committedUnits', 'readLiveForm', 'readManagedFormFile', 'readVerifyManifest', 'restoreManagedForms'],
  'scripts/lib/declared-view-io.js': ['restoreManagedViews', 'viewDeclarationFromLive'],
  'scripts/lib/declared-chart-io.js': ['chartDeclarationFromLive', 'restoreManagedCharts'],
  'scripts/lib/declared-dashboard-io.js': ['dashboardProofIssues', 'readLiveDashboard', 'restoreManagedDashboards', 'verifyDeclaredDashboard'],
  'scripts/lib/declared-rule-io.js': ['declaredRulesByKey', 'readLiveRule', 'restoreManagedRules', 'ruleProofIssues', 'verifyDeclaredRule'],
  'scripts/lib/declared-bpf-io.js': ['bpfProofIssues', 'declaredBpfsByKey', 'readLiveBpf', 'restoreManagedBpfs', 'verifyDeclaredBpf'],
  'scripts/lib/verify-spec.js': ['appShellReferencesPage', 'hasElement', 'layoutColumnNames', 'liveNavEntries', 'notesHostInspector', 'parseFetchXml', 'subareaDashboardHasLauncher', 'subareaHasDashboard', 'subareaHasGenPage', 'verifySpec'],
  'scripts/lib/managed-standalone-fence.js': ['APP_WRITE_WITHHELD', 'assertStandaloneAppWrite', 'createUnreadableStoreBarrier', 'openStandaloneAppWriteFence',
    'openStandaloneManagedFence', 'rereadManagedFence'],
};

// The order of an old path's exports where it was pinned (`Object.keys` of the released module): a caller that walks them finds
// them in the order it did.
const ORDER = {
  'scripts/lib/configuration-transport.js': ['withConfigurationWrite', 'withConfigurationWriteView', 'configurationSendOnce', 'inConfigurationWrite', 'configurationWriteFacets'],
  'scripts/lib/app-theme-reads.js': ['guardAppThemeReads', 'markThemeReadGuarded', 'isThemeReadGuarded', 'assertThemeReadGuard', 'withThemeReadScope', 'themeReadFacets',
    'themeReadView', 'ambientThemeReads', 'ambientThemeRunFor', 'themeRunsOver', 'THEME_BASES', 'isReadIncomplete', 'assertThemeIdentityConstraint',
    'readThemeSettingIdentity', 'READ_INCOMPLETE', 'IDENTITY_UNPROVEN', 'MAX_PAGES', 'THEME_SETTING', 'HEADER_SETTING', 'KEY_ATTRIBUTES'],
  'scripts/lib/publication-barrier.js': ['createPublicationBarrier', 'createWithholdAllBarrier', 'describeWithheld', 'describeWithheldApp'],
  'scripts/lib/publication-permits.js': ['permitRecord', 'permitFor', 'permitFacets'],
  'scripts/lib/verify-spec.js': ['verifySpec', 'hasElement', 'subareaHasDashboard', 'subareaDashboardHasLauncher', 'liveNavEntries', 'subareaHasGenPage', 'appShellReferencesPage',
    'layoutColumnNames', 'parseFetchXml', 'notesHostInspector'],
  'scripts/lib/managed-standalone-fence.js': ['openStandaloneManagedFence', 'assertStandaloneAppWrite', 'openStandaloneAppWriteFence', 'rereadManagedFence',
    'createUnreadableStoreBarrier', 'APP_WRITE_WITHHELD'],
};
for (const [file, names] of Object.entries(ORDER)) {
  test(`the exports of ${file} are in the order they were before the move`, () => {
    assert.deepEqual(Object.keys(require(path.join(__dirname, '..', '..', file))), names);
  });
}

for (const [file, names] of Object.entries(RELEASED)) {
  test(`an ES-module importer of ${file} finds the named exports it found before the move`, async () => {
    const namespace = await import(pathToFileURL(path.join(__dirname, '..', '..', file)).href);
    assert.deepEqual(Object.keys(namespace).filter((k) => k !== 'default' && k !== 'module.exports').sort(), names);
    assert.deepEqual(Object.keys(require(path.join(__dirname, '..', '..', file))).sort(), names);
  });
}

// What each export of an old path IS, read by the same script from the released module: its typeof and, for a function,
// `length/kind/name`, the kind `new` where Reflect.construct accepts it as a constructor (an ordinary function) and `call` where it
// does not (an arrow, a method or an async function). A caller that constructs, reads `.length` or `.name` finds what it found.
const SHAPES = {
  'scripts/lib/workflow-drive.js': {
    ACTIVE: 'string', COMPLETION_TOO_LARGE: 'string', DRAFT: 'string', HASH_BOUND: 'string', NAME_BOUND: 'string', STATE_BODY: 'object',
    activationDraftAt: '3/call/activationDraftAt', answeredRefusal: '1/new/answeredRefusal', bindWorkflowPort: '1/new/bindWorkflowPort',
    causeChain: '1/new/causeChain', coded: '2/new/coded', completionBytesFor: '1/new/completionBytesFor', completionWithin: '4/new/completionWithin',
    createCopyGuard: '1/new/createCopyGuard', createWorkflowDriver: '1/new/createWorkflowDriver', isTypedFinal: '1/call/isTypedFinal',
    leavesOutcomeOpen: '1/new/leavesOutcomeOpen', workflowLifecycleRunner: '1/new/workflowLifecycleRunner', workflowPortBound: '1/new/workflowPortBound',
  },
  'scripts/lib/rule-settlement.js': {
    EDIT_REFUSED_REMEDY: 'string', PROOF_SCHEMA: 'string', compileRuleIntent: '1/new/compileRuleIntent', editsOf: '2/new/editsOf',
    isAvailabilityRefusal: '1/new/isAvailabilityRefusal', isDeclaredRule: '1/new/isDeclaredRule', projectRule: '1/new/projectRule', ruleKey: '1/new/ruleKey',
    ruleShapeErrors: '1/new/ruleShapeErrors', settleDeclaredRule: '1/call/settleDeclaredRule', validateDeclaredRule: '2/new/validateDeclaredRule',
    wholeBodyErrors: '2/new/wholeBodyErrors',
  },
  'scripts/lib/bpf-settlement.js': {
    EDIT_REFUSED_REMEDY: 'string', PROOF_SCHEMA: 'string', bpfKey: '1/call/bpfKey', editsOf: '2/new/editsOf', isDeclaredBpf: '1/call/isDeclaredBpf',
    projectBpf: '1/new/projectBpf', settleDeclaredBpf: '1/call/settleDeclaredBpf', structureErrors: '2/new/structureErrors',
    validateDeclaredBpf: '1/new/validateDeclaredBpf', wholeBodyErrors: '2/new/wholeBodyErrors',
  },
  'scripts/lib/publication-pin-screen.js': {
    answerTo: '1/new/answerTo', bodyText: '1/new/bodyText', headerValue: '2/new/headerValue', isBatchPath: '1/call/isBatchPath',
    isReadMethod: '1/call/isReadMethod', pathnameOf: '1/new/pathnameOf', pinPathOf: '1/new/pinPathOf', screenPinnedBatch: '3/new/screenPinnedBatch',
    screenPinnedWrite: '6/new/screenPinnedWrite',
  },
  'scripts/lib/withhold-all-batch.js': {
    MAX_BATCH_PARTS: 'number', MAX_BATCH_TEXT: 'number', MAX_XML_ELEMENTS: 'number', screenWithheldAll: '4/new/screenWithheldAll',
  },
  'scripts/lib/build-writer/entry.js': { runSdkBuild: '1/call/runSdkBuild' },
  'scripts/lib/build-writer/run.js': { runSdkBuildPhases: '8/call/runSdkBuildPhases' },
  'scripts/lib/build-writer/steps.js': { BUILD_STEPS: 'object', driveBuildSteps: '3/call/driveBuildSteps' },
  'scripts/lib/build-writer/run-feature-state.js': { setupFeatureState: '1/new/setupFeatureState' },
  'scripts/lib/genpage-sdk.js': {
    GUID_RE: 'object', PRE_WRITE_REFUSALS: 'object', configJson: '1/new/configJson', contentFingerprint: '1/new/contentFingerprint', dataSourcesOf: '1/new/dataSourcesOf',
    describeDivergence: '2/new/describeDivergence', draftOf: '1/new/draftOf', entityTablesOfSiteMap: '1/new/entityTablesOfSiteMap', genPagesOfSiteMap: '1/new/genPagesOfSiteMap',
    genpageError: '1/new/genpageError', holdsWhatWasSent: '2/new/holdsWhatWasSent', makeGenpageSdk: '1/new/makeGenpageSdk', makeTurnBindingStore: '1/call/makeTurnBindingStore',
    missingTableOf: '2/new/missingTableOf', normalizeTurnId: '1/new/normalizeTurnId', pageFolderFiles: '1/new/pageFolderFiles', promptTranscript: '1/new/promptTranscript',
    readTurnRecord: '2/call/readTurnRecord', sourceText: '1/new/sourceText', suppliedButBlank: '1/new/suppliedButBlank', unescapePacName: '1/new/unescapePacName',
    watchThrottles: '2/new/watchThrottles', writeOutcome: '1/new/writeOutcome',
  },
  'scripts/lib/app-component-scope.js': { makeAppComponentScope: '0/new/makeAppComponentScope' },
  'scripts/lib/configuration-transport.js': {
    configurationSendOnce: '3/new/configurationSendOnce', configurationWriteFacets: '0/new/configurationWriteFacets', inConfigurationWrite: '0/call/inConfigurationWrite',
    withConfigurationWrite: '1/new/withConfigurationWrite', withConfigurationWriteView: '1/new/withConfigurationWriteView',
  },
  'scripts/lib/app-theme-reads.js': {
    HEADER_SETTING: 'string', IDENTITY_UNPROVEN: 'string', KEY_ATTRIBUTES: 'object', MAX_PAGES: 'number', READ_INCOMPLETE: 'string', THEME_BASES: 'object',
    THEME_SETTING: 'string', ambientThemeReads: 'object', ambientThemeRunFor: '1/new/ambientThemeRunFor', assertThemeIdentityConstraint: '1/call/assertThemeIdentityConstraint',
    assertThemeReadGuard: '1/new/assertThemeReadGuard', guardAppThemeReads: '1/new/guardAppThemeReads', isReadIncomplete: '1/new/isReadIncomplete',
    isThemeReadGuarded: '1/call/isThemeReadGuarded', markThemeReadGuarded: '2/new/markThemeReadGuarded', readThemeSettingIdentity: '3/call/readThemeSettingIdentity',
    themeReadFacets: '2/new/themeReadFacets', themeReadView: '2/new/themeReadView', themeRunsOver: '1/new/themeRunsOver', withThemeReadScope: '3/new/withThemeReadScope',
  },
  'scripts/lib/managed-bindings.js': {
    CODES: 'object', COMPLETION_BASE_BYTES: 'number', COMPLETION_MAX_BYTES: 'number', DECLARATION_MAX_BYTES: 'number', FAMILIES: 'object', INCARNATIONS_KEPT: 'number',
    MAX_BYTES: 'number', PREFIX: 'string', PREPARE_RESERVE_BYTES: 'number', REQUEST_SHAPES: 'object', RETIRED_GROUPS_KEPT: 'number', ROOT_KIND: 'object', ROW_FAMILIES: 'object',
    ROW_PROOF_SCHEMA: 'string', ROW_TABLE: 'object', SCHEMA_VERSION_ROWS: 'number', attemptProvenUnsent: '2/new/attemptProvenUnsent', blockedPublication: '2/call/blockedPublication',
    checkCompletionBytes: '1/new/checkCompletionBytes', checkDeclaration: '3/new/checkDeclaration', classifyPersisted: '1/new/classifyPersisted',
    dashboardCreateAcknowledged: '1/new/dashboardCreateAcknowledged', dashboardCreateResumable: '3/new/dashboardCreateResumable', discoverManagedStore: '1/new/discoverManagedStore',
    isStoreEnvironment: '1/new/isStoreEnvironment', managedManifestView: '1/new/managedManifestView', openManagedBindings: '1/new/openManagedBindings',
    openManagedContext: '0/new/openManagedContext', parseEnvelope: '2/new/parseEnvelope', publicationRemedy: '2/call/publicationRemedy',
    publicationRiskApproval: '2/call/publicationRiskApproval', readManagedManifest: '1/new/readManagedManifest', readOnlyCapture: '2/new/readOnlyCapture',
    resumableCreate: '3/new/resumableCreate', rootCreateAcknowledged: '1/new/rootCreateAcknowledged', storeFileName: '3/new/storeFileName',
  },
  'scripts/lib/record-lease.js': { LEASE_ATTEMPTS: 'number', LEASE_WAIT_MS: 'number', withRecordLease: '3/new/withRecordLease' },
  'scripts/lib/publication-barrier.js': {
    createPublicationBarrier: '0/call/createPublicationBarrier', createWithholdAllBarrier: '1/call/createWithholdAllBarrier',
    describeWithheld: '1/new/describeWithheld', describeWithheldApp: '1/new/describeWithheldApp',
  },
  'scripts/lib/publication-permits.js': { permitFacets: '2/new/permitFacets', permitFor: '4/new/permitFor', permitRecord: '1/new/permitRecord' },
  'scripts/lib/verify-spec.js': {
    appShellReferencesPage: '2/new/appShellReferencesPage', hasElement: '3/new/hasElement', layoutColumnNames: '1/new/layoutColumnNames', liveNavEntries: '1/new/liveNavEntries',
    notesHostInspector: '3/new/notesHostInspector', parseFetchXml: '1/new/parseFetchXml', subareaDashboardHasLauncher: '2/new/subareaDashboardHasLauncher',
    subareaHasDashboard: '2/new/subareaHasDashboard', subareaHasGenPage: '2/new/subareaHasGenPage', verifySpec: '2/call/verifySpec',
  },
};

// The functions of an old path that were native async functions before the move: a caller that tells one by its constructor (or that
// relies on a synchronous throw becoming a rejection) finds what it found.
const ASYNC = {
  'scripts/lib/build-writer/entry.js': ['runSdkBuild'],
  'scripts/lib/build-writer/run.js': ['runSdkBuildPhases'],
  'scripts/lib/build-writer/steps.js': ['driveBuildSteps'],
  'scripts/lib/build-writer/run-feature-state.js': [],
  'scripts/lib/genpage-sdk.js': ['readTurnRecord'],
  'scripts/lib/app-component-scope.js': [],
  'scripts/lib/configuration-transport.js': [],
  'scripts/lib/app-theme-reads.js': ['assertThemeIdentityConstraint', 'readThemeSettingIdentity'],
  'scripts/lib/managed-bindings.js': [],
  'scripts/lib/record-lease.js': [],
  'scripts/lib/publication-barrier.js': [],
  'scripts/lib/publication-permits.js': [],
  'scripts/lib/verify-spec.js': ['verifySpec'],
};
for (const [file, names] of Object.entries(ASYNC)) {
  test(`the async functions of ${file} are still native async functions`, () => {
    const mod = require(path.join(__dirname, '..', '..', file));
    const asyncNames = Object.keys(mod).filter((k) => typeof mod[k] === 'function' && mod[k].constructor && mod[k].constructor.name === 'AsyncFunction').sort();
    assert.deepEqual(asyncNames, names);
  });
}
const shapeOf = (v) => {
  if (typeof v !== 'function') return typeof v;
  let constructible = true;
  try { Reflect.construct(String, [], v); } catch { constructible = false; }
  return `${v.length}/${constructible ? 'new' : 'call'}/${v.name}`;
};

for (const [file, shapes] of Object.entries(SHAPES)) {
  test(`every export of ${file} is the kind of value, of the length and name, it was before the move`, () => {
    const mod = require(path.join(__dirname, '..', '..', file));
    assert.deepEqual(Object.fromEntries(Object.keys(mod).sort().map((k) => [k, shapeOf(mod[k])])), shapes);
  });
}
