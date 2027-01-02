'use strict';
// The bundled SDK over bounded memory, for a check that lays out an artifact only to compare it: nothing on disk, nothing kept, and disposed of whatever happened. What it may
// reach is the `httpClient` it is handed. (A script that reads or makes one write has a folder of its own: throwaway-sdk.js.)
const { createMemoryStorage } = require('../support/memory-storage.js');
const { disposeSdk } = require('./sdk-lifetime.js');

// Far above one view's artifact and metadata, far below what a process would notice.
const LIMITS = Object.freeze({ maxBytes: 8 * 1024 * 1024, maxEntries: 4096 });

/** Runs `run(sdk)` with an SDK of its own; `options` are the SDK's construction options but for the storage. */
async function withMemorySdk(createMakerSdk, { language, ...options }, run) {
  let sdk = null;
  try {
    sdk = createMakerSdk({ workspaceStorage: createMemoryStorage(LIMITS), ...options, ...(language ? { languageCode: language } : {}) });
    await sdk.initWorkspace();
    return await run(sdk);
  } finally {
    if (sdk) disposeSdk(sdk);
  }
}

module.exports = { withMemorySdk };
