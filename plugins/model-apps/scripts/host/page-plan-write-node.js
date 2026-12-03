'use strict';
// The Node host of the page-plan writer (engine/features/pages/page-plan-write.js): the working folder and the plugin's samples through
// node:fs and node:path, and the page-file rule over the disk (lib/page-file-targets.js). The modules are read at each call, as the
// writer always read them.
const fs = require('node:fs');
const path = require('node:path');
const { writePagePlan: engineWrite } = require('../../engine/features/pages/page-plan-write.js');
const { pageFileProblems } = require('../lib/page-file-targets.js');

const files = Object.freeze({
  join: (folder, name) => path.join(folder, name),
  parentOf: (p) => path.dirname(p),
  exists: (p) => fs.existsSync(p),
  lstat: (p) => fs.lstatSync(p),
  pageFileProblems: (...args) => pageFileProblems(...args),
  makeFolder: (p) => fs.mkdirSync(p, { recursive: true }),
  writeText: (p, text) => fs.writeFileSync(p, text, 'utf8'),
});

const writePagePlan = (input) => engineWrite(input, { files });

module.exports = { writePagePlan };
