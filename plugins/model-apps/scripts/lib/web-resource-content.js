'use strict';
// The Node binding of the web-resource content comparison (the build's reuse line, verify's web-resource check and the declared
// reconcile's options): its logic is engine/features/web-resources/web-resource-content.js, which takes its file reads as a port; this
// file hands it a `files` key of exactly the two calls it makes, the same two this module made before the fold: a `contentPath` is
// confined by the app-source resolver and read with fs.readFileSync(file, 'utf8'), so every caller keeps the API it had. What is
// compared, and why, is said there.
// Not host/node/ports/files.js: that whole workspace-state port (state-files.js) also loads os through apply-snapshot-store.js, so
// every caller of this comparison (the build writer, verify) would reach a Node built-in it never uses (the import-graph ratchet).
// readFileSync is looked up on fs at call time, as before, so a test that replaces it still sees its replacement.
const fs = require('node:fs');
const { resolveAppSource } = require('./app-source-path.js');
const { createWebResourceContent } = require('../../engine/features/web-resources/web-resource-content.js');

const files = {
  appSource: (rootDir, file) => resolveAppSource(rootDir, file),
  readText: (file) => fs.readFileSync(file, 'utf8'),
};
const { webResourceOpts, webResourceContentState } = createWebResourceContent({ files });

module.exports = { webResourceOpts, webResourceContentState };
