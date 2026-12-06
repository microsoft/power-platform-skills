'use strict';
// Preloaded (`node --require`) into an entry script by the capability ledger (helpers/capability-ledger.js) to learn which flags the
// script accepts, without running it. Every entry script that refuses unknown flags hands its own list to `validateFlags`
// (host/dataverse-auth.js) before it does any work, so replacing that one function with "write the list down and exit" reads the
// script's real contract — the list the code enforces, not one copied into a test. The scripts take `validateFlags` by destructuring
// when they load, so the replacement must be in place before the script is required: hence a preload.
//
// The list is written to the file named by FLAG_PROBE_OUT, as { known: [...] }. A script that exits without calling validateFlags (a
// usage error for a missing subcommand, say) writes nothing, which the caller reads as "no flags for these arguments".
const fs = require('node:fs');
const path = require('node:path');

const { PLUGIN_ROOT } = require('./plugin-root.js');

const auth = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'dataverse-auth.js'));

auth.validateFlags = function probeValidateFlags(_argv, spec) {
  const known = spec && spec.known ? [...spec.known] : [];
  fs.writeFileSync(process.env.FLAG_PROBE_OUT, JSON.stringify({ known }));
  process.exit(0);
};
