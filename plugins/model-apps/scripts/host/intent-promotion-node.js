'use strict';
// The Node host of the intent-page promotion (engine/features/pages/intent-promotion.js): the working folder and the App Spec through the
// `fs` and `path` modules, and the page readers, each as the command line (scripts/promote-intent-pages.js) captured it when it was loaded
// and handed it here — so a module or reader replaced after start-up is not the one the promotion uses, as it never was. Each member looks
// its method up on the module at the call. The page readers are the libraries' own objects (host/host-page-views.js) — the structural gate's
// and the navigation readers' — handed to the promotion whole, so each reader is called on the object it was always called on.
const engine = require('../../engine/features/pages/intent-promotion.js');

function intentPromotionHost({ fs, path, pageViews, navigationViews }) {
  const files = {
    resolveIn: (folder, file) => path.resolve(folder, file),
    relative: (from, to) => path.relative(from, to),
    isAbsolute: (p) => path.isAbsolute(p),
    exists: (p) => fs.existsSync(p),
    readText: (p) => fs.readFileSync(p, 'utf8'),
    writeText: (p, text) => fs.writeFileSync(p, text, 'utf8'),
    remove: (p) => fs.unlinkSync(p),
    rename: (from, to) => fs.renameSync(from, to),
  };
  const ports = { files, pageViews, navigationViews };
  return {
    validatePage: (page, absWorkingDir, options) => engine.validatePage(page, absWorkingDir, options, ports),
    promoteIntentPages: (input) => engine.promoteIntentPages(input, ports),
  };
}

module.exports = { intentPromotionHost };
