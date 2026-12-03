'use strict';
// The Node host of the plan-provenance gate (engine/features/pages/plan-provenance.js): the plan's folder through node:fs and node:path,
// the page-file gate's Pages-table reader (lib/page-file-targets.js) and this process's string collation. Each member reads its module
// at the call, as the gate always did.
const fs = require('node:fs');
const path = require('node:path');
const engine = require('../../engine/features/pages/plan-provenance.js');
const { pagesTables } = require('../lib/page-file-targets.js');

const files = Object.freeze({
  resolve: (p) => path.resolve(p),
  parentOf: (p) => path.dirname(p),
  baseName: (p) => path.basename(p),
  join: (folder, name) => path.join(folder, name),
  parse: (p) => {
    const { dir, name, ext } = path.parse(p);
    return { dir, name, ext };
  },
  lstat: (p) => fs.lstatSync(p),
  makeFolder: (p) => fs.mkdirSync(p),
  readText: (p) => fs.readFileSync(p, 'utf8'),
  rename: (from, to) => fs.renameSync(from, to),
});
const ports = Object.freeze({
  files,
  pagesTables: (text) => pagesTables(text),
  collate: (a, b) => a.localeCompare(b),
});

const planTargets = (text, options) => engine.planTargets(text, options, ports);
const preparePlanProvenance = (input) => engine.preparePlanProvenance(input, ports);
const verifyPlanProvenance = (input) => engine.verifyPlanProvenance(input, ports);
const readApprovedPlan = (value) => engine.readApprovedPlan(value, ports);

module.exports = { planTargets, preparePlanProvenance, verifyPlanProvenance, readApprovedPlan };
