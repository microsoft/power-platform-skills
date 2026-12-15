'use strict';
// The Node host of the plan-provenance gate (engine/features/pages/plan-provenance.js): the plan's folder through the `fs` and `path`
// modules, the page-file gate's Pages-table reader (host/page-file-targets.js) and this process's string collation. The modules and the
// reader are the ones the command line (scripts/genpage-plan-provenance.js) captured when it was loaded and handed here — so one replaced
// after start-up is not the one the gate uses, as it never was. Each member looks its method up on the module at the call; the reader is
// called bare, and a parsed path is handed back as the module made it, so the gate reads its fields as it always read them.
const engine = require('../../engine/features/pages/plan-provenance.js');

function planProvenanceHost({ fs, path, pagesTables }) {
  const files = Object.freeze({
    resolve: (p) => path.resolve(p),
    parentOf: (p) => path.dirname(p),
    baseName: (p) => path.basename(p),
    join: (folder, name) => path.join(folder, name),
    parse: (p) => path.parse(p),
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
  return {
    planTargets: (text, options) => engine.planTargets(text, options, ports),
    preparePlanProvenance: (input) => engine.preparePlanProvenance(input, ports),
    verifyPlanProvenance: (input) => engine.verifyPlanProvenance(input, ports),
    readApprovedPlan: (value) => engine.readApprovedPlan(value, ports),
  };
}

module.exports = { planProvenanceHost };
