'use strict';
// Whether a build runs as the plugin's own command line (`node build-model-app.js`, which owns the JSON it parsed, its options and the
// stock composition in sdk-build.js nodeWriterPorts) is told to the engine through a private token, never through an option or through
// anything a caller hands. sdk-build.js commandLineEngineEntry, handed that token, answers that command line's engine entry pair, whose pages
// phase checks each page as it reads it (engine/build/writer/pages-create.js streamedPageNeedingParser); handed anything else, or nothing,
// it answers the ambient pair, with the check every programmatic build has always had.
//
// build-model-app.js asks ownBuildEntry once, while Node is still evaluating it as the process's main module, and keeps the token in a
// binding of its own. A token is minted only then: when the module handed in IS require.main, is build-model-app.js, and has not finished
// loading, so it is the real command, and nothing but that module's own first evaluation (and what it requires as it does) can be running.
// Asked at any other time, by any other module, or by the same script's source evaluated some other way (an in-process test harness
// compiles it with requires of its own, and is not the command line), it answers null, and that build takes the ambient pair. It mints
// once per process. It reads require.main and not require(), as engine-node-core.js ownVerifyCheck does, for the same reasons.
// This file lives in scripts/host, so its folder minus 'host' is scripts/ with the platform's own separator kept (no path built-in).
const BUILD_ENTRY = __dirname.slice(0, -'host'.length) + 'build-model-app.js';
const TOKENS = new WeakSet();
let minted = false;

function ownBuildEntry(entry) {
  const main = require.main;
  if (minted || !main || entry !== main || main.loaded !== false || main.filename !== BUILD_ENTRY) return null;
  minted = true;
  const token = Object.freeze(Object.create(null));
  TOKENS.add(token);
  return token;
}

// By identity: WeakSet.has runs no trap and no getter of what it is handed, and answers false for anything but a minted token.
const isBuildEntryToken = (token) => TOKENS.has(token);

module.exports = { ownBuildEntry, isBuildEntryToken };
