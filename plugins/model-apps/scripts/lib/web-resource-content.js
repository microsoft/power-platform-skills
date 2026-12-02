'use strict';
// The Node binding of the web-resource content comparison (the build's reuse line, verify's web-resource check and the declared
// reconcile's options): its logic is engine/features/web-resources/web-resource-content.js, which takes its file reads as a port; this
// file hands it the Node `files` key (a `contentPath` is confined by the app-source resolver and read with fs.readFileSync(file,
// 'utf8'), the same two calls as before), so every caller keeps the API it had. What is compared, and why, is said there.
const { filesPort } = require('../host/node/ports/files.js');
const { createWebResourceContent } = require('../../engine/features/web-resources/web-resource-content.js');

const { webResourceOpts, webResourceContentState } = createWebResourceContent({ files: filesPort() });

module.exports = { webResourceOpts, webResourceContentState };
