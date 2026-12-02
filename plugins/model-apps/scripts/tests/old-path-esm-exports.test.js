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
  'scripts/lib/form-page-embeds.js': ['EMBED_KEYS', 'PAGE_ROWSPAN', 'PLACEMENTS', 'applyFormPageEmbeds', 'formEmbedsOfPage', 'hasFormPageEmbeds', 'pagesPhaseMissingForEmbeds', 'planFormPageEmbeds', 'requireEmbedsApplied', 'requirePagesPhaseForEmbeds', 'runFormPageEmbeds', 'sitemapPageRefs', 'validateFormPageEmbeds', 'verifyFormPageEmbed'],
};

for (const [file, names] of Object.entries(RELEASED)) {
  test(`an ES-module importer of ${file} finds the named exports it found before the move`, async () => {
    const namespace = await import(pathToFileURL(path.join(__dirname, '..', '..', file)).href);
    assert.deepEqual(Object.keys(namespace).filter((k) => k !== 'default' && k !== 'module.exports').sort(), names);
  });
}
