'use strict';
// The Node host of the page-plan writer (engine/features/pages/page-plan-write.js): the working folder and the plugin's samples through
// the `fs` and `path` modules and the page-file rule over the disk (host/page-file-targets.js), each as the command line
// (scripts/write-page-plan.js) captured it when it was loaded and handed it here — so a module or rule replaced after start-up is not the
// one the writer uses, as it never was. Each member looks its method up on the module at the call; the page-file rule is called bare.
const { writePagePlan: engineWrite } = require('../../engine/features/pages/page-plan-write.js');

function pagePlanWriteHost({ fs, path, pageFileProblems }) {
  const files = Object.freeze({
    join: (folder, name) => path.join(folder, name),
    parentOf: (p) => path.dirname(p),
    exists: (p) => fs.existsSync(p),
    lstat: (p) => fs.lstatSync(p),
    pageFileProblems: (...args) => pageFileProblems(...args),
    makeFolder: (p) => fs.mkdirSync(p, { recursive: true }),
    writeText: (p, text) => fs.writeFileSync(p, text, 'utf8'),
  });
  return {
    writePagePlan: (input, report) => engineWrite(input, { files, report }),
  };
}

module.exports = { pagePlanWriteHost };
