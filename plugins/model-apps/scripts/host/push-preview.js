'use strict';
// The read-only push preview (`build-model-app.js --preview-push`): engine/build/push-preview.js, whose header says what it previews,
// over what, and why in a throwaway folder. This is its Node binding:
//   scratch       the `scratch` key of the Node ports (scripts/host/node/ports/scratch.js): a folder from host/temp-workspace.js (the
//                 plugin's own folder of the OS temp directory, with a record of whose it is), removed with fs.rmSync — both read at
//                 call time, so a test that replaces either sees its replacement called
//   loadMakerSdk  lib/maker-sdk.js, required only when a preview is prepared without the `deps.makerSdk` test seam: the bundle is large
// The scratch port comes from its own key module, not from the composed factory (scripts/host/node/ports.js): the folder's access rule
// reaches child_process, which that factory does not compose so its other importers do not reach it. The exports are as they were,
// written out by name: Node reads a CommonJS module's names from its source for an ES-module importer (`import { runPushPreview }`),
// and stops at the first value that is not a plain name (scripts/tests/old-path-esm-exports.test.js).
const { scratchPort } = require('./node/ports/scratch.js');
const core = require('../../engine/build/push-preview.js');

const { PREVIEW_TYPES, DISCLAIMER, validatePreviewItems, previewPreparedArtifacts, summarizePreview, previewItemsFromPlan } = core;
const { preparePushPreview, runPushPreview } = core.createPushPreview({
  scratch: scratchPort(),
  loadMakerSdk: () => require('../lib/maker-sdk.js'),
});

module.exports = {
  PREVIEW_TYPES,
  DISCLAIMER,
  validatePreviewItems,
  preparePushPreview,
  previewPreparedArtifacts,
  runPushPreview,
  summarizePreview,
  previewItemsFromPlan,
};
