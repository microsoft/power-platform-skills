'use strict';
// A `node --require` preload that puts the ids of a data-fix plan made in a case's setup into the command line: a plan's id and
// digest are minted at random, so a case that applies, resumes or reverts one cannot name them in its static argv. The case writes
// `<plan-id>` and `<plan-digest>` (and `<revert-digest>`) in its argv; PAGE_PIN_ARGV_IDS names the JSON file the setup wrote
// ({ planId, planDigest, revertDigest }), and each placeholder is replaced before the script reads process.argv.
const fs = require('node:fs');

const ids = JSON.parse(fs.readFileSync(process.env.PAGE_PIN_ARGV_IDS, 'utf8'));
const PLACEHOLDERS = { '<plan-id>': ids.planId, '<plan-digest>': ids.planDigest, '<revert-digest>': ids.revertDigest };
process.argv = process.argv.map((arg) => (Object.hasOwn(PLACEHOLDERS, arg) && PLACEHOLDERS[arg] !== undefined ? PLACEHOLDERS[arg] : arg));
