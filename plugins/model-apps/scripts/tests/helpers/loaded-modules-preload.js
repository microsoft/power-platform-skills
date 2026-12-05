'use strict';
// `--require`d into a command's own process (through NODE_OPTIONS): when the process exits, appends the files it loaded, as one
// JSON array per line, to the file LOADED_MODULES_FILE names. A process that spawns another appends a line of its own too.
const fs = require('node:fs');

const out = process.env.LOADED_MODULES_FILE;
if (out) process.on('exit', () => fs.appendFileSync(out, `${JSON.stringify(Object.keys(require.cache))}\n`));
