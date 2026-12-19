'use strict';
// The Node host of the page worker-output gate (engine/features/pages/worker-output.js): the working folder through the `fs` and `path`
// modules, and the page readers, each as the command line (scripts/genpage-worker-output.js) captured it when it was loaded and handed it
// here - so a module or reader replaced after start-up is not the one the gate uses, as it never was. Each member looks its method up on
// the module at the call, with the module as the receiver (`fs.lstatSync(...)`, `path.resolve(...)`), and the folder's case rule
// (`process.platform`) at the comparison. The page readers are the library's own object (host/host-page-views.js), handed to the gate
// whole, so the gate calls each reader on it.
const engine = require('../../engine/features/pages/worker-output.js');

function workerOutputHost({ fs, path, pageViews }) {
  const files = {
    resolve: (p) => path.resolve(p),
    parentOf: (abs) => path.dirname(abs),
    baseName: (abs) => path.basename(abs),
    join: (folder, name) => path.join(folder, name),
    // The path as the stamp recorded it (path.resolve). Windows compares names ignoring case.
    samePath: (recorded, abs) => {
      const a = path.resolve(recorded);
      return process.platform === 'win32' ? a.toLowerCase() === abs.toLowerCase() : a === abs;
    },
    lstat: (p) => fs.lstatSync(p),
    readBytes: (p) => fs.readFileSync(p),
    writeText: (p, text) => fs.writeFileSync(p, text),
    remove: (p) => fs.rmSync(p, { force: true }),
  };
  return {
    stampPageTarget: (args) => engine.stampPageTarget(args, { files }),
    validatePageOutput: (args) => engine.validatePageOutput(args, { files, pageViews }),
  };
}

module.exports = { workerOutputHost };
