'use strict';
// The route witness: the file helpers/engine-route-preload.js leaves in a run's work folder at exit, saying which build host the
// product's own selection chose and which ports carried its sends. The preload writes it and a test reads it, so the file name is
// defined once, here, for both.
const fs = require('node:fs');
const path = require('node:path');

const WITNESS = 'route-witness.json';

/** The witness a run left in its work folder, or null when it left none (a run that never reached its exit). */
function witnessOf(workDir) {
  const file = path.join(workDir, WITNESS);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

module.exports = { WITNESS, witnessOf };
