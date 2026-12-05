'use strict'; // @test area=architecture layer=entry kind=pin
// A module that moved into engine/ keeps a Node binding at its old path, and an ES-module importer of that path
// (`import { planTeardown } from '…/scripts/host/sdk-teardown.js'`) must find the same named exports it found before the move. Node
// learns the names of a CommonJS module by reading its source (it does not run it first), so a binding that builds `module.exports`
// by spreading or re-exporting another module hides the names; the binding writes them out. The lists below were read, the same way,
// from each released module before it moved; `default` and `module.exports` are what Node adds to every CommonJS module.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const RELEASED = {
  // Kept at the paths released versions told makers to run or read (helpers/released-paths.js). Each kept file IS its module's export
  // object (`module.exports = require(...)`), so require() gives these keys; an ES module sees what Node reads through that re-export (LEXED).
  'scripts/lib/feature-flags.js': ['FLAGS', 'FLAGS_PATH', 'KNOWN_FLAGS', 'dataverseOperationsDisabledMessage', 'describe', 'envVarName', 'exitIfDataverseOperationsDisabled',
    'isDataverseOperationsEnabled', 'isEnabled', 'parseBool', 'validateFlags'],
  'scripts/lib/supported-dependencies.js': ['DEFAULT_DEV_KEYS', 'DEFAULT_RUNTIME_KEYS', 'DEV_DEPENDENCIES', 'FEATURE_DEV_KEYS', 'FEATURE_RUNTIME_KEYS', 'RUNTIME_DEPENDENCIES',
    'buildDependencyMap', 'buildDevDependencyMap'],
  'scripts/lib/spec-lint.js': ['KNOWN_FILTER_OPS', 'NO_VALUE_OPS', 'lintAppSpec'],
  'scripts/lib/dataverse-operations.js': ['AUTHORING_CODES', 'CATALOGUE_VERSION', 'REVIEWED_OPERATION_NAMES', 'getDataverseOperationCatalogue', 'getReviewedDataverseOperation',
    'toActionBinding', 'validateReviewedDataverseBinding'],
  'scripts/host/sdk-teardown.js': ['KIND_HANDLERS', 'deleteStep', 'odataStr', 'planTeardown', 'runTeardown', 'teardownHandlers'],
  'scripts/host/data-fix-runner.js': ['DataFixRunnerError', 'MAX_ROWS', 'OPERATIONS_DIR', 'OPERATION_SUCCESS', 'applyApprovedPlan', 'approvePlan', 'canonical', 'checkRequest', 'planDataFix', 'readIdentity', 'resumeRemaining', 'revertApplied'],
  'scripts/host/translation-labels.js': ['CAPTION_COLUMN', 'LABELS_SHEET', 'WORKBOOK_ENTRY', 'isTranslationExport', 'parseTranslationWorkbook', 'readTranslationLabels', 'settleCaption'],
  'scripts/host/push-preview.js': ['DISCLAIMER', 'PREVIEW_TYPES', 'preparePushPreview', 'previewItemsFromPlan', 'previewPreparedArtifacts', 'runPushPreview', 'summarizePreview', 'validatePreviewItems'],
  'scripts/host/ordinary-view-continuation.js': ['PREFIX', 'amendRecord', 'assertClear', 'forBuild', 'holdsDraftFile', 'readRecord'],
  'scripts/host/build-writer/binding-groups.js': ['openBuildBindingGroups', 'protectedConfigurationInPlay'],
  'scripts/host/build-writer/run.js': ['runSdkBuildPhases'],
  'scripts/host/build-writer/steps.js': ['BUILD_STEPS', 'driveBuildSteps'],
  'scripts/host/managed-feature-contract.js': ['CREATION_RECORD_UNSETTLED', 'LAYER_READER_MISSING', 'PUBLICATION_REFUSED', 'PUBLICATION_SETTLE_DELAYS_MS', 'PUBLICATION_UNCONFIRMED', 'PUBLICATION_UNVERIFIED',
    'WORKFLOW_EDIT_REFUSED', 'WORKFLOW_EFFECT_FULFILLED', 'attemptProvenUnsent', 'confirmUncertainPublication', 'createAnswered', 'createAttemptSendObserver', 'dataverseErrorCode',
    'editSwitchRequired', 'existingRowDispatches', 'notStartedAnswer', 'publishAnswerProvesPublication', 'publishManagedScope', 'receiptOwns', 'receiptRefused', 'rowsCreatedByAttempt',
    'runManagedFeature', 'settleDelays', 'settleSleep', 'withWorkflowEffect'],
  'scripts/host/dashboard-create-answers.js': ['canonicalOperationPath', 'createAnswered', 'dataverseErrorCode', 'headerOf', 'jsonObjectOf', 'notStartedAnswer', 'plainGuid', 'receiptOwns', 'receiptRefused'],
  // Released, Node saw only MISMATCH, WORKFLOW_STATES and requestBodySha256 here (the export list turns to member expressions after
  // them); the binding now writes all fifteen out, so an importer finds those three and the rest.
  'scripts/host/workflow-effect-context.js': ['MISMATCH', 'WORKFLOW_STATES', 'apiPath', 'batchParts', 'classifyWorkflowRequest', 'createRunWorkflowEffectGate', 'createWorkflowEffectGate',
    'currentWorkflowContext', 'currentWorkflowEffect', 'headerValue', 'parseBatch', 'requestBodySha256', 'runWithWorkflowEffect', 'withWorkflowEffectView', 'workflowEffectFacets'],
  'engine/features/dashboards/dashboard-create-reopen.js': ['provenRefusedCreate', 'rateLimitedWords', 'reopenedDraft'],
  'scripts/host/dashboard-recovery-workspace.js': ['boundCoordinator', 'boundRunner', 'createWiring', 'declaredScope', 'permitFacet', 'publisherOf', 'readRetainedCopy', 'requestRetainedDigest',
    'requireRetainedPresent', 'retainedAdoption', 'runnerOf', 'unknownWrite', 'unknownWriteMessage', 'unknownWriteStop', 'unsentCopyMessage', 'withDashboardWorkspaceScope'],
  'scripts/host/dashboard-reconcile.js': ['KIND', 'OWNED_PARAMS', 'PROOF_SCHEMA', 'TILE_KIND', 'canonicalDeclaration', 'committedDeclaration', 'committedProjectionInput', 'dashboardKey',
    'isDeclaredDashboard', 'layoutOf', 'liveTile', 'preservationMatches', 'projectDashboard', 'publishDeclaredDashboard', 'seedInPlace', 'settleDeclaredDashboard', 'validateDeclaredDashboard'],
  'scripts/host/dashboard-plain-publication.js': ['classifyCreateAnswer', 'consumeOrdinaryClaim', 'openPlainDashboardPublication', 'readSavedSystemForm', 'recoverRecordedDashboard'],
  'scripts/host/form-layout-reconcile.js': ['FAMILY', 'PROOF_SCHEMA', 'declaredHostsOf', 'declaredLayoutOf', 'declaredOptions', 'declaredSlotRows', 'formCatalogIntent', 'formLayoutKey',
    'formProjection', 'hydrateDeclaredForm', 'isDeclaredForm', 'packDeclaredLayout', 'planDeclaredFormLayout', 'projectFormComposite', 'proveFormComposite', 'publishDeclaredFormTable',
    'reconcileDeclaredForm', 'verifyDeclaredForm'],
  'scripts/host/workflow-drive.js': ['ACTIVE', 'COMPLETION_TOO_LARGE', 'DRAFT', 'HASH_BOUND', 'NAME_BOUND', 'STATE_BODY', 'activationDraftAt', 'answeredRefusal',
    'bindWorkflowPort', 'causeChain', 'coded', 'completionBytesFor', 'completionWithin', 'createCopyGuard', 'createWorkflowDriver', 'isTypedFinal', 'leavesOutcomeOpen',
    'workflowLifecycleRunner', 'workflowPortBound'],
  'scripts/host/rule-settlement.js': ['EDIT_REFUSED_REMEDY', 'PROOF_SCHEMA', 'compileRuleIntent', 'editsOf', 'isAvailabilityRefusal', 'isDeclaredRule', 'projectRule',
    'ruleKey', 'ruleShapeErrors', 'settleDeclaredRule', 'validateDeclaredRule', 'wholeBodyErrors'],
  'scripts/host/bpf-settlement.js': ['EDIT_REFUSED_REMEDY', 'PROOF_SCHEMA', 'bpfKey', 'editsOf', 'isDeclaredBpf', 'projectBpf', 'settleDeclaredBpf', 'structureErrors',
    'validateDeclaredBpf', 'wholeBodyErrors'],
  'scripts/host/managed-scope-publisher.js': ['createManagedTablePublisher'],
  'scripts/host/view-publication-recovery.js': ['visit'],
  'scripts/host/creates-stable-build.js': ['PROOF_SCHEMA', 'SHIPPED_KINDS', 'createStableCreates', 'stableIntents', 'stableViewIdentityFor'],
  'engine/managed/managed-create-set-scope.js': ['CREATE_SET_FACET', 'MISMATCH', 'closeCreateSet', 'createSetFacets', 'createSetView', 'openCreateSet'],
  'scripts/host/managed-create-batch.js': ['MAX_BATCH_PARTS', 'ROLES', 'batchConfig', 'constituentFault', 'parseCustomApiChangeset', 'readChangesetAnswer'],
  'scripts/host/managed-create-transport.js': ['MISMATCH', 'answerOf', 'composeWriteGates', 'createDeferredManagedCreateGate', 'inManagedCreateSet', 'managedCreateSetFacets',
    'runWithManagedCreateSet', 'sentProjection', 'withManagedCreateSetView'],
  'scripts/host/managed-create-context.js': ['CODES', 'acceptSaved', 'buildRowPlan', 'classifyRecovery', 'createManagedCreateContext', 'defaultApprovalToken', 'expectedOf',
    'protectedConfigurationFor'],
  'scripts/host/creates-port.js': ['ALREADY_EXISTS', 'createCompositeCreatesPort', 'createCompositePortForSpec', 'createCreatesPort', 'createCreatesPortForSpec', 'createIntentCatalog',
    'interpretCompositePush', 'interpretPushResult', 'markPreSend', 'primaryDispatchEvidence'],
  'scripts/host/stable-view-refusal.js': ['acceptRefusal', 'fileOf', 'heldPlan', 'heldRefusal', 'heldStop', 'keptDraft', 'keptRefusedDraft', 'pendingAdvice', 'placeOf', 'readAt',
    'refusedStop', 'resumeReader', 'retireRefusal', 'underLease', 'unproved'],
  'scripts/host/managed-checked-run.js': ['answeredBy', 'checkedRunOf', 'sealCheckedRun'],
  'scripts/host/connection-inventory-refusals.js': ['inventoryRefusal', 'isInventoryRefusal'],
  'scripts/host/publication-pin-screen.js': ['answerTo', 'bodyText', 'headerValue', 'isBatchPath', 'isReadMethod', 'pathnameOf', 'pinPathOf', 'screenPinnedBatch', 'screenPinnedWrite'],
  'scripts/host/withhold-all-batch.js': ['MAX_BATCH_PARTS', 'MAX_BATCH_TEXT', 'MAX_XML_ELEMENTS', 'screenWithheldAll'],
  'scripts/host/genpage-sdk.js': ['GUID_RE', 'PRE_WRITE_REFUSALS', 'configJson', 'contentFingerprint', 'dataSourcesOf', 'describeDivergence', 'draftOf', 'entityTablesOfSiteMap',
    'genPagesOfSiteMap', 'genpageError', 'holdsWhatWasSent', 'makeGenpageSdk', 'makeTurnBindingStore', 'missingTableOf', 'normalizeTurnId', 'pageFolderFiles', 'promptTranscript',
    'readTurnRecord', 'sourceText', 'suppliedButBlank', 'unescapePacName', 'watchThrottles', 'writeOutcome'],
  'scripts/host/app-component-scope.js': ['makeAppComponentScope'],
  'scripts/host/page-turn-intent.js': ['MIGRATION_ADVICE', 'TURN_INTENT_DOMAIN', 'TURN_RECORD_FORMAT', 'TURN_REQUEST_DOMAIN', 'canonicalJson', 'environmentFingerprint', 'finalTurnIntent',
    'hashEffectiveInputs', 'hashTurnRequest', 'incompleteRecord', 'makeTurnRecord', 'normalizeTurnId', 'normalizeTurnRequest', 'strictJsonCopy', 'turnDifference', 'validateTurnRecord'],
  'scripts/host/configuration-transport.js': ['configurationSendOnce', 'configurationWriteFacets', 'inConfigurationWrite', 'withConfigurationWrite', 'withConfigurationWriteView'],
  'scripts/host/app-theme-reads.js': ['HEADER_SETTING', 'IDENTITY_UNPROVEN', 'KEY_ATTRIBUTES', 'MAX_PAGES', 'READ_INCOMPLETE', 'THEME_BASES', 'THEME_SETTING', 'ambientThemeReads',
    'ambientThemeRunFor', 'assertThemeIdentityConstraint', 'assertThemeReadGuard', 'guardAppThemeReads', 'isReadIncomplete', 'isThemeReadGuarded', 'markThemeReadGuarded',
    'readThemeSettingIdentity', 'themeReadFacets', 'themeReadView', 'themeRunsOver', 'withThemeReadScope'],
  'scripts/host/managed-bindings.js': ['CODES', 'COMPLETION_BASE_BYTES', 'COMPLETION_MAX_BYTES', 'DECLARATION_MAX_BYTES', 'FAMILIES', 'INCARNATIONS_KEPT', 'MAX_BYTES', 'PREFIX',
    'PREPARE_RESERVE_BYTES', 'REQUEST_SHAPES', 'RETIRED_GROUPS_KEPT', 'ROOT_KIND', 'ROW_FAMILIES', 'ROW_PROOF_SCHEMA', 'ROW_TABLE', 'SCHEMA_VERSION_ROWS', 'attemptProvenUnsent',
    'blockedPublication', 'checkCompletionBytes', 'checkDeclaration', 'classifyPersisted', 'dashboardCreateAcknowledged', 'dashboardCreateResumable', 'discoverManagedStore',
    'isStoreEnvironment', 'managedManifestView', 'openManagedBindings', 'openManagedContext', 'parseEnvelope', 'publicationRemedy', 'publicationRiskApproval', 'readManagedManifest',
    'readOnlyCapture', 'resumableCreate', 'rootCreateAcknowledged', 'storeFileName'],
  'scripts/host/record-lease.js': ['LEASE_ATTEMPTS', 'LEASE_WAIT_MS', 'withRecordLease'],
  'scripts/host/publication-barrier.js': ['createPublicationBarrier', 'createWithholdAllBarrier', 'describeWithheld', 'describeWithheldApp'],
  'scripts/host/managed-fragments.js': ['FRAGMENTS_FORMAT', 'FRAGMENTS_KIND', 'fragmentsText', 'settleFragments', 'stubPersona', 'stubWebResource'],
  'scripts/host/declared-form-io.js': ['committedUnits', 'readLiveForm', 'readManagedFormFile', 'readVerifyManifest', 'restoreManagedForms'],
  'scripts/host/declared-view-io.js': ['restoreManagedViews', 'viewDeclarationFromLive'],
  'scripts/host/declared-chart-io.js': ['chartDeclarationFromLive', 'restoreManagedCharts'],
  'scripts/host/declared-dashboard-io.js': ['dashboardProofIssues', 'readLiveDashboard', 'restoreManagedDashboards', 'verifyDeclaredDashboard'],
  'scripts/host/declared-rule-io.js': ['declaredRulesByKey', 'readLiveRule', 'restoreManagedRules', 'ruleProofIssues', 'verifyDeclaredRule'],
  'scripts/host/declared-bpf-io.js': ['bpfProofIssues', 'declaredBpfsByKey', 'readLiveBpf', 'restoreManagedBpfs', 'verifyDeclaredBpf'],
  'scripts/host/verify-spec.js': ['appShellReferencesPage', 'hasElement', 'layoutColumnNames', 'liveNavEntries', 'notesHostInspector', 'parseFetchXml', 'subareaDashboardHasLauncher', 'subareaHasDashboard', 'subareaHasGenPage', 'verifySpec'],
  // Released, Node saw only the first 25 of these here (the export list turns to an inline function after them); the binding now writes all
  // of them out, so an importer finds those and the rest. Released, Node saw only familyAnswer of the body creates and nothing of the
  // create bridge (each spread its table's functions in); both bindings now write them out.
  'scripts/host/configuration-artifacts.js': [
    'CHILD_MEMBERSHIP_TABLES', 'CLASSIC_MEMBERSHIP_TYPES', 'CONFIGURATION_CREATE_KINDS', 'CONFIGURATION_MIN_VERSION', 'MAX_PUBLISHED_RULES_PER_TABLE',
    'MEMBERSHIP_TABLES', 'applyConfiguration', 'applyConnectionReferences', 'applyCustomApis', 'applyDuplicateRules', 'applyEnvironmentVariables',
    'applySolutionVersion', 'authorizeFlags', 'buildArtifact', 'canonicalConfigurationJson', 'classifyFailure', 'configurationAcceptsPort',
    'configurationAuthorizationKeys', 'configurationBlocking', 'configurationContext', 'configurationCreateHaltOf', 'configurationCreateIntents',
    'configurationCreates', 'configurationDestructive', 'configurationHaltMessage', 'configurationIntentOf', 'configurationManagedRecords',
    'configurationPageBlockers', 'configurationPlanItems', 'configurationReadiness', 'configurationStableCreates', 'configurationTeardownNotes',
    'connectionInventory', 'describes', 'hasConfigurationDefinitions', 'hasConfigurationFields', 'normalCondition', 'observeConfiguration', 'planConfiguration',
    'planConnectionReferences', 'planCustomApis', 'planDuplicateRules', 'planEnvironmentVariables', 'planSolutionVersion', 'portKeyOf', 'portableIntent',
    'readConfigurationForDownload', 'readDeploymentBindings', 'referenceBinding', 'ruleStatus', 'runConfigurationStep', 'usesConfiguration',
    'validateConfiguration', 'valueRefusedHint', 'verifyConfiguration', 'verifySolutionVersion'],
  'scripts/host/configuration-create-plan.js': [
    'CODES', 'CONFIGURATION_CREATE_KIND_TABLE', 'CONFIGURATION_CREATE_RECEIPT_KIND_TABLE', 'captureConfigurationBaseline', 'classifyConfigurationMutation',
    'compileConfigurationCreateUnit', 'compiledPublicationRequest', 'compiledRowRequest', 'compiledUnitOf', 'deriveConfigurationCreateIds',
    'publicIntentSha256', 'publicPlanSha256', 'publicProjectionFromObserved', 'publicProjectionFromPost', 'validatePublicRow', 'validateRecordedCreateUnit'],
  'scripts/host/configuration-create-bindings.js': [
    'API_BINDINGS', 'API_STEPS', 'DEFAULT_READ_COLUMNS', 'DELETE_CODE', 'EV_TYPES', 'KINDS', 'MATCH_CODES', 'NOT_FOUND_CODE', 'PARAM_TYPES', 'PRIVATE_MISMATCH',
    'acceptResultFor', 'artifactFor', 'classifyConstituent', 'createClassifier', 'createSetClassifier', 'declarationSha256Of', 'decodeConfigurationRow',
    'decodeSelectedRow', 'editShapeOf', 'observe', 'pinApiLabels', 'planOf', 'postPlannedVariableValue', 'projectionOf', 'readAllPages', 'readComponentTypes',
    'readConfigurationConflicts', 'readConfigurationRow', 'readDefaultConfigurationRow', 'readMembers', 'ruleStateOf', 'semanticOf'],
  'scripts/host/configuration-protected-sets.js': [
    'leaseBindingsOf', 'portCheckedAnswer', 'portSetRefusal', 'portValuePair', 'protectedLeasePort', 'protectedOperationSeam', 'sealLeasePorts',
    'sealOperationSeam', 'setThroughPort'],
  'scripts/host/configuration-body-creates.js': [
    'bindBodyCreates', 'bodyCreatesOf', 'familyAnswer'],
  'scripts/host/configuration-create-bridge.js': [
    'attachConfigurationCreateBridge', 'configurationCreateBridgeOf'],
  'scripts/host/managed-standalone-fence.js': ['APP_WRITE_WITHHELD', 'assertStandaloneAppWrite', 'createUnreadableStoreBarrier', 'openStandaloneAppWriteFence',
    'openStandaloneManagedFence', 'rereadManagedFence'],
  'scripts/host/configuration-value-entrance.js': [
    'acceptValueResult', 'classifierFor',
  ],
  'scripts/host/configuration-create-writer.js': [
    'attachConfigurationCreateBridge', 'classifyCreateAcknowledgment', 'classifyNewRulePublicationAcknowledgment', 'configurationCreateBridgeOf',
    'createDefaultConfigurationWriter',
  ],
  'scripts/host/configuration-create-guard.js': [
    'acknowledgeQuarantines', 'assertConfigurationCreatesClear', 'assertTeardownClear', 'configurationWorkOf', 'createDeclarationsOf', 'toBuildHalt',
  ],
  'scripts/host/configuration-build.js': [
    'carriedConfiguration', 'createConfigurationRuntime', 'createEngineConfigurationRuntime', 'namedByPages', 'sweepPendingConfiguration',
  ],
  'scripts/host/configuration-protected.js': [
    'API_EDIT_MESSAGE', 'EDIT_CODE', 'OPT_IN_CODE', 'RULE_EDIT_MESSAGE', 'configurationIdentityOf', 'createProtectedConfiguration', 'editVerdict',
    'optInObligations', 'pendingSweep', 'preflightProtectedConfiguration', 'protectedConfigurationPort', 'protectedVerifyPort', 'restoreProofOf', 'slotOf',
  ],
  'scripts/host/declared-configuration-io.js': [
    'CONFIGURATION_RESTORE_MIN_VERSION', 'restoreManagedConfiguration',
  ],
  'scripts/host/build-lease-ports.js': [
    'READER_CODES', 'createIsolatedReader', 'createLeasePublication', 'createLeaseThemes', 'createLeaseWorkflow', 'createPageAcquirer', 'createPlainFacet',
    'createTerminalOpener', 'readerClient',
  ],
};

// Where the released module's export literal stops Node's CommonJS export detection part-way (a `name: (args) => ...` entry ends
// it), an ES-module importer found only the names before that entry as named exports; it still finds exactly those.
const LEXED = {
  // Released, Node saw only these two in spec-lint.js (a computed `name: Object.freeze(...)` entry stops Node's reader after NO_VALUE_OPS); the engine module it
  // re-exports reads the same, so an ES-module importer of the kept path finds exactly the released names.
  'scripts/lib/spec-lint.js': ['NO_VALUE_OPS', 'lintAppSpec'],
  'scripts/host/configuration-protected.js': [
    'API_EDIT_MESSAGE', 'EDIT_CODE', 'OPT_IN_CODE', 'RULE_EDIT_MESSAGE', 'configurationIdentityOf', 'editVerdict', 'optInObligations', 'pendingSweep',
    'preflightProtectedConfiguration',
  ],
};

// The order of an old path's exports where it was pinned (`Object.keys` of the released module): a caller that walks them finds
// them in the order it did.
const ORDER = {
  'scripts/host/configuration-transport.js': ['withConfigurationWrite', 'withConfigurationWriteView', 'configurationSendOnce', 'inConfigurationWrite', 'configurationWriteFacets'],
  'scripts/host/app-theme-reads.js': ['guardAppThemeReads', 'markThemeReadGuarded', 'isThemeReadGuarded', 'assertThemeReadGuard', 'withThemeReadScope', 'themeReadFacets',
    'themeReadView', 'ambientThemeReads', 'ambientThemeRunFor', 'themeRunsOver', 'THEME_BASES', 'isReadIncomplete', 'assertThemeIdentityConstraint',
    'readThemeSettingIdentity', 'READ_INCOMPLETE', 'IDENTITY_UNPROVEN', 'MAX_PAGES', 'THEME_SETTING', 'HEADER_SETTING', 'KEY_ATTRIBUTES'],
  'scripts/host/publication-barrier.js': ['createPublicationBarrier', 'createWithholdAllBarrier', 'describeWithheld', 'describeWithheldApp'],
  'scripts/host/verify-spec.js': ['verifySpec', 'hasElement', 'subareaHasDashboard', 'subareaDashboardHasLauncher', 'liveNavEntries', 'subareaHasGenPage', 'appShellReferencesPage',
    'layoutColumnNames', 'parseFetchXml', 'notesHostInspector'],
  'scripts/host/configuration-artifacts.js': [
    'CONFIGURATION_CREATE_KINDS', 'configurationAcceptsPort', 'configurationStableCreates', 'configurationCreateIntents', 'configurationCreates',
    'configurationTeardownNotes', 'CONFIGURATION_MIN_VERSION', 'MAX_PUBLISHED_RULES_PER_TABLE', 'usesConfiguration', 'validateConfiguration', 'readDeploymentBindings',
    'planConfiguration', 'planEnvironmentVariables', 'planConnectionReferences', 'planCustomApis', 'planDuplicateRules', 'planSolutionVersion', 'applyConfiguration',
    'applyEnvironmentVariables', 'applyConnectionReferences', 'applyCustomApis', 'applyDuplicateRules', 'applySolutionVersion', 'verifyConfiguration',
    'verifySolutionVersion', 'classifyFailure', 'hasConfigurationFields', 'hasConfigurationDefinitions', 'configurationReadiness', 'observeConfiguration',
    'connectionInventory', 'referenceBinding', 'configurationPageBlockers', 'configurationContext', 'configurationDestructive', 'configurationHaltMessage',
    'valueRefusedHint', 'configurationAuthorizationKeys', 'authorizeFlags', 'runConfigurationStep', 'configurationCreateHaltOf', 'configurationBlocking',
    'configurationPlanItems', 'configurationIntentOf', 'canonicalConfigurationJson', 'configurationManagedRecords', 'readConfigurationForDownload', 'MEMBERSHIP_TABLES',
    'CHILD_MEMBERSHIP_TABLES', 'CLASSIC_MEMBERSHIP_TYPES', 'buildArtifact', 'describes', 'normalCondition', 'portableIntent', 'portKeyOf', 'ruleStatus',
  ],
  'scripts/host/configuration-create-plan.js': [
    'CODES', 'CONFIGURATION_CREATE_KIND_TABLE', 'CONFIGURATION_CREATE_RECEIPT_KIND_TABLE', 'validatePublicRow', 'publicIntentSha256', 'publicPlanSha256',
    'classifyConfigurationMutation', 'deriveConfigurationCreateIds', 'captureConfigurationBaseline', 'compileConfigurationCreateUnit', 'compiledRowRequest',
    'compiledPublicationRequest', 'compiledUnitOf', 'publicProjectionFromPost', 'publicProjectionFromObserved', 'validateRecordedCreateUnit',
  ],
  'scripts/host/configuration-create-bindings.js': [
    'NOT_FOUND_CODE', 'DELETE_CODE', 'PRIVATE_MISMATCH', 'KINDS', 'planOf', 'declarationSha256Of', 'artifactFor', 'acceptResultFor', 'postPlannedVariableValue',
    'createClassifier', 'classifyConstituent', 'createSetClassifier', 'readConfigurationRow', 'readDefaultConfigurationRow', 'DEFAULT_READ_COLUMNS', 'decodeSelectedRow',
    'decodeConfigurationRow', 'pinApiLabels', 'EV_TYPES', 'API_BINDINGS', 'API_STEPS', 'PARAM_TYPES', 'MATCH_CODES', 'readConfigurationConflicts', 'readAllPages',
    'readComponentTypes', 'observe', 'editShapeOf', 'projectionOf', 'semanticOf', 'readMembers', 'ruleStateOf',
  ],
  'scripts/host/configuration-protected-sets.js': [
    'setThroughPort', 'portSetRefusal', 'sealOperationSeam', 'protectedOperationSeam', 'leaseBindingsOf', 'sealLeasePorts', 'protectedLeasePort', 'portValuePair',
    'portCheckedAnswer',
  ],
  'scripts/host/configuration-body-creates.js': [
    'familyAnswer', 'bindBodyCreates', 'bodyCreatesOf',
  ],
  'scripts/host/configuration-create-bridge.js': [
    'attachConfigurationCreateBridge', 'configurationCreateBridgeOf',
  ],
  'scripts/host/managed-standalone-fence.js': ['openStandaloneManagedFence', 'assertStandaloneAppWrite', 'openStandaloneAppWriteFence', 'rereadManagedFence',
    'createUnreadableStoreBarrier', 'APP_WRITE_WITHHELD'],
  'scripts/host/configuration-value-entrance.js': [
    'classifierFor', 'acceptValueResult',
  ],
  'scripts/host/configuration-create-writer.js': [
    'attachConfigurationCreateBridge', 'configurationCreateBridgeOf', 'createDefaultConfigurationWriter', 'classifyCreateAcknowledgment',
    'classifyNewRulePublicationAcknowledgment',
  ],
  'scripts/host/configuration-create-guard.js': [
    'createDeclarationsOf', 'configurationWorkOf', 'assertConfigurationCreatesClear', 'acknowledgeQuarantines', 'assertTeardownClear', 'toBuildHalt',
  ],
  'scripts/host/configuration-build.js': [
    'createConfigurationRuntime', 'createEngineConfigurationRuntime', 'carriedConfiguration', 'sweepPendingConfiguration', 'namedByPages',
  ],
  'scripts/host/configuration-protected.js': [
    'EDIT_CODE', 'OPT_IN_CODE', 'RULE_EDIT_MESSAGE', 'API_EDIT_MESSAGE', 'configurationIdentityOf', 'editVerdict', 'optInObligations', 'pendingSweep',
    'preflightProtectedConfiguration', 'protectedConfigurationPort', 'protectedVerifyPort', 'restoreProofOf', 'slotOf', 'createProtectedConfiguration',
  ],
  'scripts/host/declared-configuration-io.js': [
    'restoreManagedConfiguration', 'CONFIGURATION_RESTORE_MIN_VERSION',
  ],
  'scripts/host/build-lease-ports.js': [
    'createPlainFacet', 'createTerminalOpener', 'createLeasePublication', 'createLeaseThemes', 'createLeaseWorkflow', 'readerClient', 'createPageAcquirer',
    'createIsolatedReader', 'READER_CODES',
  ],
};
for (const [file, names] of Object.entries(ORDER)) {
  test(`the exports of ${file} are in the order they were before the move`, () => {
    assert.deepEqual(Object.keys(require(path.join(__dirname, '..', '..', file))), names);
  });
}

for (const [file, names] of Object.entries(RELEASED)) {
  test(`an ES-module importer of ${file} finds the named exports it found before the move`, async () => {
    const namespace = await import(pathToFileURL(path.join(__dirname, '..', '..', file)).href);
    assert.deepEqual(Object.keys(namespace).filter((k) => k !== 'default' && k !== 'module.exports').sort(), LEXED[file] || names);
    assert.deepEqual(Object.keys(require(path.join(__dirname, '..', '..', file))).sort(), names);
  });
}

// What each export of an old path IS, read by the same script from the released module: its typeof and, for a function,
// `length/kind/name`, the kind `new` where Reflect.construct accepts it as a constructor (an ordinary function) and `call` where it
// does not (an arrow, a method or an async function). A caller that constructs, reads `.length` or `.name` finds what it found.
const SHAPES = {
  'scripts/host/workflow-drive.js': {
    ACTIVE: 'string', COMPLETION_TOO_LARGE: 'string', DRAFT: 'string', HASH_BOUND: 'string', NAME_BOUND: 'string', STATE_BODY: 'object',
    activationDraftAt: '3/call/activationDraftAt', answeredRefusal: '1/new/answeredRefusal', bindWorkflowPort: '1/new/bindWorkflowPort',
    causeChain: '1/new/causeChain', coded: '2/new/coded', completionBytesFor: '1/new/completionBytesFor', completionWithin: '4/new/completionWithin',
    createCopyGuard: '1/new/createCopyGuard', createWorkflowDriver: '1/new/createWorkflowDriver', isTypedFinal: '1/call/isTypedFinal',
    leavesOutcomeOpen: '1/new/leavesOutcomeOpen', workflowLifecycleRunner: '1/new/workflowLifecycleRunner', workflowPortBound: '1/new/workflowPortBound',
  },
  'scripts/host/rule-settlement.js': {
    EDIT_REFUSED_REMEDY: 'string', PROOF_SCHEMA: 'string', compileRuleIntent: '1/new/compileRuleIntent', editsOf: '2/new/editsOf',
    isAvailabilityRefusal: '1/new/isAvailabilityRefusal', isDeclaredRule: '1/new/isDeclaredRule', projectRule: '1/new/projectRule', ruleKey: '1/new/ruleKey',
    ruleShapeErrors: '1/new/ruleShapeErrors', settleDeclaredRule: '1/call/settleDeclaredRule', validateDeclaredRule: '2/new/validateDeclaredRule',
    wholeBodyErrors: '2/new/wholeBodyErrors',
  },
  'scripts/host/bpf-settlement.js': {
    EDIT_REFUSED_REMEDY: 'string', PROOF_SCHEMA: 'string', bpfKey: '1/call/bpfKey', editsOf: '2/new/editsOf', isDeclaredBpf: '1/call/isDeclaredBpf',
    projectBpf: '1/new/projectBpf', settleDeclaredBpf: '1/call/settleDeclaredBpf', structureErrors: '2/new/structureErrors',
    validateDeclaredBpf: '1/new/validateDeclaredBpf', wholeBodyErrors: '2/new/wholeBodyErrors',
  },
  'scripts/host/publication-pin-screen.js': {
    answerTo: '1/new/answerTo', bodyText: '1/new/bodyText', headerValue: '2/new/headerValue', isBatchPath: '1/call/isBatchPath',
    isReadMethod: '1/call/isReadMethod', pathnameOf: '1/new/pathnameOf', pinPathOf: '1/new/pinPathOf', screenPinnedBatch: '3/new/screenPinnedBatch',
    screenPinnedWrite: '6/new/screenPinnedWrite',
  },
  'scripts/host/withhold-all-batch.js': {
    MAX_BATCH_PARTS: 'number', MAX_BATCH_TEXT: 'number', MAX_XML_ELEMENTS: 'number', screenWithheldAll: '4/new/screenWithheldAll',
  },
  'scripts/host/build-writer/run.js': { runSdkBuildPhases: '8/call/runSdkBuildPhases' },
  'scripts/host/build-writer/steps.js': { BUILD_STEPS: 'object', driveBuildSteps: '3/call/driveBuildSteps' },
  'scripts/host/genpage-sdk.js': {
    GUID_RE: 'object', PRE_WRITE_REFUSALS: 'object', configJson: '1/new/configJson', contentFingerprint: '1/new/contentFingerprint', dataSourcesOf: '1/new/dataSourcesOf',
    describeDivergence: '2/new/describeDivergence', draftOf: '1/new/draftOf', entityTablesOfSiteMap: '1/new/entityTablesOfSiteMap', genPagesOfSiteMap: '1/new/genPagesOfSiteMap',
    genpageError: '1/new/genpageError', holdsWhatWasSent: '2/new/holdsWhatWasSent', makeGenpageSdk: '1/new/makeGenpageSdk', makeTurnBindingStore: '1/call/makeTurnBindingStore',
    missingTableOf: '2/new/missingTableOf', normalizeTurnId: '1/new/normalizeTurnId', pageFolderFiles: '1/new/pageFolderFiles', promptTranscript: '1/new/promptTranscript',
    readTurnRecord: '2/call/readTurnRecord', sourceText: '1/new/sourceText', suppliedButBlank: '1/new/suppliedButBlank', unescapePacName: '1/new/unescapePacName',
    watchThrottles: '2/new/watchThrottles', writeOutcome: '1/new/writeOutcome',
  },
  'scripts/host/app-component-scope.js': { makeAppComponentScope: '0/new/makeAppComponentScope' },
  'scripts/host/configuration-transport.js': {
    configurationSendOnce: '3/new/configurationSendOnce', configurationWriteFacets: '0/new/configurationWriteFacets', inConfigurationWrite: '0/call/inConfigurationWrite',
    withConfigurationWrite: '1/new/withConfigurationWrite', withConfigurationWriteView: '1/new/withConfigurationWriteView',
  },
  'scripts/host/app-theme-reads.js': {
    HEADER_SETTING: 'string', IDENTITY_UNPROVEN: 'string', KEY_ATTRIBUTES: 'object', MAX_PAGES: 'number', READ_INCOMPLETE: 'string', THEME_BASES: 'object',
    THEME_SETTING: 'string', ambientThemeReads: 'object', ambientThemeRunFor: '1/new/ambientThemeRunFor', assertThemeIdentityConstraint: '1/call/assertThemeIdentityConstraint',
    assertThemeReadGuard: '1/new/assertThemeReadGuard', guardAppThemeReads: '1/new/guardAppThemeReads', isReadIncomplete: '1/new/isReadIncomplete',
    isThemeReadGuarded: '1/call/isThemeReadGuarded', markThemeReadGuarded: '2/new/markThemeReadGuarded', readThemeSettingIdentity: '3/call/readThemeSettingIdentity',
    themeReadFacets: '2/new/themeReadFacets', themeReadView: '2/new/themeReadView', themeRunsOver: '1/new/themeRunsOver', withThemeReadScope: '3/new/withThemeReadScope',
  },
  'scripts/host/managed-bindings.js': {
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
  'scripts/host/record-lease.js': { LEASE_ATTEMPTS: 'number', LEASE_WAIT_MS: 'number', withRecordLease: '3/new/withRecordLease' },
  'scripts/host/publication-barrier.js': {
    createPublicationBarrier: '0/call/createPublicationBarrier', createWithholdAllBarrier: '1/call/createWithholdAllBarrier',
    describeWithheld: '1/new/describeWithheld', describeWithheldApp: '1/new/describeWithheldApp',
  },
  'scripts/host/verify-spec.js': {
    appShellReferencesPage: '2/new/appShellReferencesPage', hasElement: '3/new/hasElement', layoutColumnNames: '1/new/layoutColumnNames', liveNavEntries: '1/new/liveNavEntries',
    notesHostInspector: '3/new/notesHostInspector', parseFetchXml: '1/new/parseFetchXml', subareaDashboardHasLauncher: '2/new/subareaDashboardHasLauncher',
    subareaHasDashboard: '2/new/subareaHasDashboard', subareaHasGenPage: '2/new/subareaHasGenPage', verifySpec: '2/call/verifySpec',
  },
  'scripts/host/configuration-artifacts.js': {
    CHILD_MEMBERSHIP_TABLES: 'object', CLASSIC_MEMBERSHIP_TYPES: 'object', CONFIGURATION_CREATE_KINDS: 'object', CONFIGURATION_MIN_VERSION: 'string',
    MAX_PUBLISHED_RULES_PER_TABLE: 'number', MEMBERSHIP_TABLES: 'object', applyConfiguration: '2/call/applyConfiguration',
    applyConnectionReferences: '2/call/applyConfiguration', applyCustomApis: '2/call/applyConfiguration', applyDuplicateRules: '2/call/applyConfiguration',
    applyEnvironmentVariables: '2/call/applyConfiguration', applySolutionVersion: '2/call/applyConfiguration', authorizeFlags: '1/new/authorizeFlags',
    buildArtifact: '5/new/buildArtifact', canonicalConfigurationJson: '1/new/canonicalConfigurationJson', classifyFailure: '1/call/classifyFailure',
    configurationAcceptsPort: '1/new/configurationAcceptsPort', configurationAuthorizationKeys: '2/new/configurationAuthorizationKeys',
    configurationBlocking: '2/call/configurationBlocking', configurationContext: '0/new/configurationContext', configurationCreateHaltOf: '1/call/createHaltOf',
    configurationCreateIntents: '1/new/configurationCreateIntents', configurationCreates: '1/new/configurationCreates',
    configurationDestructive: '1/call/configurationDestructive', configurationHaltMessage: '2/new/configurationHaltMessage',
    configurationIntentOf: '3/new/configurationIntentOf', configurationManagedRecords: '2/new/configurationManagedRecords',
    configurationPageBlockers: '2/new/configurationPageBlockers', configurationPlanItems: '1/new/configurationPlanItems',
    configurationReadiness: '1/new/configurationReadiness', configurationStableCreates: '1/new/configurationStableCreates',
    configurationTeardownNotes: '1/new/configurationTeardownNotes', connectionInventory: '1/new/connectionInventory', describes: '2/new/describes',
    hasConfigurationDefinitions: '1/new/hasConfigurationDefinitions', hasConfigurationFields: '1/new/hasConfigurationFields', normalCondition: '1/new/normalCondition',
    observeConfiguration: '2/call/observeConfiguration', planConfiguration: '2/call/planConfiguration', planConnectionReferences: '3/call/planConnectionReferences',
    planCustomApis: '3/call/planCustomApis', planDuplicateRules: '3/call/planDuplicateRules', planEnvironmentVariables: '3/call/planEnvironmentVariables',
    planSolutionVersion: '3/call/planSolutionVersion', portKeyOf: '2/call/portKeyOf', portableIntent: '2/new/portableIntent',
    readConfigurationForDownload: '2/call/readConfigurationForDownload', readDeploymentBindings: '1/new/readDeploymentBindings',
    referenceBinding: '3/new/referenceBinding', ruleStatus: '2/call/ruleStatus', runConfigurationStep: '3/call/runConfigurationStep',
    usesConfiguration: '1/new/usesConfiguration', validateConfiguration: '1/new/validateConfiguration', valueRefusedHint: '1/new/valueRefusedHint',
    verifyConfiguration: '2/call/verifyConfiguration', verifySolutionVersion: '2/call/verifySolutionVersion',
  },
  'scripts/host/configuration-create-plan.js': {
    CODES: 'object', CONFIGURATION_CREATE_KIND_TABLE: 'object', CONFIGURATION_CREATE_RECEIPT_KIND_TABLE: 'object',
    captureConfigurationBaseline: '1/call/captureConfigurationBaseline', classifyConfigurationMutation: '1/new/classifyConfigurationMutation',
    compileConfigurationCreateUnit: '1/new/compileConfigurationCreateUnit', compiledPublicationRequest: '1/new/compiledPublicationRequest',
    compiledRowRequest: '2/new/compiledRowRequest', compiledUnitOf: '1/new/compiledUnitOf', deriveConfigurationCreateIds: '1/new/deriveConfigurationCreateIds',
    publicIntentSha256: '1/new/publicIntentSha256', publicPlanSha256: '1/new/publicPlanSha256', publicProjectionFromObserved: '2/new/publicProjectionFromObserved',
    publicProjectionFromPost: '2/new/publicProjectionFromPost', validatePublicRow: '2/new/validatePublicRow',
    validateRecordedCreateUnit: '1/new/validateRecordedCreateUnit',
  },
  'scripts/host/configuration-create-bindings.js': {
    API_BINDINGS: 'object', API_STEPS: 'object', DEFAULT_READ_COLUMNS: 'object', DELETE_CODE: 'string', EV_TYPES: 'object', KINDS: 'object', MATCH_CODES: 'object',
    NOT_FOUND_CODE: 'string', PARAM_TYPES: 'object', PRIVATE_MISMATCH: 'string', acceptResultFor: '1/new/acceptResultFor', artifactFor: '1/new/artifactFor',
    classifyConstituent: '2/new/classifyConstituent', createClassifier: '1/new/createClassifier', createSetClassifier: '1/new/createSetClassifier',
    declarationSha256Of: '2/new/declarationSha256Of', decodeConfigurationRow: '3/new/decode', decodeSelectedRow: '3/new/decodeSelectedRow',
    editShapeOf: '2/call/editShapeOf', observe: '2/call/observe', pinApiLabels: '4/new/pinApiLabels', planOf: '1/new/planOf',
    postPlannedVariableValue: '2/call/postPlannedVariableValue', projectionOf: '3/new/projectionOf', readAllPages: '2/call/readAllPages',
    readComponentTypes: '1/call/readComponentTypes', readConfigurationConflicts: '2/call/readConfigurationConflicts',
    readConfigurationRow: '3/call/readConfigurationRow', readDefaultConfigurationRow: '3/call/readDefaultConfigurationRow', readMembers: '2/call/readMembers',
    ruleStateOf: '2/new/ruleStateOf', semanticOf: '2/new/semanticOf',
  },
  'scripts/host/configuration-protected-sets.js': {
    leaseBindingsOf: '1/new/leaseBindingsOf', portCheckedAnswer: '3/new/portCheckedAnswer', portSetRefusal: '3/call/portSetRefusal',
    portValuePair: '2/new/portValuePair', protectedLeasePort: '3/new/protectedLeasePort', protectedOperationSeam: '1/new/protectedOperationSeam',
    sealLeasePorts: '2/new/sealLeasePorts', sealOperationSeam: '5/new/sealOperationSeam', setThroughPort: '3/new/setThroughPort',
  },
  'scripts/host/configuration-body-creates.js': {
    bindBodyCreates: '2/new/bindBodyCreates', bodyCreatesOf: '1/call/bodyCreatesOf', familyAnswer: '1/new/familyAnswer',
  },
  'scripts/host/configuration-create-bridge.js': {
    attachConfigurationCreateBridge: '1/new/attachConfigurationCreateBridge', configurationCreateBridgeOf: '1/new/configurationCreateBridgeOf',
  },
};

// The functions of an old path that were native async functions before the move: a caller that tells one by its constructor (or that
// relies on a synchronous throw becoming a rejection) finds what it found.
const ASYNC = {
  'scripts/host/build-writer/run.js': ['runSdkBuildPhases'],
  'scripts/host/build-writer/steps.js': ['driveBuildSteps'],
  'scripts/host/genpage-sdk.js': ['readTurnRecord'],
  'scripts/host/app-component-scope.js': [],
  'scripts/host/configuration-transport.js': [],
  'scripts/host/app-theme-reads.js': ['assertThemeIdentityConstraint', 'readThemeSettingIdentity'],
  'scripts/host/managed-bindings.js': [],
  'scripts/host/record-lease.js': [],
  'scripts/host/publication-barrier.js': [],
  'scripts/host/verify-spec.js': ['verifySpec'],
  'scripts/host/configuration-artifacts.js': [
    'applyConfiguration', 'applyConnectionReferences', 'applyCustomApis', 'applyDuplicateRules', 'applyEnvironmentVariables', 'applySolutionVersion',
    'configurationBlocking', 'observeConfiguration', 'planConfiguration', 'planConnectionReferences', 'planCustomApis', 'planDuplicateRules', 'planEnvironmentVariables',
    'planSolutionVersion', 'readConfigurationForDownload', 'runConfigurationStep', 'verifyConfiguration', 'verifySolutionVersion'
  ],
  'scripts/host/configuration-create-plan.js': ['captureConfigurationBaseline'],
  'scripts/host/configuration-create-bindings.js': [
    'editShapeOf', 'observe', 'postPlannedVariableValue', 'readAllPages', 'readComponentTypes', 'readConfigurationConflicts', 'readConfigurationRow',
    'readDefaultConfigurationRow', 'readMembers'
  ],
  'scripts/host/configuration-protected-sets.js': [],
  'scripts/host/configuration-body-creates.js': [],
  'scripts/host/configuration-create-bridge.js': [],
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
