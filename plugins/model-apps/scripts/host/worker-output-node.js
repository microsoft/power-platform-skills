'use strict';
// The Node host of the page worker-output gate (engine/features/pages/worker-output.js): the working folder through node:fs and
// node:path, and this process's page readers. The ports are composed at each call, so the modules are read as the gate always read
// them: `fs.lstatSync(…)` and `path.resolve(…)` at the moment of the call, with the module as the receiver, and the folder's case rule
// (`process.platform`) at the comparison.
const fs = require('node:fs');
const path = require('node:path');
const engine = require('../../engine/features/pages/worker-output.js');
const { guessedPageViews } = require('../lib/typescript-views.js');

const { STAMP_SUFFIX } = engine;

const files = Object.freeze({
  resolve: (p) => path.resolve(p),
  parentOf: (abs) => path.dirname(abs),
  baseName: (abs) => path.basename(abs),
  sidecarOf: (abs) => path.join(path.dirname(abs), `.${path.basename(abs)}${STAMP_SUFFIX}`),
  // The path as the stamp recorded it (path.resolve). Windows compares names ignoring case.
  samePath: (recorded, abs) => {
    const a = path.resolve(recorded);
    return process.platform === 'win32' ? a.toLowerCase() === abs.toLowerCase() : a === abs;
  },
  lstat: (p) => fs.lstatSync(p),
  readBytes: (p) => fs.readFileSync(p),
  writeText: (p, text) => fs.writeFileSync(p, text),
  remove: (p) => fs.rmSync(p, { force: true }),
});
const pageViews = Object.freeze({ guessedPageViews: (...args) => guessedPageViews(...args) });

const stampPageTarget = (args) => engine.stampPageTarget(args, { files });
const validatePageOutput = (args) => engine.validatePageOutput(args, { files, pageViews });

module.exports = { stampPageTarget, validatePageOutput };
