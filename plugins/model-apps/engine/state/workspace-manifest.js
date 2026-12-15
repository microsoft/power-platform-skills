'use strict';
// The name of the manifest the SDK writes at a workspace's root, `manifest.json`: its shape (`instanceUrl` plus an `artifacts` array)
// is the durable marker of an SDK workspace (host/workspace-paths.js looksLikeSdkWorkspace), and the environment a folder is bound to
// (workspace-binding.js). A plain constant, here so the binding logic can name the file without loading workspace-paths.js, which reads
// the folder through Node.
const WORKSPACE_MANIFEST = 'manifest.json';

module.exports = { WORKSPACE_MANIFEST };
